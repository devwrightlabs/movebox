import type { ChecklistItemRecord, PassTierSpec, PegPayQuoteResponse, PegPayTierQuote } from './types.js';
import { PASS_TIERS } from './types.js';

export const DEFAULT_PUBLIC_ORIGIN = 'https://movebox.devwrightlabs.workers.dev';
export const DEFAULT_PEGPAY_API_URL = 'https://pi-gateway-app.pages.dev';
export const DEFAULT_FALLBACK_PI_USD_RATE = 0.05711;

export const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' https://sdk.minepi.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://socialchain.app https://api.minepi.com",
  "frame-ancestors 'self' https://*.pinet.com https://*.minepi.com",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP_HEADER,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
};

const STATIC_APP_ROUTES = new Set([
  '/',
  '/app',
  '/capture',
  '/labels',
  '/share',
  '/claims',
  '/checklist',
  '/pass',
]);

export function isValidStaticAppRoute(pathname: string): boolean {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return STATIC_APP_ROUTES.has(clean);
}

export function matchGuestShareRoute(pathname: string): { role: 'mover' | 'household'; token: string } | null {
  const m = pathname.match(/^\/(mover|household)\/([A-Za-z0-9_-]{8,80})\/?$/);
  if (!m) return null;
  return { role: m[1] as 'mover' | 'household', token: m[2] };
}

export function matchPeekRoute(pathname: string): { token: string; boxCode: string } | null {
  const m = pathname.match(/^\/peek\/([A-Za-z0-9_-]{8,80})\/([A-Za-z0-9_-]{2,32})\/?$/);
  if (!m) return null;
  return { token: m[1], boxCode: m[2] };
}

export function applyNotFoundSeo(html: string): string {
  let out = html.replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '');
  if (/<meta\s+name=["']robots["'][^>]*>/i.test(out)) {
    out = out.replace(/<meta\s+name=["']robots["'][^>]*>/i, '<meta name="robots" content="noindex, nofollow" />');
  } else {
    out = out.replace(/<\/head>/i, '  <meta name="robots" content="noindex, nofollow" />\n  </head>');
  }
  out = out.replace(/<title>[^<]*<\/title>/i, '<title>Page Not Found — MoveBox</title>');
  return out;
}

export function applyRouteSeo(html: string, pathname: string, origin = DEFAULT_PUBLIC_ORIGIN): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : '/';
  const canonicalUrl = cleanOrigin + cleanPath;
  let out = html;
  if (/<link\s+rel=["']canonical["'][^>]*>/i.test(out)) {
    out = out.replace(/<link\s+rel=["']canonical["'][^>]*>/i, '<link rel="canonical" href="' + canonicalUrl + '" />');
  }
  return out;
}

export function buildRobotsTxt(origin = DEFAULT_PUBLIC_ORIGIN): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /mover/',
    'Disallow: /household/',
    'Disallow: /peek/',
    '',
    'Sitemap: ' + cleanOrigin + '/sitemap.xml',
    '',
  ].join('\n');
}

export function buildSitemapXml(origin = DEFAULT_PUBLIC_ORIGIN): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const urls = ['/', '/pass'];
  const entries = urls
    .map(
      (u) =>
        '  <url>\n    <loc>' +
        cleanOrigin +
        u +
        '</loc>\n    <changefreq>weekly</changefreq>\n    <priority>' +
        (u === '/' ? '1.0' : '0.8') +
        '</priority>\n  </url>',
    )
    .join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + entries + '\n</urlset>\n';
}

function decimalToScaled(value: number | string, scale: number): bigint {
  let s = typeof value === 'number' ? String(value) : String(value).trim();
  if (/e/i.test(s)) s = Number(value).toFixed(scale + 6);
  let neg = false;
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  }
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') {
    throw new RangeError('Invalid decimal: ' + value);
  }
  const [w = '0', f = ''] = s.split('.');
  const frac = (f + '0'.repeat(scale)).slice(0, scale);
  let n = BigInt(w || '0') * 10n ** BigInt(scale) + BigInt(frac || '0');
  if (f.length > scale && Number(f[scale]) >= 5) n += 1n;
  return neg ? -n : n;
}

