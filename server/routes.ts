import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import type { LocalDatabase } from './db.js';
import {
  SESSION_COOKIE_NAME,
  extractSessionToken,
  signSessionToken,
  verifyPiAccessToken,
  verifySessionToken,
} from './auth.js';
import {
  DEFAULT_FALLBACK_PI_USD_RATE,
  DEFAULT_PEGPAY_API_URL,
  buildChecklistIcs,
  buildPegPayQuotes,
  parsePegPayPiUsdRate,
  piPaymentAmountMatches,
  quoteUsdInPi,
  readPiPaymentTxid,
  readPiPaymentUserUid,
  type PiPaymentRecord,
} from '../shared/routes.js';
import {
  FREE_BOX_LIMIT,
  PASS_TIERS,
  PRIORITY_TAGS,
  ROOMS,
  hasUnlimitedBoxes,
  type BoxStatus,
  type PassTierId,
  type PriorityTagId,
  type RoomName,
  type ShareRole,
} from '../shared/types.js';
import {
  generateDamageClaimPdf,
  generateMasterInventoryPdf,
  generateQrLabelsPdf,
} from '../shared/pdf.js';

const VALID_ROOMS = new Set<string>(ROOMS.map((r) => r.id));
const VALID_PRIORITIES = new Set<string>(PRIORITY_TAGS.map((p) => p.id));
const VALID_STATUSES = new Set<BoxStatus>(['packed', 'loaded', 'unloaded', 'unpacked']);
const VALID_ROLES = new Set<ShareRole>(['mover', 'household']);

