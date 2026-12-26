import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isPiSandbox, isSandboxOrigin } from '../../src/lib/pi.js';
import {
  CSP_HEADER,
  applyNotFoundSeo,
  applyRouteSeo,
  buildBazaarNetBrowseUrl,
  buildBazaarNetSellUrl,
  buildChecklistIcs,
  buildPegPayQuotes,
  buildRobotsTxt,
  buildSitemapXml,
  parsePegPayPiUsdRate,
  quoteUsdInPi,
} from '../../shared/routes.js';
import {
  generateDamageClaimPdf,
  generateMasterInventoryPdf,
  generateQrLabelsPdf,
} from '../../shared/pdf.js';
import { FREE_BOX_LIMIT, hasUnlimitedBoxes } from '../../shared/types.js';
import type { BoxRecord, ConditionProofRecord } from '../../shared/types.js';

test('isPiSandbox strictly matches sandbox.minepi.com hostname and rejects spoofed lookalikes', () => {
  assert.equal(isPiSandbox({ hostname: 'sandbox.minepi.com', referrer: '', ancestorOrigins: [] }), true);
  assert.equal(isPiSandbox({ hostname: 'movebox.devwrightlabs.workers.dev', referrer: 'https://sandbox.minepi.com/app/movebox', ancestorOrigins: [] }), true);
  assert.equal(isPiSandbox({ hostname: 'movebox.devwrightlabs.workers.dev', referrer: '', ancestorOrigins: ['https://sandbox.minepi.com'] }), true);

  // Spoofed lookalikes MUST return false
  assert.equal(isPiSandbox({ hostname: 'evil-sandbox.minepi.com', referrer: '', ancestorOrigins: [] }), false);
  assert.equal(isPiSandbox({ hostname: 'movebox.devwrightlabs.workers.dev', referrer: 'https://evil-sandbox.minepi.com/app', ancestorOrigins: [] }), false);
  assert.equal(isPiSandbox({ hostname: 'movebox.devwrightlabs.workers.dev', referrer: 'https://sandbox.minepi.com.evil.test/', ancestorOrigins: [] }), false);
  assert.equal(isPiSandbox({ hostname: 'movebox.devwrightlabs.workers.dev', referrer: 'https://pinet.com/', ancestorOrigins: ['https://minepi.com'] }), false);
  assert.equal(isSandboxOrigin('not-a-valid-url'), false);
});

test('PegPay exact integer quoteUsdInPi and 5-tier pricing quotes', () => {
  const q = quoteUsdInPi(3.99, 0.05711);
  assert.ok(q.piAmount > 69 && q.piAmount < 70.5, `expected ~69.87 Pi, got ${q.piAmount}`);
  assert.equal(q.pricePi, q.piAmount.toFixed(2));
  assert.equal(quoteUsdInPi(0, 0.05711).piAmount, 0);

  const quotes = buildPegPayQuotes(0.05711, 'fallback');
  assert.equal(quotes.tiers.length, 5);
  assert.deepEqual(
    quotes.tiers.map((t) => t.id),
    ['free', 'move_pass', 'claim_pack', 'household_annual', 'small_office'],
  );
  assert.equal(FREE_BOX_LIMIT, 10);
  assert.equal(hasUnlimitedBoxes('free'), false);
  assert.equal(hasUnlimitedBoxes('claim_pack'), false);
  assert.equal(hasUnlimitedBoxes('move_pass'), true);
  assert.equal(hasUnlimitedBoxes('household_annual'), true);
  assert.equal(hasUnlimitedBoxes('small_office'), true);
});

test('SHA-256 photo fingerprint determinism', () => {
  const sample = Buffer.from('movebox-pre-move-tv-photo-bytes');
  const h1 = crypto.createHash('sha256').update(sample).digest('hex');
  const h2 = crypto.createHash('sha256').update(sample).digest('hex');
  assert.equal(h1, h2);
  assert.match(h1, /^[a-f0-9]{64}$/);
});

test('PDF generators produce valid %PDF- bytes for QR Labels, Master Inventory, and Certified Damage Claim', async () => {
  const boxes: BoxRecord[] = [
    {
      id: 'box_1',
      boxCode: 'BOX-001',
      room: 'Kitchen',
      items: ['Coffee kettle', 'Wi-Fi router', 'Phone chargers'],
      priorities: ['night1', 'fragile'],
      isHeavy: false,
      status: 'packed',
      notes: 'Open first on Night 1',
      storageUnit: '',
      photoKey: null,
      photoUrl: null,
      photoSha256: null,
      createdAt: '2026-12-25T19:00:00.000Z',
      updatedAt: '2026-12-25T19:00:00.000Z',
    },
  ];
  const qrPdf = await generateQrLabelsPdf({
    moveTitle: 'Nassau Move',
    boxes,
    shareToken: 'tok_test123456',
    origin: 'https://movebox.devwrightlabs.workers.dev',
  });
  assert.ok(qrPdf.byteLength > 1000, 'QR Labels PDF should be non-empty');
  assert.equal(Buffer.from(qrPdf.slice(0, 5)).toString('ascii'), '%PDF-');

  const invPdf = await generateMasterInventoryPdf({
    moveTitle: 'Nassau Move',
    piUsername: 'pioneer_test',
    moveDate: '2027-01-15',
    boxes,
  });
  assert.ok(invPdf.byteLength > 800, 'Master Inventory PDF should be non-empty');
  assert.equal(Buffer.from(invPdf.slice(0, 5)).toString('ascii'), '%PDF-');

  const proofs: ConditionProofRecord[] = [
    {
      id: 'prf_1',
      boxCode: 'BOX-004',
      itemName: '65-inch OLED TV',
      declaredValuePi: 120,
      preNotes: 'Zero scratches before loading',
      prePhotoKey: 'p_00000000000000000000000000000001.jpg',
      prePhotoUrl: '/api/photos/p_00000000000000000000000000000001.jpg',
      prePhotoSha256: 'a'.repeat(64),
      preCapturedAt: '2026-12-25T19:00:00.000Z',
      damaged: true,
      postNotes: 'Cracked screen corner after truck unload',
      postPhotoKey: 'p_00000000000000000000000000000002.jpg',
      postPhotoUrl: '/api/photos/p_00000000000000000000000000000002.jpg',
      postPhotoSha256: 'b'.repeat(64),
      postCapturedAt: '2026-12-26T15:00:00.000Z',
      createdAt: '2026-12-25T19:00:00.000Z',
      updatedAt: '2026-12-26T15:00:00.000Z',
    },
  ];
  const claimPdf = await generateDamageClaimPdf({
    claimId: 'MBX-TEST001',
    moveTitle: 'Nassau Move',
    piUsername: 'pioneer_test',
    moveDate: '2027-01-15',
    proofs,
  });
  assert.ok(claimPdf.byteLength > 800, 'Damage Claim PDF should be non-empty');
  assert.equal(Buffer.from(claimPdf.slice(0, 5)).toString('ascii'), '%PDF-');
});

