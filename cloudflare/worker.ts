import {
  DEFAULT_FALLBACK_PI_USD_RATE,
  DEFAULT_PEGPAY_API_URL,
  DEFAULT_PUBLIC_ORIGIN,
  SECURITY_HEADERS,
  applyNotFoundSeo,
  applyRouteSeo,
  buildChecklistIcs,
  buildPegPayQuotes,
  buildRobotsTxt,
  parsePegPayPiUsdRate,
  piPaymentAmountMatches,
  readPiPaymentTxid,
  readPiPaymentUserUid,
  type PiPaymentRecord,
  buildSitemapXml,
  isValidStaticAppRoute,
  matchGuestShareRoute,
  matchPeekRoute,
  quoteUsdInPi,
} from '../shared/routes';
import {
  DEFAULT_CHECKLIST_ITEMS,
  FREE_BOX_LIMIT,
  PASS_TIERS,
  PRIORITY_TAGS,
  ROOMS,
  hasUnlimitedBoxes,
  type BoxRecord,
  type BoxStatus,
  type ChecklistItemRecord,
  type ConditionProofRecord,
  type DeclutterItemRecord,
  type MoverBoxView,
  type PassTierId,
  type PriorityTagId,
  type RoomName,
  type ShareLinkRecord,
  type ShareRole,
  type UserProfile,
} from '../shared/types';
import {
  generateDamageClaimPdf,
  generateMasterInventoryPdf,
  generateQrLabelsPdf,
} from '../shared/pdf';

export interface Env {
  DB: D1Database;
  PHOTOS_BUCKET?: R2Bucket;
  ASSETS: Fetcher;
  PEGPAY?: Fetcher;
  SESSION_SECRET?: string;
  PUBLIC_ORIGIN?: string;
  PEGPAY_API_URL?: string;
  PI_PLATFORM_ME_URL?: string;
  PI_API_URL?: string;
  PI_PAYMENTS_API_URL?: string;
  PI_API_KEY?: string;
  VALADATIONKEYTXT?: string;
}

