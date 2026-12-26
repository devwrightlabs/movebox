import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createApp } from '../../server/index.js';

// Tiny 1x1 JPEG bytes for photo upload test
const TINY_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

async function startPiMeStub() {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer valid-pi-token') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uid: 'pi-uid-777', username: 'pioneer_alice' }));
      return;
    }
    if (auth === 'Bearer incomplete-pi-token') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uid: 'pi-uid-999', username: '' }));
      return;
    }
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${addr.port}/v2/me` };
}

test('MoveBox full E2E suite (Pi Auth, Boxes, 10-Box Cap, R2-ready Photos, Role-Scoped Mover/Household Shares, Claims, Checklist/.ics, Headers & 404)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'movebox-e2e-'));
  const piStub = await startPiMeStub();
  process.env.PI_PLATFORM_ME_URL = piStub.url;
  process.env.SESSION_SECRET = 'e2e-test-session-secret';

  const { app, store } = createApp({
    dbPath: path.join(tmpDir, 'test.db'),
    photosDir: path.join(tmpDir, 'photos'),
    distDir: path.resolve(process.cwd(), 'dist'),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => piStub.server.close(() => resolve()));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Security headers, robots.txt, sitemap.xml, manifest.json, and real HTTP 404
  const homeRes = await fetch(`${base}/`);
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get('x-frame-options'), null, 'X-Frame-Options must be omitted');
  assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((homeRes.headers.get('content-security-policy') || '').includes("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com"));

  const robotsRes = await fetch(`${base}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  assert.ok((await robotsRes.text()).includes('Sitemap:'));

  const sitemapRes = await fetch(`${base}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  assert.ok((await sitemapRes.text()).includes('<urlset'));

  const manifestRes = await fetch(`${base}/manifest.json`);
  assert.equal(manifestRes.status, 200);

  const notFoundRes = await fetch(`${base}/nonexistent-xyz`);
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  const notFoundHtml = await notFoundRes.text();
  assert.ok(notFoundHtml.includes('noindex, nofollow'));
  assert.ok(!notFoundHtml.includes('rel="canonical"'));

  // 2. Pi Auth (/v2/me) — invalid token, incomplete identity, spoofed fields rejected
  const badAuth = await fetch(`${base}/api/auth/pi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken: 'bad-token' }),
  });
  assert.equal(badAuth.status, 401);

  const incompleteAuth = await fetch(`${base}/api/auth/pi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken: 'incomplete-pi-token' }),
  });
  assert.equal(incompleteAuth.status, 401);

  // Send spoofed uid/username alongside valid token — server MUST trust ONLY Pi /v2/me!
  const goodAuth = await fetch(`${base}/api/auth/pi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken: 'valid-pi-token', uid: 'spoofed-uid', username: 'spoofed_admin' }),
  });
  assert.equal(goodAuth.status, 200);
  const authData = (await goodAuth.json()) as { user: { piUid: string; piUsername: string }; sessionToken: string };
  assert.equal(authData.user.piUid, 'pi-uid-777');
  assert.equal(authData.user.piUsername, 'pioneer_alice');
  const cookieHeader = (goodAuth.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookieHeader.startsWith('movebox_session='));

  // Verify both Bearer and Cookie auth work on /api/auth/me
  const meBearer = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${authData.sessionToken}` } });
  assert.equal(meBearer.status, 200);
  const meCookie = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader } });
  assert.equal(meCookie.status, 200);

  const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${authData.sessionToken}` };

  // 3. Photo upload (disk/R2 storage, ZERO blobs in SQLite)
  const photoRes = await fetch(`${base}/api/photos`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ contentType: 'image/jpeg', base64: TINY_JPEG_B64 }),
  });
  assert.equal(photoRes.status, 201);
  const photoData = (await photoRes.json()) as { key: string; url: string; sha256: string };
  assert.match(photoData.key, /^p_[a-f0-9]{32}.jpg$/);
  assert.match(photoData.sha256, /^[a-f0-9]{64}$/);
  const getPhoto = await fetch(`${base}${photoData.url}`);
  assert.equal(getPhoto.status, 200);
  assert.equal(getPhoto.headers.get('content-type'), 'image/jpeg');

  // 4. Create box + instant item search ("Wi-Fi router", "meds", "chargers")
  const box1Res = await fetch(`${base}/api/boxes`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      room: 'Office',
      items: ['Wi-Fi router', 'meds', 'USB-C chargers'],
      priorities: ['night1', 'fragile'],
      isHeavy: true,
      photoKey: photoData.key,
      photoSha256: photoData.sha256,
    }),
  });
  assert.equal(box1Res.status, 201);
  const { box: box1 } = (await box1Res.json()) as { box: { id: string; boxCode: string } };
  assert.equal(box1.boxCode, 'BOX-001');

  for (const term of ['Wi-Fi router', 'meds', 'chargers']) {
    const searchRes = await fetch(`${base}/api/boxes?q=${encodeURIComponent(term)}`, { headers: authHeaders });
    const searchJson = (await searchRes.json()) as { boxes: Array<{ boxCode: string }> };
    assert.equal(searchJson.boxes.length, 1);
    assert.equal(searchJson.boxes[0].boxCode, 'BOX-001');
  }

  // 5. Role-scoped Mover vs Household share links + live Loaded -> Unloaded check-offs
  const moverLinkRes = await fetch(`${base}/api/share-links`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ role: 'mover', allowCheckoff: true, label: 'Truck Crew' }),
  });
  assert.equal(moverLinkRes.status, 201);
  const { link: moverLink } = (await moverLinkRes.json()) as { link: { token: string } };

  const moverViewRes = await fetch(`${base}/api/share/${moverLink.token}`);
  assert.equal(moverViewRes.status, 200);
  const moverView = (await moverViewRes.json()) as { role: string; boxes: Array<Record<string, unknown>> };
  assert.equal(moverView.role, 'mover');
  assert.equal(moverView.boxes.length, 1);
  assert.equal(moverView.boxes[0].items, undefined, 'Mover scope MUST hide private item lists');
  assert.equal(moverView.boxes[0].photoUrl, undefined, 'Mover scope MUST hide private photos');

  // Check off Loaded -> Unloaded via public share endpoint
  const loadedRes = await fetch(`${base}/api/share/${moverLink.token}/boxes/${box1.id}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'loaded' }),
  });
  assert.equal(loadedRes.status, 200);
  const unloadedRes = await fetch(`${base}/api/share/${moverLink.token}/boxes/${box1.id}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'unloaded' }),
  });
  assert.equal(unloadedRes.status, 200);
  assert.equal(((await unloadedRes.json()) as { box: { status: string } }).box.status, 'unloaded');

  // Household link shows full items & photos
  const hhLinkRes = await fetch(`${base}/api/share-links`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ role: 'household', allowCheckoff: true, label: 'Family' }),
  });
  const { link: hhLink } = (await hhLinkRes.json()) as { link: { token: string } };
  const hhView = (await (await fetch(`${base}/api/share/${hhLink.token}`)).json()) as { boxes: Array<{ items: string[] }> };
  assert.ok(hhView.boxes[0].items.includes('Wi-Fi router'));

  // 6. Free tier 10-box cap enforcement (402 MOVE_PASS_REQUIRED on 11th box)
  for (let i = 2; i <= 10; i++) {
    const r = await fetch(`${base}/api/boxes`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ room: 'Kitchen', items: [`Item ${i}`], priorities: [] }),
    });
    assert.equal(r.status, 201, `Box ${i} should succeed`);
  }
  const box11 = await fetch(`${base}/api/boxes`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ room: 'Kitchen', items: ['Overflow item'], priorities: [] }),
  });
  assert.equal(box11.status, 402);
  const box11Json = (await box11.json()) as { code: string };
  assert.equal(box11Json.code, 'MOVE_PASS_REQUIRED');

  // 7. Condition SHA-256 proof + Post-move damage log + PDF downloads
  const sha = crypto.createHash('sha256').update('tv-photo').digest('hex');
  const claimRes = await fetch(`${base}/api/claims`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      boxCode: 'BOX-001',
      itemName: '65-inch OLED TV',
      declaredValuePi: 150,
      preNotes: 'Mint condition',
      prePhotoKey: photoData.key,
      prePhotoSha256: sha,
    }),
  });
  assert.equal(claimRes.status, 201);
  const { proof } = (await claimRes.json()) as { proof: { id: string } };

  const dmgRes = await fetch(`${base}/api/claims/${proof.id}/damage`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ postNotes: 'Cracked corner on delivery', postPhotoSha256: photoData.sha256 }),
  });
  assert.equal(dmgRes.status, 200);

  for (const pdfPath of ['/api/labels/pdf', '/api/inventory/pdf', '/api/claims/pdf']) {
    const r = await fetch(`${base}${pdfPath}`, { headers: { Authorization: `Bearer ${authData.sessionToken}` } });
    assert.equal(r.status, 200, `${pdfPath} should return 200`);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString('ascii'), '%PDF-');
  }

  // 8. Checklist, .ics export & BazaarNet Declutter
  const icsRes = await fetch(`${base}/api/checklist/export.ics`, { headers: { Authorization: `Bearer ${authData.sessionToken}` } });
  assert.equal(icsRes.status, 200);
  assert.ok((await icsRes.text()).includes('BEGIN:VCALENDAR'));

  const dclRes = await fetch(`${base}/api/declutter`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ title: 'Bookshelf', room: 'Living Room', estimatedPi: 40 }),
  });
  assert.equal(dclRes.status, 201);

  // 9. PegPay quotes & fail-closed payment verification (no PI_API_KEY -> 503, never auto-grants)
  const quotesRes = await fetch(`${base}/api/pass/quotes`);
  assert.equal(quotesRes.status, 200);
  const quotesJson = (await quotesRes.json()) as { tiers: unknown[] };
  assert.equal(quotesJson.tiers.length, 5);

  const prevKey = process.env.PI_API_KEY;
  delete process.env.PI_API_KEY;
  const spoofPay = await fetch(`${base}/api/pass/complete`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ paymentId: 'fake-id', txid: 'fake-tx', tier: 'move_pass' }),
  });
  assert.equal(spoofPay.status, 503);
  if (prevKey) process.env.PI_API_KEY = prevKey;
});