function ceilDivBig(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

function scaledToNumber(n: bigint, scale: number): number {
  const neg = n < 0n;
  const a = neg ? -n : n;
  const base = 10n ** BigInt(scale);
  const v = Number(a / base) + Number(a % base) / Number(base);
  return neg ? -v : v;
}

export function formatPi2(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0.00';
  return (Math.round(n * 100) / 100).toFixed(2);
}

/**
 * Exact integer cents/stroops USD->Pi quote matching PegPay's quoteUsdInPi().
 */
export function quoteUsdInPi(
  usdAmount: number,
  piUsdRate: number,
  buffer = 0,
): { piAmount: number; pricePi: string; stroops: string } {
  if (usdAmount <= 0) {
    return { piAmount: 0, pricePi: '0.00', stroops: '0' };
  }
  const cents = decimalToScaled(usdAmount, 2);
  const rate = decimalToScaled(piUsdRate, 12);
  const buf = decimalToScaled(buffer, 6);
  if (rate <= 0n) throw new RangeError('piUsdRate must be positive');
  const numerator = cents * (1_000_000n + buf) * 1_000_000_000_000n;
  const denominator = 100n * rate;
  const microPi = ceilDivBig(numerator, denominator);
  const piAmount = scaledToNumber(microPi, 6);
  return {
    piAmount,
    pricePi: formatPi2(piAmount),
    stroops: (microPi * 10n).toString(),
  };
}

export function buildPegPayQuotes(
  piUsdRate: number,
  rateSource: 'pegpay_live' | 'fallback',
  tiers: PassTierSpec[] = PASS_TIERS,
): PegPayQuoteResponse {
  const quotedTiers: PegPayTierQuote[] = tiers.map((t) => {
    const q = quoteUsdInPi(t.usdAmount, piUsdRate);
    return {
      id: t.id,
      name: t.name,
      usdAmount: t.usdAmount,
      piAmount: q.piAmount,
      pricePi: q.pricePi,
      cadence: t.cadence,
      badge: t.badge,
      summary: t.summary,
      features: t.features,
    };
  });
  return {
    piUsdRate,
    rateSource,
    fetchedAt: new Date().toISOString(),
    tiers: quotedTiers,
  };
}

export function buildBazaarNetSellUrl(itemTitle: string): string {
  const q = encodeURIComponent(itemTitle.trim());
  return 'https://p2pbazaar.net/sell?title=' + q + '&ref=movebox';
}

export function buildBazaarNetBrowseUrl(itemTitle: string): string {
  const q = encodeURIComponent(itemTitle.trim());
  return 'https://p2pbazaar.net/browse?q=' + q + '&ref=movebox';
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function formatIcsDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return '' + y + m + d;
}

export function buildChecklistIcs(args: {
  moveTitle: string;
  moveDateIso: string;
  items: ChecklistItemRecord[];
}): string {
  const base = new Date(args.moveDateIso.includes('T') ? args.moveDateIso : args.moveDateIso + 'T12:00:00Z');
  const anchor = Number.isNaN(base.getTime()) ? new Date() : base;
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DevWright Labs//MoveBox//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + escapeIcsText(args.moveTitle || 'MoveBox Countdown'),
  ];

  for (const item of args.items) {
    const due = new Date(anchor.getTime() - item.daysBefore * 86_400_000);
    const nextDay = new Date(due.getTime() + 86_400_000);
    lines.push(
      'BEGIN:VEVENT',
      'UID:movebox-' + item.id + '@movebox.app',
      'DTSTAMP:' + dtStamp,
      'DTSTART;VALUE=DATE:' + formatIcsDate(due),
      'DTEND;VALUE=DATE:' + formatIcsDate(nextDay),
      'SUMMARY:' + escapeIcsText('[MoveBox — ' + item.milestone + '] ' + item.title),
      'DESCRIPTION:' + escapeIcsText('MoveBox milestone: ' + item.milestone + '. Status: ' + (item.completed ? 'Done' : 'Pending') + '.'),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

export function parsePegPayPiUsdRate(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const json = payload as Record<string, unknown>;
  const nested = json.data && typeof json.data === 'object' ? (json.data as Record<string, unknown>) : null;
  const candidates = [
    json.piUsdRate,
    json.priceUsd,
    json.piUsd,
    json.price,
    json.rate,
    nested?.piUsdRate,
    nested?.priceUsd,
    nested?.piUsd,
    nested?.price,
    nested?.rate,
  ];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === '') continue;
    const raw = Number(candidate);
    if (Number.isFinite(raw) && raw > 0.0001 && raw < 10000) return raw;
  }
  return null;
}

export interface PiPaymentRecord {
  user_uid?: unknown;
  amount?: unknown;
  transaction?: { txid?: unknown } | null;
}

export function readPiPaymentUserUid(payment: PiPaymentRecord | null): string {
  return payment && typeof payment.user_uid === 'string' ? payment.user_uid.trim() : '';
}

export function readPiPaymentTxid(payment: PiPaymentRecord | null): string {
  const txid = payment?.transaction && typeof payment.transaction === 'object' ? payment.transaction.txid : undefined;
  return typeof txid === 'string' ? txid.trim() : '';
}

export function piPaymentAmountMatches(payment: PiPaymentRecord | null, expectedPiAmount: number): boolean {
  const amount = Number(payment?.amount);
  return Number.isFinite(amount) && Math.abs(amount - expectedPiAmount) <= 0.02;
}
