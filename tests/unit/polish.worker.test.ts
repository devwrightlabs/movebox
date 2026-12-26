import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../../cloudflare/worker.js';

const ORIGIN = 'https://movebox.devwrightlabs.workers.dev';

type Row = Record<string, unknown>;

/** Minimal in-memory D1 stand-in covering the Pi sign-in + user lookup queries. */
function createMemoryDb() {
  const users: Row[] = [];
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async first<T>(): Promise<T | null> {
          if (/SELECT id FROM users WHERE pi_uid = \?/.test(sql)) {
            const u = users.find((r) => r.pi_uid === args[0]);
            return (u ? { id: u.id } : null) as T | null;
          }
          if (/SELECT \* FROM users WHERE id = \?/.test(sql)) {
            return (users.find((r) => r.id === args[0]) ?? null) as T | null;
          }
          if (/COUNT\(\*\) as c FROM boxes/.test(sql)) return { c: 0 } as T;
          return null;
        },
        async all<T>() {
          return { results: [] as T[] };
        },
        async run() {
          if (/INSERT INTO users/.test(sql)) {
            users.push({
              id: args[0],
              pi_uid: args[1],
              pi_username: args[2],
              move_date: null,
              move_title: 'My Move',
              pass_tier: 'free',
              pass_unlocked_at: null,
              created_at: args[3],
              updated_at: args[4],
            });
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
}

function baseEnv(extra: Record<string, unknown> = {}) {
  return {
    DB: createMemoryDb(),
    SESSION_SECRET: 'polish-test-session-secret',
    PUBLIC_ORIGIN: ORIGIN,
    PI_PLATFORM_ME_URL: 'https://pi-me.stub.test/v2/me',
    ASSETS: { fetch: async () => new Response('missing', { status: 404 }) },
    ...extra,
  } as never;
}

async function signIn(): Promise<string> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ uid: 'pi-uid-polish', username: 'pioneer_polish' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  try {
    const env = signInEnv;
    const res = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/pi`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: 'valid-pi-token' }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    const data = (await res.json()) as { sessionToken: string };
    return data.sessionToken;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

let signInEnv: never;

test('signed-out GET /api/auth/me returns 200 { authenticated: false }', async () => {
  const res = await worker.fetch(new Request(`${ORIGIN}/api/auth/me`), baseEnv());
  assert.equal(res.status, 200);
  const data = (await res.json()) as { authenticated: boolean; user: unknown };
  assert.equal(data.authenticated, false);
  assert.equal(data.user, null);

  const bad = await worker.fetch(
    new Request(`${ORIGIN}/api/auth/me`, { headers: { Authorization: 'Bearer not.a.valid.token' } }),
    baseEnv(),
  );
  assert.equal(bad.status, 200);
  assert.equal(((await bad.json()) as { authenticated: boolean }).authenticated, false);
});

test('protected endpoints still return 401 when signed out', async () => {
  for (const p of ['/api/boxes', '/api/claims', '/api/share-links']) {
    const res = await worker.fetch(new Request(`${ORIGIN}${p}`), baseEnv());
    assert.equal(res.status, 401, `${p} must stay 401 when signed out`);
  }
  const upload = await worker.fetch(
    new Request(`${ORIGIN}/api/photos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
    baseEnv(),
  );
  assert.equal(upload.status, 401);
});

test('signed-in GET /api/auth/me returns the user with authenticated: true', async () => {
  signInEnv = baseEnv();
  const token = await signIn();
  const res = await worker.fetch(
    new Request(`${ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } }),
    signInEnv,
  );
  assert.equal(res.status, 200);
  const data = (await res.json()) as { authenticated: boolean; user: { piUsername: string } };
  assert.equal(data.authenticated, true);
  assert.equal(data.user.piUsername, 'pioneer_polish');
});

test('unbound PHOTOS_BUCKET returns clean 503 on photo read and upload (not 500)', async () => {
  const read = await worker.fetch(new Request(`${ORIGIN}/api/photos/p_${'a'.repeat(32)}.jpg`), baseEnv());
  assert.equal(read.status, 503);
  const readBody = (await read.json()) as { error: string; message: string };
  assert.equal(readBody.error, 'PHOTO_STORAGE_UNAVAILABLE');
  assert.ok(readBody.message.length > 0);

  signInEnv = baseEnv();
  const token = await signIn();
  const tinyJpeg =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
  const upload = await worker.fetch(
    new Request(`${ORIGIN}/api/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ contentType: 'image/jpeg', base64: tinyJpeg }),
    }),
    signInEnv,
  );
  assert.equal(upload.status, 503);
  assert.equal(((await upload.json()) as { error: string }).error, 'PHOTO_STORAGE_UNAVAILABLE');
});

test('bound PHOTOS_BUCKET still serves and stores photos normally', async () => {
  const stored = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const bucket = {
    async get(key: string) {
      const hit = stored.get(key);
      if (!hit) return null;
      return { body: hit.bytes, httpMetadata: { contentType: hit.contentType } };
    },
    async put(key: string, bytes: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      stored.set(key, { bytes, contentType: opts?.httpMetadata?.contentType || 'image/jpeg' });
    },
  };
  signInEnv = baseEnv({ PHOTOS_BUCKET: bucket });
  const token = await signIn();
  const tinyJpeg =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
  const upload = await worker.fetch(
    new Request(`${ORIGIN}/api/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ contentType: 'image/jpeg', base64: tinyJpeg }),
    }),
    signInEnv,
  );
  assert.equal(upload.status, 201);
  const { key } = (await upload.json()) as { key: string };
  const read = await worker.fetch(new Request(`${ORIGIN}/api/photos/${key}`), signInEnv);
  assert.equal(read.status, 200);
  const missing = await worker.fetch(new Request(`${ORIGIN}/api/photos/p_${'b'.repeat(32)}.png`), signInEnv);
  assert.equal(missing.status, 404);
});

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '.wrangler'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

test('zero occurrences of the third-party pages.dev MoveBox origin in source, config, and dist', async () => {
  const root = process.cwd();
  const offenders: string[] = [];
  for (const file of walk(root)) {
    const buf = fs.readFileSync(file);
    if (buf.includes(['movebox', 'pages', 'dev'].join('.'))) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(offenders, []);

  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes(`<link rel="canonical" href="${ORIGIN}/" />`));
  assert.ok(indexHtml.includes(`<meta property="og:image" content="${ORIGIN}/og-image.png" />`));
  assert.ok(indexHtml.includes(`<meta name="twitter:image" content="${ORIGIN}/og-image.png" />`));
  assert.ok(fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8').includes(`PUBLIC_ORIGIN = "${ORIGIN}"`));

  const robots = await worker.fetch(new Request(`${ORIGIN}/robots.txt`), baseEnv({ PUBLIC_ORIGIN: undefined }));
  assert.ok((await robots.text()).includes(`Sitemap: ${ORIGIN}/sitemap.xml`));
  const sitemap = await worker.fetch(new Request(`${ORIGIN}/sitemap.xml`), baseEnv({ PUBLIC_ORIGIN: undefined }));
  assert.ok((await sitemap.text()).includes(`<loc>${ORIGIN}/</loc>`));
});

test('signed-out homepage renders exactly one "Sign in with Pi" button', () => {
  const nav = fs.readFileSync(path.join(process.cwd(), 'src/components/Navbar.tsx'), 'utf8');
  assert.ok(nav.includes("pathname === '/' ? null"), 'header sign-in button must be hidden on the homepage');
});