const SESSION_COOKIE_NAME = 'movebox_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const VALID_ROOMS = new Set<string>(ROOMS.map((r) => r.id));
const VALID_PRIORITIES = new Set<string>(PRIORITY_TAGS.map((p) => p.id));
const VALID_STATUSES = new Set<BoxStatus>(['packed', 'loaded', 'unloaded', 'unpacked']);
const VALID_ROLES = new Set<ShareRole>(['mover', 'household']);
const ALLOWED_IMAGE_TYPES = new Map<string, string>([
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

function withSecurityHeaders(res: Response, extra?: Record<string, string>): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  headers.delete('X-Frame-Options');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v);
    }
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function photoStorageUnavailable(): Response {
  return jsonResponse(
    {
      error: 'PHOTO_STORAGE_UNAVAILABLE',
      message: 'Photo storage is temporarily unavailable while storage setup completes.',
    },
    503,
  );
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
    extraHeaders,
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSign(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

async function signSessionToken(secret: string, payload: { userId: string; piUid: string; piUsername: string }): Promise<string> {
  const body = { ...payload, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(body)));
  const sig = await hmacSign(secret, encoded);
  return `${encoded}.${sig}`;
}

async function verifySessionToken(secret: string, token: string | null): Promise<{ userId: string; piUid: string; piUsername: string } | null> {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expected = await hmacSign(secret, encoded);
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded))) as {
      userId?: string;
      piUid?: string;
      piUsername?: string;
      exp?: number;
    };
    if (!parsed.userId || !parsed.piUid || !parsed.piUsername) return null;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { userId: parsed.userId, piUid: parsed.piUid, piUsername: parsed.piUsername };
  } catch {
    return null;
  }
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function extractSessionToken(req: Request): string | null {
  const auth = req.headers.get('Authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  return parseCookie(req.headers.get('Cookie'), SESSION_COOKIE_NAME);
}


let isolateSessionSecret: string | null = null;

function resolveSessionSecret(env: Env): string {
  const configured = (env.SESSION_SECRET || '').trim();
  if (configured) return configured;
  if (!isolateSessionSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    isolateSessionSecret = bytesToHex(bytes);
  }
  return isolateSessionSecret;
}

function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function randomToken(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return toBase64Url(b);
}

function mapBox(row: Record<string, unknown>): BoxRecord {
  const photoKey = row.photo_key ? String(row.photo_key) : null;
  return {
    id: String(row.id),
    boxCode: String(row.box_code),
    room: String(row.room) as RoomName,
    items: JSON.parse(String(row.items_json || '[]')) as string[],
    priorities: JSON.parse(String(row.priorities_json || '[]')) as PriorityTagId[],
    isHeavy: Number(row.is_heavy) === 1,
    status: String(row.status) as BoxStatus,
    notes: String(row.notes || ''),
    storageUnit: String(row.storage_unit || ''),
    photoKey,
    photoUrl: photoKey ? `/api/photos/${photoKey}` : null,
    photoSha256: row.photo_sha256 ? String(row.photo_sha256) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toMoverBox(b: BoxRecord): MoverBoxView {
  return {
    id: b.id,
    boxCode: b.boxCode,
    room: b.room,
    priorities: b.priorities,
    isHeavy: b.isHeavy,
    status: b.status,
    updatedAt: b.updatedAt,
  };
}

function mapProof(r: Record<string, unknown>): ConditionProofRecord {
  const preKey = r.pre_photo_key ? String(r.pre_photo_key) : null;
  const postKey = r.post_photo_key ? String(r.post_photo_key) : null;
  return {
    id: String(r.id),
    boxCode: String(r.box_code || ''),
    itemName: String(r.item_name),
    declaredValuePi: Number(r.declared_value_pi || 0),
    preNotes: String(r.pre_notes || ''),
    prePhotoKey: preKey,
    prePhotoUrl: preKey ? `/api/photos/${preKey}` : null,
    prePhotoSha256: String(r.pre_photo_sha256),
    preCapturedAt: String(r.pre_captured_at),
    damaged: Number(r.damaged) === 1,
    postNotes: String(r.post_notes || ''),
    postPhotoKey: postKey,
    postPhotoUrl: postKey ? `/api/photos/${postKey}` : null,
    postPhotoSha256: r.post_photo_sha256 ? String(r.post_photo_sha256) : null,
    postCapturedAt: r.post_captured_at ? String(r.post_captured_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

async function getUserById(db: D1Database, userId: string): Promise<UserProfile | null> {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<Record<string, unknown>>();
  if (!row) return null;
  const cnt = await db.prepare('SELECT COUNT(*) as c FROM boxes WHERE user_id = ?').bind(userId).first<{ c: number }>();
  const passTier = (row.pass_tier as PassTierId) || 'free';
  return {
    id: String(row.id),
    piUid: String(row.pi_uid),
    piUsername: String(row.pi_username),
    moveDate: row.move_date ? String(row.move_date) : null,
    moveTitle: String(row.move_title || 'My Move'),
    passTier,
    passUnlockedAt: row.pass_unlocked_at ? String(row.pass_unlocked_at) : null,
    boxCount: Number(cnt?.c || 0),
    freeBoxLimit: FREE_BOX_LIMIT,
    unlimitedBoxes: hasUnlimitedBoxes(passTier),
  };
}

async function readPegPayRateFromResponse(res: Response): Promise<number | null> {
  if (!res.ok) return null;
  try {
    return parsePegPayPiUsdRate(await res.json());
  } catch {
    return null;
  }
}

async function fetchLivePegPayRate(env: Env): Promise<{ rate: number; source: 'pegpay_live' | 'fallback' }> {
  if (env.PEGPAY && typeof env.PEGPAY.fetch === 'function') {
    try {
      const bound = await env.PEGPAY.fetch('https://pi-gateway.internal/v1/dashboard/price', { headers: { Accept: 'application/json' } });
      const raw = await readPegPayRateFromResponse(bound);
      if (raw !== null) return { rate: raw, source: 'pegpay_live' };
    } catch {
      // Fall through to public PegPay URL
    }
  }
  try {
    const baseUrl = (env.PEGPAY_API_URL || DEFAULT_PEGPAY_API_URL).replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/v1/dashboard/price`, { headers: { Accept: 'application/json' } });
    const raw = await readPegPayRateFromResponse(res);
    if (raw !== null) return { rate: raw, source: 'pegpay_live' };
  } catch {
    // Graceful fallback
  }
  return { rate: DEFAULT_FALLBACK_PI_USD_RATE, source: 'fallback' };
}

function piApiBase(env: Env): string {
  return (env.PI_API_URL || 'https://api.minepi.com').replace(/\/+$/, '');
}

async function fetchPiPaymentRecord(env: Env, paymentId: string, piApiKey: string): Promise<PiPaymentRecord | null> {
  const res = await fetch(`${piApiBase(env)}/v2/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: { Authorization: `Key ${piApiKey}`, Accept: 'application/json' },
  });
  if (!res.ok) return null;
  return (await res.json()) as PiPaymentRecord;
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const origin = (env.PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN || url.origin).replace(/\/+$/, '');
    const secret = resolveSessionSecret(env);

    // Static SEO & verification files
    if (method === 'GET' && pathname === '/robots.txt') {
      return withSecurityHeaders(new Response(buildRobotsTxt(origin), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    }
    if (method === 'GET' && pathname === '/sitemap.xml') {
      return withSecurityHeaders(new Response(buildSitemapXml(origin), { headers: { 'Content-Type': 'application/xml; charset=utf-8' } }));
    }
    if (method === 'GET' && pathname === '/validation-key.txt') {
      const key = (env.VALADATIONKEYTXT || '').trim();
      if (!key) return withSecurityHeaders(new Response('Validation key not configured', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
      return withSecurityHeaders(new Response(key, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    }

    // API Routes (ZERO runtime auto-DDL!)
    if (pathname.startsWith('/api/')) {
      try {
        if (method === 'GET' && pathname === '/api/health') {
          return jsonResponse({ ok: true, service: 'movebox', runtime: 'cloudflare-worker', timestamp: new Date().toISOString() });
        }

        // Public photo read from R2
        const photoMatch = pathname.match(/^\/api\/photos\/(p_[a-f0-9]{32}\.(jpg|png|webp))$/);
        if (method === 'GET' && photoMatch) {
          if (!env.PHOTOS_BUCKET) return photoStorageUnavailable();
          const key = photoMatch[1];
          const obj = await env.PHOTOS_BUCKET.get(key);
          if (!obj) return jsonResponse({ error: 'Photo not found' }, 404);
          const ext = photoMatch[2];
          const contentType = obj.httpMetadata?.contentType || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
          return withSecurityHeaders(
            new Response(obj.body, {
              headers: {
                'Content-Type': contentType,
                'Cache-Control': 'public, max-age=31536000, immutable',
              },
            }),
          );
        }

        // Pi Auth ONLY via /v2/me
        if (method === 'POST' && pathname === '/api/auth/pi') {
          const body = await readJsonBody(request);
          const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
          if (!accessToken || accessToken.length < 4) return jsonResponse({ error: 'Missing Pi accessToken' }, 400);

          const meUrl = (env.PI_PLATFORM_ME_URL || 'https://api.minepi.com/v2/me').trim();
          const meRes = await fetch(meUrl, {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
          });
          if (!meRes.ok) return jsonResponse({ error: `Pi verification failed (${meRes.status})` }, 401);
          const meData = (await meRes.json()) as { uid?: unknown; username?: unknown };
          const uid = typeof meData.uid === 'string' ? meData.uid.trim() : '';
          const username = typeof meData.username === 'string' ? meData.username.trim() : '';
          if (!uid || !username) return jsonResponse({ error: 'Pi verification returned incomplete identity' }, 401);

          const now = new Date().toISOString();
          const existing = await env.DB.prepare('SELECT id FROM users WHERE pi_uid = ?').bind(uid).first<{ id: string }>();
          let userId: string;
          if (existing) {
            userId = existing.id;
            await env.DB.prepare('UPDATE users SET pi_username = ?, updated_at = ? WHERE id = ?').bind(username, now, userId).run();
          } else {
            userId = randomId('usr');
            await env.DB.prepare(
              "INSERT INTO users (id, pi_uid, pi_username, move_date, move_title, pass_tier, pass_unlocked_at, created_at, updated_at) VALUES (?, ?, ?, NULL, 'My Move', 'free', NULL, ?, ?)",
            )
              .bind(userId, uid, username, now, now)
              .run();
            for (const item of DEFAULT_CHECKLIST_ITEMS) {
              await env.DB.prepare(
                'INSERT INTO checklist_items (id, user_id, milestone, days_before, title, category, completed, completed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)',
              )
                .bind(randomId('chk'), userId, item.milestone, item.daysBefore, item.title, item.category, now)
                .run();
            }
          }

          const user = (await getUserById(env.DB, userId))!;
          const sessionToken = await signSessionToken(secret, { userId: user.id, piUid: user.piUid, piUsername: user.piUsername });
          return jsonResponse({ user, sessionToken }, 200, {
            'Set-Cookie': `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${SESSION_TTL_SEC}`,
          });
        }

        if (method === 'POST' && pathname === '/api/auth/logout') {
          return jsonResponse({ ok: true }, 200, {
            'Set-Cookie': `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0`,
          });
        }

        if (method === 'GET' && pathname === '/api/pass/quotes') {
          const { rate, source } = await fetchLivePegPayRate(env);
          return jsonResponse(buildPegPayQuotes(rate, source));
        }

        // Public Guest Share & Peek endpoints
        const shareGet = pathname.match(/^\/api\/share\/([A-Za-z0-9_-]{8,80})$/);
        if (method === 'GET' && shareGet) {
          const link = await env.DB.prepare('SELECT * FROM share_links WHERE token = ? AND revoked = 0').bind(shareGet[1]).first<Record<string, unknown>>();
          if (!link) return jsonResponse({ error: 'Share link not found or revoked' }, 404);
          const owner = await getUserById(env.DB, String(link.user_id));
          if (!owner) return jsonResponse({ error: 'Owner not found' }, 404);
          const boxRows = await env.DB.prepare('SELECT * FROM boxes WHERE user_id = ? ORDER BY created_at DESC, box_code DESC').bind(owner.id).all<Record<string, unknown>>();
          const allBoxes = (boxRows.results || []).map(mapBox);
          const role = String(link.role) as ShareRole;
          return jsonResponse({
            role,
            allowCheckoff: Number(link.allow_checkoff) === 1,
            label: String(link.label || ''),
            moveTitle: owner.moveTitle,
            moveDate: owner.moveDate,
            ownerUsername: owner.piUsername,
            boxes: role === 'mover' ? allBoxes.map(toMoverBox) : allBoxes,
          });
        }

        const shareStatus = pathname.match(/^\/api\/share\/([A-Za-z0-9_-]{8,80})\/boxes\/([A-Za-z0-9_-]+)\/status$/);
        if (method === 'POST' && shareStatus) {
          const body = await readJsonBody(request);
          const status = body.status;
          if (typeof status !== 'string' || !VALID_STATUSES.has(status as BoxStatus)) return jsonResponse({ error: 'Invalid box status' }, 400);
          const link = await env.DB.prepare('SELECT * FROM share_links WHERE token = ? AND revoked = 0').bind(shareStatus[1]).first<Record<string, unknown>>();
          if (!link || Number(link.allow_checkoff) !== 1) return jsonResponse({ error: 'Share link not found or check-off disabled' }, 404);
          const now = new Date().toISOString();
          const upd = await env.DB.prepare('UPDATE boxes SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?')
            .bind(status, now, shareStatus[2], String(link.user_id))
            .run();
          if (!upd.meta.changes) return jsonResponse({ error: 'Box not found' }, 404);
          const row = await env.DB.prepare('SELECT * FROM boxes WHERE id = ?').bind(shareStatus[2]).first<Record<string, unknown>>();
          const full = mapBox(row!);
          return jsonResponse({ box: String(link.role) === 'mover' ? toMoverBox(full) : full });
        }

        const peekGet = pathname.match(/^\/api\/peek\/([A-Za-z0-9_-]{8,80})\/([A-Za-z0-9_-]{2,32})$/);
        if (method === 'GET' && peekGet) {
          const link = await env.DB.prepare('SELECT * FROM share_links WHERE token = ? AND revoked = 0').bind(peekGet[1]).first<Record<string, unknown>>();
          if (!link) return jsonResponse({ error: 'QR link not found' }, 404);
          const owner = await getUserById(env.DB, String(link.user_id));
          const row = await env.DB.prepare('SELECT * FROM boxes WHERE user_id = ? AND UPPER(box_code) = UPPER(?)')
            .bind(String(link.user_id), peekGet[2])
            .first<Record<string, unknown>>();
          if (!owner || !row) return jsonResponse({ error: 'Box not found' }, 404);
          const full = mapBox(row);
          const role = String(link.role) as ShareRole;
          return jsonResponse({ role, moveTitle: owner.moveTitle, box: role === 'mover' ? toMoverBox(full) : full });
        }

        // Session probe: signed-out visitors get 200 so the homepage load logs no 401.
        // Every other protected endpoint below still returns 401 when unauthenticated.
        if (method === 'GET' && pathname === '/api/auth/me') {
          const meSession = await verifySessionToken(secret, extractSessionToken(request));
          const meUser = meSession ? await getUserById(env.DB, meSession.userId) : null;
          if (!meUser) return jsonResponse({ authenticated: false, user: null });
          return jsonResponse({ authenticated: true, user: meUser });
        }

        // --- Authenticated API Routes ---
        const session = await verifySessionToken(secret, extractSessionToken(request));
        if (!session) return jsonResponse({ error: 'Authentication required' }, 401);
        const user = await getUserById(env.DB, session.userId);
        if (!user) return jsonResponse({ error: 'Session user not found' }, 401);

        if (method === 'PATCH' && pathname === '/api/me/move') {
          const body = await readJsonBody(request);
          const now = new Date().toISOString();
          const nextDate = body.moveDate !== undefined ? (body.moveDate ? String(body.moveDate).slice(0, 20) : null) : user.moveDate;
          const nextTitle = body.moveTitle !== undefined ? String(body.moveTitle).trim().slice(0, 80) || 'My Move' : user.moveTitle;
          await env.DB.prepare('UPDATE users SET move_date = ?, move_title = ?, updated_at = ? WHERE id = ?').bind(nextDate, nextTitle, now, user.id).run();
          return jsonResponse({ user: await getUserById(env.DB, user.id) });
        }

        // R2 Photo Upload (NEVER stored in D1!)
        if (method === 'POST' && pathname === '/api/photos') {
          const body = await readJsonBody(request);
          const contentType = typeof body.contentType === 'string' ? body.contentType.split(';')[0].trim().toLowerCase() : 'image/jpeg';
          const ext = ALLOWED_IMAGE_TYPES.get(contentType);
          if (!ext) return jsonResponse({ error: 'Unsupported image type. Use JPEG, PNG, or WebP.' }, 400);
          const rawB64 = typeof body.base64 === 'string' ? body.base64.trim() : '';
          if (!rawB64) return jsonResponse({ error: 'Missing base64 image payload' }, 400);
          const bytes = fromBase64(rawB64.includes(',') ? rawB64.split(',')[1] : rawB64);
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) {
            return jsonResponse({ error: 'Image size must be between 1 byte and 2 MB.' }, 400);
          }
          const digest = await sha256Hex(bytes);
          const key = `p_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
          const finalType = contentType === 'image/jpg' ? 'image/jpeg' : contentType;
          if (!env.PHOTOS_BUCKET) return photoStorageUnavailable();
          await env.PHOTOS_BUCKET.put(key, bytes, { httpMetadata: { contentType: finalType } });
          return jsonResponse({ key, url: `/api/photos/${key}`, sha256: digest, contentType: finalType, bytes: bytes.byteLength }, 201);
        }

        if (method === 'GET' && pathname === '/api/boxes') {
          const rows = await env.DB.prepare('SELECT * FROM boxes WHERE user_id = ? ORDER BY created_at DESC, box_code DESC').bind(user.id).all<Record<string, unknown>>();
          let boxes = (rows.results || []).map(mapBox);
          const q = (url.searchParams.get('q') || '').trim().toLowerCase();
          const room = url.searchParams.get('room') || '';
          const priority = url.searchParams.get('priority') || '';
          const status = url.searchParams.get('status') || '';
          if (room && room !== 'all') boxes = boxes.filter((b) => b.room === room);
          if (priority && priority !== 'all') boxes = boxes.filter((b) => b.priorities.includes(priority as PriorityTagId));
          if (status && status !== 'all') boxes = boxes.filter((b) => b.status === status);
          if (q) {
            boxes = boxes.filter(
              (b) =>
                b.boxCode.toLowerCase().includes(q) ||
                b.room.toLowerCase().includes(q) ||
                b.notes.toLowerCase().includes(q) ||
                b.items.some((it) => it.toLowerCase().includes(q)),
            );
          }
          return jsonResponse({ boxes });
        }

        if (method === 'POST' && pathname === '/api/boxes') {
          if (!hasUnlimitedBoxes(user.passTier) && user.boxCount >= FREE_BOX_LIMIT) {
            return jsonResponse(
              {
                error: `Free Starter includes up to ${FREE_BOX_LIMIT} boxes. Upgrade to Move Pass (paid in Pi via PegPay) for unlimited boxes.`,
                code: 'MOVE_PASS_REQUIRED',
                limit: FREE_BOX_LIMIT,
              },
              402,
            );
          }
          const body = await readJsonBody(request);
          const room = typeof body.room === 'string' && VALID_ROOMS.has(body.room) ? (body.room as RoomName) : 'Living Room';
          const rawItems = Array.isArray(body.items) ? body.items : typeof body.items === 'string' ? body.items.split(/[,\n]+/) : [];
          const items = rawItems.map((s) => String(s).trim()).filter(Boolean).slice(0, 60);
          const priorities = (Array.isArray(body.priorities) ? body.priorities : []).filter(
            (p): p is PriorityTagId => typeof p === 'string' && VALID_PRIORITIES.has(p),
          );
          const status = typeof body.status === 'string' && VALID_STATUSES.has(body.status as BoxStatus) ? (body.status as BoxStatus) : 'packed';
          const existingCodes = await env.DB.prepare('SELECT box_code FROM boxes WHERE user_id = ?').bind(user.id).all<{ box_code: string }>();
          let maxNum = 0;
          for (const r of existingCodes.results || []) {
            const m = r.box_code.match(/(\d+)$/);
            if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
          }
          const boxCode = typeof body.boxCode === 'string' && body.boxCode.trim() ? body.boxCode.trim().toUpperCase().slice(0, 24) : `BOX-${String(maxNum + 1).padStart(3, '0')}`;
          const photoKey = typeof body.photoKey === 'string' && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(body.photoKey) ? body.photoKey : null;
          const photoSha = typeof body.photoSha256 === 'string' && /^[a-f0-9]{64}$/.test(body.photoSha256) ? body.photoSha256 : null;
          const id = randomId('box');
          const now = new Date().toISOString();
          await env.DB.prepare(
            'INSERT INTO boxes (id, user_id, box_code, room, items_json, priorities_json, is_heavy, status, notes, storage_unit, photo_key, photo_sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
            .bind(
              id,
              user.id,
              boxCode,
              room,
              JSON.stringify(items),
              JSON.stringify(priorities),
              body.isHeavy ? 1 : 0,
              status,
              typeof body.notes === 'string' ? body.notes.slice(0, 500) : '',
              typeof body.storageUnit === 'string' ? body.storageUnit.slice(0, 120) : '',
              photoKey,
              photoSha,
              now,
              now,
            )
            .run();
          const row = await env.DB.prepare('SELECT * FROM boxes WHERE id = ?').bind(id).first<Record<string, unknown>>();
          return jsonResponse({ box: mapBox(row!) }, 201);
        }

        const boxIdMatch = pathname.match(/^\/api\/boxes\/([A-Za-z0-9_-]+)$/);
        if (boxIdMatch && method === 'PATCH') {
          const existing = await env.DB.prepare('SELECT * FROM boxes WHERE id = ? AND user_id = ?').bind(boxIdMatch[1], user.id).first<Record<string, unknown>>();
          if (!existing) return jsonResponse({ error: 'Box not found' }, 404);
          const cur = mapBox(existing);
          const body = await readJsonBody(request);
          const now = new Date().toISOString();
          const nextRoom = typeof body.room === 'string' && VALID_ROOMS.has(body.room) ? (body.room as RoomName) : cur.room;
          const nextItems = Array.isArray(body.items) ? body.items.map((s) => String(s).trim()).filter(Boolean).slice(0, 60) : cur.items;
          const nextPrios = Array.isArray(body.priorities)
            ? body.priorities.filter((p): p is PriorityTagId => typeof p === 'string' && VALID_PRIORITIES.has(p))
            : cur.priorities;
          const nextStatus = typeof body.status === 'string' && VALID_STATUSES.has(body.status as BoxStatus) ? (body.status as BoxStatus) : cur.status;
          await env.DB.prepare(
            'UPDATE boxes SET room = ?, items_json = ?, priorities_json = ?, is_heavy = ?, status = ?, notes = ?, storage_unit = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          )
            .bind(
              nextRoom,
              JSON.stringify(nextItems),
              JSON.stringify(nextPrios),
              (typeof body.isHeavy === 'boolean' ? body.isHeavy : cur.isHeavy) ? 1 : 0,
              nextStatus,
              (typeof body.notes === 'string' ? body.notes : cur.notes).slice(0, 500),
              (typeof body.storageUnit === 'string' ? body.storageUnit : cur.storageUnit).slice(0, 120),
              now,
              cur.id,
              user.id,
            )
            .run();
          const updated = await env.DB.prepare('SELECT * FROM boxes WHERE id = ?').bind(cur.id).first<Record<string, unknown>>();
          return jsonResponse({ box: mapBox(updated!) });
        }

        if (boxIdMatch && method === 'DELETE') {
          const del = await env.DB.prepare('DELETE FROM boxes WHERE id = ? AND user_id = ?').bind(boxIdMatch[1], user.id).run();
          if (!del.meta.changes) return jsonResponse({ error: 'Box not found' }, 404);
          return jsonResponse({ ok: true });
        }

        // PDFs
        if (method === 'GET' && pathname === '/api/labels/pdf') {
          const rows = await env.DB.prepare('SELECT * FROM boxes WHERE user_id = ? ORDER BY box_code ASC').bind(user.id).all<Record<string, unknown>>();
          const boxes = (rows.results || []).map(mapBox);
          let link = await env.DB.prepare("SELECT token FROM share_links WHERE user_id = ? AND role = 'household' AND revoked = 0 LIMIT 1").bind(user.id).first<{ token: string }>();
          let shareToken = link?.token;
          if (!shareToken) {
            shareToken = randomToken();
            await env.DB.prepare(
              "INSERT INTO share_links (id, user_id, token, role, allow_checkoff, label, revoked, created_at) VALUES (?, ?, ?, 'household', 1, 'QR Label Peek Link', 0, ?)",
            )
              .bind(randomId('shr'), user.id, shareToken, new Date().toISOString())
              .run();
          }
          const pdfBytes = await generateQrLabelsPdf({ moveTitle: user.moveTitle, boxes, shareToken, origin });
          const pdfBuf = new Uint8Array(pdfBytes.byteLength);
          pdfBuf.set(pdfBytes);
          return withSecurityHeaders(
            new Response(pdfBuf.buffer, {
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': 'attachment; filename="movebox-qr-labels.pdf"',
              },
            }),
          );
        }

        if (method === 'GET' && pathname === '/api/inventory/pdf') {
          const rows = await env.DB.prepare('SELECT * FROM boxes WHERE user_id = ? ORDER BY box_code ASC').bind(user.id).all<Record<string, unknown>>();
          const pdfBytes = await generateMasterInventoryPdf({
            moveTitle: user.moveTitle,
            piUsername: user.piUsername,
            moveDate: user.moveDate,
            boxes: (rows.results || []).map(mapBox),
          });
          const pdfBuf = new Uint8Array(pdfBytes.byteLength);
          pdfBuf.set(pdfBytes);
          return withSecurityHeaders(
            new Response(pdfBuf.buffer, {
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': 'attachment; filename="movebox-master-inventory.pdf"',
              },
            }),
          );
        }

        if (method === 'GET' && pathname === '/api/claims/pdf') {
          const rows = await env.DB.prepare('SELECT * FROM condition_proofs WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all<Record<string, unknown>>();
          const claimId = 'MBX-' + crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
          const pdfBytes = await generateDamageClaimPdf({
            claimId,
            moveTitle: user.moveTitle,
            piUsername: user.piUsername,
            moveDate: user.moveDate,
            proofs: (rows.results || []).map(mapProof),
          });
          const pdfBuf = new Uint8Array(pdfBytes.byteLength);
          pdfBuf.set(pdfBytes);
          return withSecurityHeaders(
            new Response(pdfBuf.buffer, {
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="movebox-damage-claim-${claimId.toLowerCase()}.pdf"`,
              },
            }),
          );
        }

        // Share links management
        if (method === 'GET' && pathname === '/api/share-links') {
          const rows = await env.DB.prepare('SELECT * FROM share_links WHERE user_id = ? AND revoked = 0 ORDER BY created_at DESC').bind(user.id).all<Record<string, unknown>>();
          const links: ShareLinkRecord[] = (rows.results || []).map((r) => ({
            id: String(r.id),
            token: String(r.token),
            role: String(r.role) as ShareRole,
            allowCheckoff: Number(r.allow_checkoff) === 1,
            label: String(r.label || ''),
            revoked: false,
            createdAt: String(r.created_at),
          }));
          return jsonResponse({ links });
        }

        if (method === 'POST' && pathname === '/api/share-links') {
          const body = await readJsonBody(request);
          const role: ShareRole = typeof body.role === 'string' && VALID_ROLES.has(body.role as ShareRole) ? (body.role as ShareRole) : 'mover';
          const allowCheckoff = body.allowCheckoff !== false;
          const label = (typeof body.label === 'string' && body.label.trim() ? body.label.trim() : role === 'mover' ? 'Mover Crew Link' : 'Household Link').slice(0, 80);
          const id = randomId('shr');
          const token = randomToken();
          const now = new Date().toISOString();
          await env.DB.prepare(
            'INSERT INTO share_links (id, user_id, token, role, allow_checkoff, label, revoked, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
          )
            .bind(id, user.id, token, role, allowCheckoff ? 1 : 0, label, now)
            .run();
          return jsonResponse({ link: { id, token, role, allowCheckoff, label, revoked: false, createdAt: now } }, 201);
        }

        const shareDel = pathname.match(/^\/api\/share-links\/([A-Za-z0-9_-]+)$/);
        if (method === 'DELETE' && shareDel) {
          const upd = await env.DB.prepare('UPDATE share_links SET revoked = 1 WHERE id = ? AND user_id = ?').bind(shareDel[1], user.id).run();
          if (!upd.meta.changes) return jsonResponse({ error: 'Share link not found' }, 404);
          return jsonResponse({ ok: true });
        }

        // Condition proofs & damage log
        if (method === 'GET' && pathname === '/api/claims') {
          const rows = await env.DB.prepare('SELECT * FROM condition_proofs WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all<Record<string, unknown>>();
          return jsonResponse({ proofs: (rows.results || []).map(mapProof) });
        }

        if (method === 'POST' && pathname === '/api/claims') {
          const body = await readJsonBody(request);
          const itemName = typeof body.itemName === 'string' ? body.itemName.trim() : '';
          const preSha = typeof body.prePhotoSha256 === 'string' ? body.prePhotoSha256.trim().toLowerCase() : '';
          if (!itemName) return jsonResponse({ error: 'Item name is required' }, 400);
          if (!/^[a-f0-9]{64}$/.test(preSha)) return jsonResponse({ error: 'Valid 64-char SHA-256 photo fingerprint is required' }, 400);
          const preKey = typeof body.prePhotoKey === 'string' && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(body.prePhotoKey) ? body.prePhotoKey : null;
          const id = randomId('prf');
          const now = new Date().toISOString();
          await env.DB.prepare(
            "INSERT INTO condition_proofs (id, user_id, box_code, item_name, declared_value_pi, pre_notes, pre_photo_key, pre_photo_sha256, pre_captured_at, damaged, post_notes, post_photo_key, post_photo_sha256, post_captured_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', NULL, NULL, NULL, ?, ?)",
          )
            .bind(
              id,
              user.id,
              (typeof body.boxCode === 'string' ? body.boxCode : '').trim().toUpperCase().slice(0, 24),
              itemName.slice(0, 120),
              Math.max(0, Number(body.declaredValuePi || 0)),
              (typeof body.preNotes === 'string' ? body.preNotes : '').trim().slice(0, 500),
              preKey,
              preSha,
              now,
              now,
              now,
            )
            .run();
          const row = await env.DB.prepare('SELECT * FROM condition_proofs WHERE id = ?').bind(id).first<Record<string, unknown>>();
          return jsonResponse({ proof: mapProof(row!) }, 201);
        }

        const damagePost = pathname.match(/^\/api\/claims\/([A-Za-z0-9_-]+)\/damage$/);
        if (method === 'POST' && damagePost) {
          const body = await readJsonBody(request);
          const postNotes = typeof body.postNotes === 'string' ? body.postNotes.trim() : '';
          if (!postNotes) return jsonResponse({ error: 'Damage description is required' }, 400);
          const postKey = typeof body.postPhotoKey === 'string' && /^p_[a-f0-9]{32}\.(jpg|png|webp)$/.test(body.postPhotoKey) ? body.postPhotoKey : null;
          const postSha = typeof body.postPhotoSha256 === 'string' && /^[a-f0-9]{64}$/.test(body.postPhotoSha256.trim().toLowerCase()) ? body.postPhotoSha256.trim().toLowerCase() : null;
          const now = new Date().toISOString();
          const upd = await env.DB.prepare(
            'UPDATE condition_proofs SET damaged = 1, post_notes = ?, post_photo_key = ?, post_photo_sha256 = ?, post_captured_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          )
            .bind(postNotes.slice(0, 500), postKey, postSha, now, now, damagePost[1], user.id)
            .run();
          if (!upd.meta.changes) return jsonResponse({ error: 'Condition proof not found' }, 404);
          const row = await env.DB.prepare('SELECT * FROM condition_proofs WHERE id = ?').bind(damagePost[1]).first<Record<string, unknown>>();
          return jsonResponse({ proof: mapProof(row!) });
        }

        // Checklist, .ics export & Declutter
        if (method === 'GET' && pathname === '/api/checklist') {
          const cRows = await env.DB.prepare('SELECT * FROM checklist_items WHERE user_id = ? ORDER BY days_before DESC, created_at ASC').bind(user.id).all<Record<string, unknown>>();
          const dRows = await env.DB.prepare('SELECT * FROM declutter_items WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all<Record<string, unknown>>();
          const items: ChecklistItemRecord[] = (cRows.results || []).map((r) => ({
            id: String(r.id),
            milestone: String(r.milestone),
            daysBefore: Number(r.days_before),
            title: String(r.title),
            category: String(r.category || 'general'),
            completed: Number(r.completed) === 1,
            completedAt: r.completed_at ? String(r.completed_at) : null,
          }));
          const declutter: DeclutterItemRecord[] = (dRows.results || []).map((r) => ({
            id: String(r.id),
            title: String(r.title),
            room: String(r.room) as RoomName,
            estimatedPi: Number(r.estimated_pi || 0),
            status: String(r.status) as DeclutterItemRecord['status'],
            createdAt: String(r.created_at),
          }));
          return jsonResponse({ items, declutter });
        }

        const chkPatch = pathname.match(/^\/api\/checklist\/([A-Za-z0-9_-]+)$/);
        if (method === 'PATCH' && chkPatch) {
          const body = await readJsonBody(request);
          const completed = Boolean(body.completed);
          const now = completed ? new Date().toISOString() : null;
          const upd = await env.DB.prepare('UPDATE checklist_items SET completed = ?, completed_at = ? WHERE id = ? AND user_id = ?')
            .bind(completed ? 1 : 0, now, chkPatch[1], user.id)
            .run();
          if (!upd.meta.changes) return jsonResponse({ error: 'Checklist item not found' }, 404);
          const r = await env.DB.prepare('SELECT * FROM checklist_items WHERE id = ?').bind(chkPatch[1]).first<Record<string, unknown>>();
          return jsonResponse({
            item: {
              id: String(r!.id),
              milestone: String(r!.milestone),
              daysBefore: Number(r!.days_before),
              title: String(r!.title),
              category: String(r!.category || 'general'),
              completed: Number(r!.completed) === 1,
              completedAt: r!.completed_at ? String(r!.completed_at) : null,
            },
          });
        }

        if (method === 'GET' && pathname === '/api/checklist/export.ics') {
          const cRows = await env.DB.prepare('SELECT * FROM checklist_items WHERE user_id = ? ORDER BY days_before DESC').bind(user.id).all<Record<string, unknown>>();
          const items: ChecklistItemRecord[] = (cRows.results || []).map((r) => ({
            id: String(r.id),
            milestone: String(r.milestone),
            daysBefore: Number(r.days_before),
            title: String(r.title),
            category: String(r.category || 'general'),
            completed: Number(r.completed) === 1,
            completedAt: r.completed_at ? String(r.completed_at) : null,
          }));
          const ics = buildChecklistIcs({
            moveTitle: user.moveTitle,
            moveDateIso: user.moveDate || new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10),
            items,
          });
          return withSecurityHeaders(
            new Response(ics, {
              headers: {
                'Content-Type': 'text/calendar; charset=utf-8',
                'Content-Disposition': 'attachment; filename="movebox-countdown.ics"',
              },
            }),
          );
        }

        if (method === 'POST' && pathname === '/api/declutter') {
          const body = await readJsonBody(request);
          const title = typeof body.title === 'string' ? body.title.trim() : '';
          if (!title) return jsonResponse({ error: 'Item title is required' }, 400);
          const room = typeof body.room === 'string' && VALID_ROOMS.has(body.room) ? (body.room as RoomName) : 'Living Room';
          const id = randomId('dcl');
          const now = new Date().toISOString();
          const estimatedPi = Math.max(0, Number(body.estimatedPi || 0));
          await env.DB.prepare('INSERT INTO declutter_items (id, user_id, title, room, estimated_pi, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(id, user.id, title.slice(0, 120), room, estimatedPi, 'to_sell', now)
            .run();
          return jsonResponse({ item: { id, title: title.slice(0, 120), room, estimatedPi, status: 'to_sell', createdAt: now } }, 201);
        }

        const dclPatch = pathname.match(/^\/api\/declutter\/([A-Za-z0-9_-]+)$/);
        if (method === 'PATCH' && dclPatch) {
          const body = await readJsonBody(request);
          const status = body.status;
          if (!['to_sell', 'listed', 'sold', 'donated'].includes(String(status))) return jsonResponse({ error: 'Invalid status' }, 400);
          const upd = await env.DB.prepare('UPDATE declutter_items SET status = ? WHERE id = ? AND user_id = ?').bind(String(status), dclPatch[1], user.id).run();
          if (!upd.meta.changes) return jsonResponse({ error: 'Declutter item not found' }, 404);
          const r = await env.DB.prepare('SELECT * FROM declutter_items WHERE id = ?').bind(dclPatch[1]).first<Record<string, unknown>>();
          return jsonResponse({
            item: {
              id: String(r!.id),
              title: String(r!.title),
              room: String(r!.room) as RoomName,
              estimatedPi: Number(r!.estimated_pi || 0),
              status: String(r!.status),
              createdAt: String(r!.created_at),
            },
          });
        }

        // Fail-closed Pi Pass Payment Verification
        if (method === 'POST' && pathname === '/api/pass/approve') {
          const body = await readJsonBody(request);
          const paymentId = typeof body.paymentId === 'string' ? body.paymentId.trim() : '';
          const tier = typeof body.tier === 'string' ? (body.tier as PassTierId) : 'move_pass';
          const spec = PASS_TIERS.find((t) => t.id === tier && t.usdAmount > 0);
          if (!paymentId || !spec) return jsonResponse({ error: 'Valid paymentId and paid tier are required' }, 400);
          const piApiKey = (env.PI_API_KEY || '').trim();
          if (!piApiKey) return jsonResponse({ error: 'Live Pi payment verification is not configured (PI_API_KEY missing).' }, 503);
          const existing = await env.DB.prepare('SELECT id FROM pass_orders WHERE payment_id = ?').bind(paymentId).first();
          if (existing) return jsonResponse({ error: 'PAYMENT_ALREADY_PROCESSED' }, 409);
          const { rate } = await fetchLivePegPayRate(env);
          const q = quoteUsdInPi(spec.usdAmount, rate);
          const expectedPiAmount = q.piAmount;
          const piPayment = await fetchPiPaymentRecord(env, paymentId, piApiKey);
          if (!piPayment) return jsonResponse({ error: 'Pi payment lookup failed' }, 502);
          if (readPiPaymentUserUid(piPayment) !== user.piUid) {
            return jsonResponse({ error: 'Payment does not belong to this Pi account' }, 403);
          }
          if (!piPaymentAmountMatches(piPayment, expectedPiAmount)) {
            return jsonResponse({ error: 'Payment amount does not match the server-quoted Pi amount' }, 400);
          }
          const approveRes = await fetch(`${piApiBase(env)}/v2/payments/${encodeURIComponent(paymentId)}/approve`, {
            method: 'POST',
            headers: { Authorization: `Key ${piApiKey}`, 'Content-Type': 'application/json' },
          });
          if (!approveRes.ok) return jsonResponse({ error: `Pi payment approval failed (${approveRes.status})` }, 502);
          const now = new Date().toISOString();
          try {
            await env.DB.prepare(
              "INSERT INTO pass_orders (id, user_id, tier, usd_amount, pi_amount, pi_usd_rate, payment_id, txid, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'approved', ?, ?)",
            )
              .bind(randomId('ord'), user.id, spec.id, spec.usdAmount, expectedPiAmount, rate, paymentId, now, now)
              .run();
          } catch {
            return jsonResponse({ error: 'PAYMENT_ALREADY_PROCESSED' }, 409);
          }
          return jsonResponse({ ok: true, paymentId, tier: spec.id });
        }

        if (method === 'POST' && pathname === '/api/pass/complete') {
          const body = await readJsonBody(request);
          const paymentId = typeof body.paymentId === 'string' ? body.paymentId.trim() : '';
          const txid = typeof body.txid === 'string' ? body.txid.trim() : '';
          if (!paymentId || !txid) return jsonResponse({ error: 'Valid paymentId and txid are required' }, 400);
          const piApiKey = (env.PI_API_KEY || '').trim();
          if (!piApiKey) return jsonResponse({ error: 'Live Pi payment completion is not configured (PI_API_KEY missing).' }, 503);
          const order = await env.DB.prepare('SELECT * FROM pass_orders WHERE payment_id = ?').bind(paymentId).first<Record<string, unknown>>();
          if (!order) return jsonResponse({ error: 'Payment order not found' }, 404);
          if (String(order.user_id) !== user.id) return jsonResponse({ error: 'Payment belongs to a different account' }, 403);
          if (String(order.status) === 'completed') return jsonResponse({ error: 'PAYMENT_ALREADY_PROCESSED' }, 409);
          const usedTx = await env.DB.prepare('SELECT id FROM pass_orders WHERE txid = ?').bind(txid).first();
          if (usedTx) return jsonResponse({ error: 'PAYMENT_ALREADY_PROCESSED' }, 409);
          const piPayment = await fetchPiPaymentRecord(env, paymentId, piApiKey);
          if (!piPayment) return jsonResponse({ error: 'Pi payment lookup failed' }, 502);
          if (readPiPaymentUserUid(piPayment) !== user.piUid) {
            return jsonResponse({ error: 'Payment does not belong to this Pi account' }, 403);
          }
          if (!piPaymentAmountMatches(piPayment, Number(order.pi_amount))) {
            return jsonResponse({ error: 'Payment amount does not match the approved Pi amount' }, 400);
          }
          const recordedTxid = readPiPaymentTxid(piPayment);
          if (recordedTxid && recordedTxid !== txid) {
            return jsonResponse({ error: 'Transaction id does not match the Pi payment record' }, 400);
          }
          const completeRes = await fetch(`${piApiBase(env)}/v2/payments/${encodeURIComponent(paymentId)}/complete`, {
            method: 'POST',
            headers: { Authorization: `Key ${piApiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ txid }),
          });
          if (!completeRes.ok) return jsonResponse({ error: `Pi payment completion failed (${completeRes.status})` }, 502);
          const completeBody = (await completeRes.json().catch(() => null)) as PiPaymentRecord | null;
          const completedTxid = readPiPaymentTxid(completeBody);
          if (!recordedTxid && completedTxid && completedTxid !== txid) {
            return jsonResponse({ error: 'Transaction id does not match the Pi payment record' }, 400);
          }
          const now = new Date().toISOString();
          const orderTier = String(order.tier) as PassTierId;
          await env.DB.prepare("UPDATE pass_orders SET status = 'completed', txid = ?, updated_at = ? WHERE payment_id = ? AND user_id = ?")
            .bind(txid, now, paymentId, user.id)
            .run();
          await env.DB.prepare('UPDATE users SET pass_tier = ?, pass_unlocked_at = ?, updated_at = ? WHERE id = ?')
            .bind(orderTier, now, now, user.id)
            .run();
          return jsonResponse({ ok: true, user: await getUserById(env.DB, user.id), tier: orderTier });
        }

        return jsonResponse({ error: 'API route not found' }, 404);
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Internal server error' }, 500);
      }
    }

    // Static assets (JS, CSS, SVG, ICO, PNG, manifest.json)
    if (pathname.includes('.') && !pathname.endsWith('.html')) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        return withSecurityHeaders(assetRes);
      }
    }

    // SPA HTML response with real HTTP 404 + X-Robots-Tag: noindex, nofollow on unknown routes
    const indexRes = await env.ASSETS.fetch(new Request(new URL('/index.html', request.url)));
    const rawHtml = await indexRes.text();

    let isFound = false;
    if (isValidStaticAppRoute(pathname)) {
      isFound = true;
    } else {
      const guestMatch = matchGuestShareRoute(pathname);
      if (guestMatch) {
        try {
          const link = await env.DB.prepare('SELECT id FROM share_links WHERE token = ? AND revoked = 0').bind(guestMatch.token).first();
          if (link) isFound = true;
        } catch {
          isFound = false;
        }
      } else {
        const peekMatch = matchPeekRoute(pathname);
        if (peekMatch) {
          try {
            const link = await env.DB.prepare('SELECT user_id FROM share_links WHERE token = ? AND revoked = 0').bind(peekMatch.token).first<{ user_id: string }>();
            if (link) {
              const box = await env.DB.prepare('SELECT id FROM boxes WHERE user_id = ? AND UPPER(box_code) = UPPER(?)')
                .bind(link.user_id, peekMatch.boxCode)
                .first();
              if (box) isFound = true;
            }
          } catch {
            isFound = false;
          }
        }
      }
    }

    if (!isFound) {
      return withSecurityHeaders(
        new Response(applyNotFoundSeo(rawHtml), {
          status: 404,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        }),
      );
    }

    return withSecurityHeaders(
      new Response(applyRouteSeo(rawHtml, pathname, origin), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );
  },
};