test('PegPay live piUsdRate parsing and hardened pass approve/complete (tier lock, cross-user 403, replay 409)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'movebox-pay-'));

  const piMe = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (auth === 'Bearer user-b-token') {
      res.end(JSON.stringify({ uid: 'pi-uid-b', username: 'pioneer_bob' }));
      return;
    }
    res.end(JSON.stringify({ uid: 'pi-uid-a', username: 'pioneer_alice' }));
  });
  await new Promise<void>((resolve) => piMe.listen(0, '127.0.0.1', resolve));

  const payments = new Map<string, { user_uid: string; amount: number; transaction: { txid: string } | null }>();
  const piPay = http.createServer((req, res) => {
    const url = req.url || '';
    const m = url.match(/^\/v2\/payments\/([^/]+)(?:\/(approve|complete))?$/);
    if (!m) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    const paymentId = decodeURIComponent(m[1]);
    const action = m[2];
    const record = payments.get(paymentId);
    if (!record) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'payment missing' }));
      return;
    }
    if (req.method === 'POST' && action === 'complete') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) as { txid?: string } : {};
        record.transaction = { txid: body.txid || '' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(record));
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(record));
  });
  await new Promise<void>((resolve) => piPay.listen(0, '127.0.0.1', resolve));

  const pegpay = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ piUsdRate: 0.42 }));
  });
  await new Promise<void>((resolve) => pegpay.listen(0, '127.0.0.1', resolve));

  const prev = {
    me: process.env.PI_PLATFORM_ME_URL,
    api: process.env.PI_API_URL,
    key: process.env.PI_API_KEY,
    peg: process.env.PEGPAY_API_URL,
    secret: process.env.SESSION_SECRET,
  };
  process.env.PI_PLATFORM_ME_URL = `http://127.0.0.1:${(piMe.address() as { port: number }).port}/v2/me`;
  process.env.PI_API_URL = `http://127.0.0.1:${(piPay.address() as { port: number }).port}`;
  process.env.PI_API_KEY = 'test-pi-api-key';
  process.env.PEGPAY_API_URL = `http://127.0.0.1:${(pegpay.address() as { port: number }).port}`;
  process.env.SESSION_SECRET = 'e2e-test-session-secret';

  const { app, store } = createApp({
    dbPath: path.join(tmpDir, 'pay.db'),
    photosDir: path.join(tmpDir, 'photos'),
    distDir: path.resolve(process.cwd(), 'dist'),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => piMe.close(() => resolve()));
    await new Promise<void>((resolve) => piPay.close(() => resolve()));
    await new Promise<void>((resolve) => pegpay.close(() => resolve()));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.env.PI_PLATFORM_ME_URL = prev.me;
    process.env.PI_API_URL = prev.api;
    if (prev.key === undefined) delete process.env.PI_API_KEY; else process.env.PI_API_KEY = prev.key;
    if (prev.peg === undefined) delete process.env.PEGPAY_API_URL; else process.env.PEGPAY_API_URL = prev.peg;
    if (prev.secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prev.secret;
  });

  const quotesRes = await fetch(`${base}/api/pass/quotes`);
  assert.equal(quotesRes.status, 200);
  const quotes = (await quotesRes.json()) as { rateSource: string; piUsdRate: number; tiers: Array<{ id: string; piAmount: number }> };
  assert.equal(quotes.rateSource, 'pegpay_live');
  assert.equal(quotes.piUsdRate, 0.42);
  const movePass = quotes.tiers.find((tier) => tier.id === 'move_pass');
  assert.ok(movePass);

  const signIn = async (accessToken: string) => {
    const res = await fetch(`${base}/api/auth/pi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { sessionToken: string; user: { piUid: string; passTier: string } };
  };
  const userA = await signIn('user-a-token');
  const userB = await signIn('user-b-token');

  payments.set('pay-a-1', { user_uid: 'pi-uid-a', amount: movePass!.piAmount, transaction: null });

  const approve = await fetch(`${base}/api/pass/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-1', tier: 'move_pass' }),
  });
  assert.equal(approve.status, 200);

  const replayApprove = await fetch(`${base}/api/pass/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-1', tier: 'move_pass' }),
  });
  assert.equal(replayApprove.status, 409);
  assert.equal(((await replayApprove.json()) as { error: string }).error, 'PAYMENT_ALREADY_PROCESSED');

  const crossUser = await fetch(`${base}/api/pass/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-1', txid: 'tx-a-1', tier: 'small_office' }),
  });
  assert.equal(crossUser.status, 403);

  const complete = await fetch(`${base}/api/pass/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-1', txid: 'tx-a-1', tier: 'small_office' }),
  });
  assert.equal(complete.status, 200);
  const completed = (await complete.json()) as { user: { passTier: string }; tier: string };
  assert.equal(completed.tier, 'move_pass');
  assert.equal(completed.user.passTier, 'move_pass');

  const replayComplete = await fetch(`${base}/api/pass/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-1', txid: 'tx-a-1', tier: 'move_pass' }),
  });
  assert.equal(replayComplete.status, 409);
  assert.equal(((await replayComplete.json()) as { error: string }).error, 'PAYMENT_ALREADY_PROCESSED');

  payments.set('pay-a-2', { user_uid: 'pi-uid-a', amount: movePass!.piAmount, transaction: null });
  const approve2 = await fetch(`${base}/api/pass/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-2', tier: 'move_pass' }),
  });
  assert.equal(approve2.status, 200);
  const reusedTxid = await fetch(`${base}/api/pass/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.sessionToken}` },
    body: JSON.stringify({ paymentId: 'pay-a-2', txid: 'tx-a-1' }),
  });
  assert.equal(reusedTxid.status, 409);
  assert.equal(((await reusedTxid.json()) as { error: string }).error, 'PAYMENT_ALREADY_PROCESSED');
});