test('SEO helpers, CSP, ICS calendar export, and BazaarNet declutter links', () => {
  assert.ok(CSP_HEADER.includes("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com"));
  assert.ok(!CSP_HEADER.match(/script-src[^;]*unsafe-inline/));

  const sampleHtml = '<html><head><title>MoveBox</title><meta name="robots" content="index, follow" /><link rel="canonical" href="https://movebox.devwrightlabs.workers.dev/" /></head></html>';
  const notFound = applyNotFoundSeo(sampleHtml);
  assert.ok(notFound.includes('content="noindex, nofollow"'));
  assert.ok(!notFound.includes('rel="canonical"'));

  const valid = applyRouteSeo(sampleHtml, '/pass', 'https://movebox.devwrightlabs.workers.dev');
  assert.ok(valid.includes('href="https://movebox.devwrightlabs.workers.dev/pass"'));

  assert.ok(buildRobotsTxt().includes('Sitemap: https://movebox.devwrightlabs.workers.dev/sitemap.xml'));
  assert.ok(buildSitemapXml().includes('<loc>https://movebox.devwrightlabs.workers.dev/</loc>'));
  assert.equal(buildBazaarNetSellUrl('IKEA Desk'), 'https://p2pbazaar.net/sell?title=IKEA%20Desk&ref=movebox');
  assert.equal(buildBazaarNetBrowseUrl('IKEA Desk'), 'https://p2pbazaar.net/browse?q=IKEA%20Desk&ref=movebox');

  const ics = buildChecklistIcs({
    moveTitle: 'My Move',
    moveDateIso: '2027-02-01',
    items: [
      { id: '1', milestone: '2 Weeks Out', daysBefore: 14, title: 'Transfer Wi-Fi', category: 'utilities', completed: false, completedAt: null },
    ],
  });
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('BEGIN:VEVENT'));
  assert.ok(ics.includes('Transfer Wi-Fi'));
  assert.ok(ics.includes('END:VCALENDAR'));
});

test('Cloudflare Worker contains ZERO runtime auto-DDL statements', () => {
  const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker.ts'), 'utf8');
  assert.ok(!/CREATEs+TABLE/i.test(workerSrc), 'worker.ts must not contain CREATE TABLE');
  assert.ok(!/ALTERs+TABLE/i.test(workerSrc), 'worker.ts must not contain ALTER TABLE');
  assert.ok(!/CREATEs+(?:UNIQUEs+)?INDEX/i.test(workerSrc), 'worker.ts must not contain CREATE INDEX');
  assert.ok(workerSrc.includes('PHOTOS_BUCKET'), 'worker.ts must use R2 PHOTOS_BUCKET binding');
});

test('parsePegPayPiUsdRate reads piUsdRate and priceUsd from live and nested PegPay payloads', () => {
  assert.equal(parsePegPayPiUsdRate({ piUsdRate: 0.42 }), 0.42);
  assert.equal(parsePegPayPiUsdRate({ priceUsd: 0.05711 }), 0.05711);
  assert.equal(parsePegPayPiUsdRate({ data: { piUsdRate: 0.42 } }), 0.42);
  assert.equal(parsePegPayPiUsdRate({ data: { priceUsd: '0.31' } }), 0.31);
  assert.equal(parsePegPayPiUsdRate({ piUsd: 0.2 }), 0.2);
  assert.equal(parsePegPayPiUsdRate({ nope: true }), null);
  assert.equal(parsePegPayPiUsdRate(null), null);
});

test('session signing has no hardcoded fallback secret in Worker or Express auth', () => {
  const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker.ts'), 'utf8');
  const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/auth.ts'), 'utf8');
  for (const src of [workerSrc, authSrc]) {
    assert.ok(!src.includes('movebox-worker-default-secret'));
    assert.ok(!src.includes('movebox-local-dev-secret-change-in-prod'));
    assert.ok(!/SESSION_SECRET\s*\|\|\s*['"][^'"]+['"]/.test(src), 'SESSION_SECRET must not fall back to a static string');
    assert.ok(src.includes('crypto.getRandomValues'));
  }
  assert.ok(workerSrc.includes('https://pi-gateway.internal/v1/dashboard/price'));
  assert.ok(!workerSrc.includes('INSERT OR REPLACE'));
});