async function fetchLivePegPayRate(): Promise<{ rate: number; source: 'pegpay_live' | 'fallback' }> {
  const baseUrl = (process.env.PEGPAY_API_URL || DEFAULT_PEGPAY_API_URL).replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(`${baseUrl}/v1/dashboard/price`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        const json = await res.json();
        const raw = parsePegPayPiUsdRate(json);
        if (raw !== null) {
          return { rate: raw, source: 'pegpay_live' };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Graceful fallback
  }
  return { rate: DEFAULT_FALLBACK_PI_USD_RATE, source: 'fallback' };
}

export function createApiRouter(store: LocalDatabase): express.Router {
  const router = express.Router();

  const requireAuth = (req: Request, res: Response): { userId: string; piUid: string; piUsername: string } | null => {
    const session = verifySessionToken(extractSessionToken(req));
    if (!session) {
      res.status(401).json({ error: 'Authentication required' });
      return null;
    }
    const user = store.getUserById(session.userId);
    if (!user) {
      res.status(401).json({ error: 'Session user not found' });
      return null;
    }
    return session;
  };

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'movebox', timestamp: new Date().toISOString() });
  });

  // --- Pi Auth ONLY (/v2/me server-side verification, trusts ONLY Pi-returned uid & username) ---
  router.post('/auth/pi', async (req, res) => {
    const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    if (!accessToken || accessToken.length < 4) {
      res.status(400).json({ error: 'Missing Pi accessToken' });
      return;
    }
    try {
      const verified = await verifyPiAccessToken(accessToken);
      const user = store.upsertPiUser(verified.uid, verified.username);
      const sessionToken = signSessionToken({
        userId: user.id,
        piUid: user.piUid,
        piUsername: user.piUsername,
      });
      const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === 'true';
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        httpOnly: true,
        secure: isSecure,
        sameSite: isSecure ? 'none' : 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: '/',
      });
      res.json({ user, sessionToken });
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Pi authentication failed' });
    }
  });

  router.get('/auth/me', (req, res) => {
    const session = verifySessionToken(extractSessionToken(req));
    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const user = store.getUserById(session.userId);
    if (!user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    res.json({ user });
  });

  router.post('/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.patch('/me/move', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const updated = store.updateUserMoveSettings(session.userId, {
      moveDate: req.body?.moveDate,
      moveTitle: req.body?.moveTitle,
    });
    res.json({ user: updated });
  });

  // --- Photo Storage (Local disk in Express; R2 PHOTOS_BUCKET in Cloudflare Worker — ZERO blobs in DB) ---
  router.post('/photos', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const contentType = typeof req.body?.contentType === 'string' ? req.body.contentType : 'image/jpeg';
    const base64 = typeof req.body?.base64 === 'string' ? req.body.base64.trim() : '';
    if (!base64) {
      res.status(400).json({ error: 'Missing base64 image payload' });
      return;
    }
    try {
      const cleanB64 = base64.includes(',') ? base64.split(',')[1] : base64;
      const bytes = Buffer.from(cleanB64, 'base64');
      const saved = store.storePhoto(bytes, contentType);
      res.status(201).json({
        key: saved.key,
        url: `/api/photos/${saved.key}`,
        sha256: saved.sha256,
        contentType: saved.contentType,
        bytes: saved.bytes,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Photo upload failed' });
    }
  });

  router.get('/photos/:key', (req, res) => {
    const photo = store.readPhoto(req.params.key);
    if (!photo) {
      res.status(404).json({ error: 'Photo not found' });
      return;
    }
    res.setHeader('Content-Type', photo.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(photo.bytes);
  });

  // --- Boxes CRUD & Instant Search ---
  router.get('/boxes', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const boxes = store.listBoxes(session.userId, {
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      room: typeof req.query.room === 'string' ? req.query.room : undefined,
      priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
    });
    res.json({ boxes });
  });

  router.post('/boxes', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const user = store.getUserById(session.userId)!;
    if (!hasUnlimitedBoxes(user.passTier) && user.boxCount >= FREE_BOX_LIMIT) {
      res.status(402).json({
        error: `Free Starter includes up to ${FREE_BOX_LIMIT} boxes. Upgrade to Move Pass (paid in Pi via PegPay) for unlimited boxes.`,
        code: 'MOVE_PASS_REQUIRED',
        limit: FREE_BOX_LIMIT,
      });
      return;
    }

    const room = typeof req.body?.room === 'string' && VALID_ROOMS.has(req.body.room) ? (req.body.room as RoomName) : 'Living Room';
    const rawItems: unknown[] = Array.isArray(req.body?.items)
      ? req.body.items
      : typeof req.body?.items === 'string'
        ? req.body.items.split(/[,\n]+/)
        : [];
    const items = rawItems
      .map((s) => String(s).trim())
      .filter(Boolean)
      .slice(0, 60);

    const rawPrios: unknown[] = Array.isArray(req.body?.priorities) ? req.body.priorities : [];
    const priorities = rawPrios.filter((p): p is PriorityTagId => typeof p === 'string' && VALID_PRIORITIES.has(p));

    const status = typeof req.body?.status === 'string' && VALID_STATUSES.has(req.body.status as BoxStatus) ? (req.body.status as BoxStatus) : 'packed';

    try {
      const box = store.createBox(session.userId, {
        boxCode: typeof req.body?.boxCode === 'string' ? req.body.boxCode : undefined,
        room,
        items,
        priorities,
        isHeavy: Boolean(req.body?.isHeavy),
        status,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : '',
        storageUnit: typeof req.body?.storageUnit === 'string' ? req.body.storageUnit : '',
        photoKey: typeof req.body?.photoKey === 'string' ? req.body.photoKey : null,
        photoSha256: typeof req.body?.photoSha256 === 'string' ? req.body.photoSha256 : null,
      });
      res.status(201).json({ box });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create box' });
    }
  });

  router.patch('/boxes/:id', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.room === 'string' && VALID_ROOMS.has(req.body.room)) patch.room = req.body.room;
    if (Array.isArray(req.body?.items)) {
      patch.items = req.body.items.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 60);
    }
    if (Array.isArray(req.body?.priorities)) {
      patch.priorities = req.body.priorities.filter((p: unknown) => typeof p === 'string' && VALID_PRIORITIES.has(p));
    }
    if (typeof req.body?.isHeavy === 'boolean') patch.isHeavy = req.body.isHeavy;
    if (typeof req.body?.status === 'string' && VALID_STATUSES.has(req.body.status as BoxStatus)) patch.status = req.body.status;
    if (typeof req.body?.notes === 'string') patch.notes = req.body.notes;
    if (typeof req.body?.storageUnit === 'string') patch.storageUnit = req.body.storageUnit;
    if (req.body?.photoKey !== undefined) patch.photoKey = req.body.photoKey;
    if (req.body?.photoSha256 !== undefined) patch.photoSha256 = req.body.photoSha256;

    const updated = store.updateBox(session.userId, req.params.id, patch);
    if (!updated) {
      res.status(404).json({ error: 'Box not found' });
      return;
    }
    res.json({ box: updated });
  });

  router.delete('/boxes/:id', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    if (!store.deleteBox(session.userId, req.params.id)) {
      res.status(404).json({ error: 'Box not found' });
      return;
    }
    res.json({ ok: true });
  });

  // --- PDF Exports (QR Box Labels PDF, Master Inventory PDF, Certified Damage Claim PDF) ---
  router.get('/labels/pdf', async (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const user = store.getUserById(session.userId)!;
    const boxes = store.listBoxes(session.userId);
    const shareToken = store.ensureDefaultShareToken(session.userId, 'household');
    const origin = (process.env.PUBLIC_ORIGIN || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const bytes = await generateQrLabelsPdf({ moveTitle: user.moveTitle, boxes, shareToken, origin });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="movebox-qr-labels.pdf"');
    res.send(Buffer.from(bytes));
  });

  router.get('/inventory/pdf', async (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const user = store.getUserById(session.userId)!;
    const boxes = store.listBoxes(session.userId);
    const bytes = await generateMasterInventoryPdf({
      moveTitle: user.moveTitle,
      piUsername: user.piUsername,
      moveDate: user.moveDate,
      boxes,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="movebox-master-inventory.pdf"');
    res.send(Buffer.from(bytes));
  });

  router.get('/claims/pdf', async (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const user = store.getUserById(session.userId)!;
    const proofs = store.listConditionProofs(session.userId);
    const claimId = 'MBX-' + crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
    const bytes = await generateDamageClaimPdf({
      claimId,
      moveTitle: user.moveTitle,
      piUsername: user.piUsername,
      moveDate: user.moveDate,
      proofs,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="movebox-damage-claim-${claimId.toLowerCase()}.pdf"`);
    res.send(Buffer.from(bytes));
  });

  // --- Role-Scoped Share Links (mover vs household) ---
  router.get('/share-links', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    res.json({ links: store.listShareLinks(session.userId) });
  });

  router.post('/share-links', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const role: ShareRole = typeof req.body?.role === 'string' && VALID_ROLES.has(req.body.role as ShareRole) ? (req.body.role as ShareRole) : 'mover';
    const allowCheckoff = req.body?.allowCheckoff !== false;
    const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
    const link = store.createShareLink(session.userId, role, allowCheckoff, label);
    res.status(201).json({ link });
  });

  router.delete('/share-links/:id', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    if (!store.revokeShareLink(session.userId, req.params.id)) {
      res.status(404).json({ error: 'Share link not found' });
      return;
    }
    res.json({ ok: true });
  });

  // Public Guest Share & Scan-to-Peek endpoints (zero-login, role-scoped)
  router.get('/share/:token', (req, res) => {
    const payload = store.getGuestSharePayload(req.params.token);
    if (!payload) {
      res.status(404).json({ error: 'Share link not found or revoked' });
      return;
    }
    res.json(payload);
  });

  router.post('/share/:token/boxes/:boxId/status', (req, res) => {
    const status = req.body?.status;
    if (typeof status !== 'string' || !VALID_STATUSES.has(status as BoxStatus)) {
      res.status(400).json({ error: 'Invalid box status' });
      return;
    }
    const updated = store.updateBoxStatusViaShare(req.params.token, req.params.boxId, status as BoxStatus);
    if (!updated) {
      res.status(404).json({ error: 'Share link or box not found, or check-off disabled' });
      return;
    }
    res.json({ box: updated });
  });

  router.get('/peek/:token/:boxCode', (req, res) => {
    const result = store.getPeekBox(req.params.token, req.params.boxCode);
    if (!result) {
      res.status(404).json({ error: 'Box or QR link not found' });
      return;
    }
    res.json(result);
  });

  // --- Pre-Move Condition Proofs & Post-Move Damage Log ---
  router.get('/claims', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    res.json({ proofs: store.listConditionProofs(session.userId) });
  });

  router.post('/claims', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const itemName = typeof req.body?.itemName === 'string' ? req.body.itemName.trim() : '';
    const prePhotoSha256 = typeof req.body?.prePhotoSha256 === 'string' ? req.body.prePhotoSha256.trim().toLowerCase() : '';
    if (!itemName) {
      res.status(400).json({ error: 'Item name is required' });
      return;
    }
    if (!/^[a-f0-9]{64}$/.test(prePhotoSha256)) {
      res.status(400).json({ error: 'Valid 64-char SHA-256 photo fingerprint is required' });
      return;
    }
    const proof = store.createConditionProof(session.userId, {
      boxCode: typeof req.body?.boxCode === 'string' ? req.body.boxCode : '',
      itemName,
      declaredValuePi: Number(req.body?.declaredValuePi || 0),
      preNotes: typeof req.body?.preNotes === 'string' ? req.body.preNotes : '',
      prePhotoKey: typeof req.body?.prePhotoKey === 'string' ? req.body.prePhotoKey : null,
      prePhotoSha256,
    });
    res.status(201).json({ proof });
  });

  router.post('/claims/:id/damage', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const postNotes = typeof req.body?.postNotes === 'string' ? req.body.postNotes.trim() : '';
    if (!postNotes) {
      res.status(400).json({ error: 'Damage description is required' });
      return;
    }
    const updated = store.logPostMoveDamage(session.userId, req.params.id, {
      postNotes,
      postPhotoKey: typeof req.body?.postPhotoKey === 'string' ? req.body.postPhotoKey : null,
      postPhotoSha256: typeof req.body?.postPhotoSha256 === 'string' ? req.body.postPhotoSha256.trim().toLowerCase() : null,
    });
    if (!updated) {
      res.status(404).json({ error: 'Condition proof not found' });
      return;
    }
    res.json({ proof: updated });
  });

  // --- Moving Countdown Checklist, .ics Export & BazaarNet Declutter Bridge ---
  router.get('/checklist', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    res.json({
      items: store.listChecklist(session.userId),
      declutter: store.listDeclutter(session.userId),
    });
  });

  router.patch('/checklist/:id', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const item = store.toggleChecklistItem(session.userId, req.params.id, Boolean(req.body?.completed));
    if (!item) {
      res.status(404).json({ error: 'Checklist item not found' });
      return;
    }
    res.json({ item });
  });

  router.get('/checklist/export.ics', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const user = store.getUserById(session.userId)!;
    const items = store.listChecklist(session.userId);
    const ics = buildChecklistIcs({
      moveTitle: user.moveTitle,
      moveDateIso: user.moveDate || new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10),
      items,
    });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="movebox-countdown.ics"');
    res.send(ics);
  });

  router.post('/declutter', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Item title is required' });
      return;
    }
    const room = typeof req.body?.room === 'string' && VALID_ROOMS.has(req.body.room) ? (req.body.room as RoomName) : 'Living Room';
    const item = store.createDeclutterItem(session.userId, {
      title,
      room,
      estimatedPi: Number(req.body?.estimatedPi || 0),
    });
    res.status(201).json({ item });
  });

  router.patch('/declutter/:id', (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const status = req.body?.status;
    if (!['to_sell', 'listed', 'sold', 'donated'].includes(status)) {
      res.status(400).json({ error: 'Invalid declutter status' });
      return;
    }
    const item = store.updateDeclutterStatus(session.userId, req.params.id, status);
    if (!item) {
      res.status(404).json({ error: 'Declutter item not found' });
      return;
    }
    res.json({ item });
  });

  // --- Public PegPay Pricing Quotes & Fail-Closed Pi Payment Verification ---
  router.get('/pass/quotes', async (_req, res) => {
    const { rate, source } = await fetchLivePegPayRate();
    res.json(buildPegPayQuotes(rate, source));
  });

  async function fetchPiPaymentRecord(paymentId: string, piApiKey: string): Promise<PiPaymentRecord | null> {
    const base = (process.env.PI_API_URL || 'https://api.minepi.com').replace(/\/+$/, '');
    const res = await fetch(`${base}/v2/payments/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      headers: { Authorization: `Key ${piApiKey}`, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as PiPaymentRecord;
  }

  router.post('/pass/approve', async (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const paymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId.trim() : '';
    const tier = typeof req.body?.tier === 'string' ? (req.body.tier as PassTierId) : 'move_pass';
    const spec = PASS_TIERS.find((t) => t.id === tier && t.usdAmount > 0);
    if (!paymentId || !spec) {
      res.status(400).json({ error: 'Valid paymentId and paid tier are required' });
      return;
    }
    const piApiKey = (process.env.PI_API_KEY || '').trim();
    if (!piApiKey) {
      res.status(503).json({ error: 'Live Pi payment verification is not configured on this server (PI_API_KEY missing).' });
      return;
    }
    if (store.getPassOrderByPaymentId(paymentId)) {
      res.status(409).json({ error: 'PAYMENT_ALREADY_PROCESSED' });
      return;
    }
    const { rate } = await fetchLivePegPayRate();
    const quoted = quoteUsdInPi(spec.usdAmount, rate);
    const expectedPiAmount = quoted.piAmount;
    const piPayment = await fetchPiPaymentRecord(paymentId, piApiKey);
    if (!piPayment) {
      res.status(502).json({ error: 'Pi payment lookup failed' });
      return;
    }
    if (readPiPaymentUserUid(piPayment) !== session.piUid) {
      res.status(403).json({ error: 'Payment does not belong to this Pi account' });
      return;
    }
    if (!piPaymentAmountMatches(piPayment, expectedPiAmount)) {
      res.status(400).json({ error: 'Payment amount does not match the server-quoted Pi amount' });
      return;
    }
    const base = (process.env.PI_API_URL || 'https://api.minepi.com').replace(/\/+$/, '');
    const approveRes = await fetch(`${base}/v2/payments/${encodeURIComponent(paymentId)}/approve`, {
      method: 'POST',
      headers: { Authorization: `Key ${piApiKey}`, 'Content-Type': 'application/json' },
    });
    if (!approveRes.ok) {
      res.status(502).json({ error: `Pi payment approval failed (${approveRes.status})` });
      return;
    }
    const inserted = store.insertApprovedPassOrder({
      userId: session.userId,
      tier: spec.id,
      usdAmount: spec.usdAmount,
      piAmount: expectedPiAmount,
      piUsdRate: rate,
      paymentId,
    });
    if (!inserted) {
      res.status(409).json({ error: 'PAYMENT_ALREADY_PROCESSED' });
      return;
    }
    res.json({ ok: true, paymentId, tier: spec.id });
  });

  router.post('/pass/complete', async (req, res) => {
    const session = requireAuth(req, res);
    if (!session) return;
    const paymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId.trim() : '';
    const txid = typeof req.body?.txid === 'string' ? req.body.txid.trim() : '';
    if (!paymentId || !txid) {
      res.status(400).json({ error: 'Valid paymentId and txid are required' });
      return;
    }
    const piApiKey = (process.env.PI_API_KEY || '').trim();
    if (!piApiKey) {
      res.status(503).json({ error: 'Live Pi payment completion is not configured on this server (PI_API_KEY missing).' });
      return;
    }
    const order = store.getPassOrderByPaymentId(paymentId);
    if (!order) {
      res.status(404).json({ error: 'Payment order not found' });
      return;
    }
    if (order.userId !== session.userId) {
      res.status(403).json({ error: 'Payment belongs to a different account' });
      return;
    }
    if (order.status === 'completed') {
      res.status(409).json({ error: 'PAYMENT_ALREADY_PROCESSED' });
      return;
    }
    if (store.isTxidUsed(txid)) {
      res.status(409).json({ error: 'PAYMENT_ALREADY_PROCESSED' });
      return;
    }
    const piPayment = await fetchPiPaymentRecord(paymentId, piApiKey);
    if (!piPayment) {
      res.status(502).json({ error: 'Pi payment lookup failed' });
      return;
    }
    if (readPiPaymentUserUid(piPayment) !== session.piUid) {
      res.status(403).json({ error: 'Payment does not belong to this Pi account' });
      return;
    }
    if (!piPaymentAmountMatches(piPayment, Number(order.piAmount))) {
      res.status(400).json({ error: 'Payment amount does not match the approved Pi amount' });
      return;
    }
    const recordedTxid = readPiPaymentTxid(piPayment);
    if (recordedTxid && recordedTxid !== txid) {
      res.status(400).json({ error: 'Transaction id does not match the Pi payment record' });
      return;
    }
    const base = (process.env.PI_API_URL || 'https://api.minepi.com').replace(/\/+$/, '');
    const completeRes = await fetch(`${base}/v2/payments/${encodeURIComponent(paymentId)}/complete`, {
      method: 'POST',
      headers: { Authorization: `Key ${piApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ txid }),
    });
    if (!completeRes.ok) {
      res.status(502).json({ error: `Pi payment completion failed (${completeRes.status})` });
      return;
    }
    const completeBody = (await completeRes.json().catch(() => null)) as PiPaymentRecord | null;
    const completedTxid = readPiPaymentTxid(completeBody);
    if (!recordedTxid && completedTxid && completedTxid !== txid) {
      res.status(400).json({ error: 'Transaction id does not match the Pi payment record' });
      return;
    }
    store.completePassOrder(paymentId, txid, session.userId, order.tier);
    res.json({ ok: true, user: store.getUserById(session.userId), tier: order.tier });
  });

  return router;
}
