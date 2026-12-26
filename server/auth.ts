import crypto from 'node:crypto';
import type { Request } from 'express';

export const SESSION_COOKIE_NAME = 'movebox_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;

let processSessionSecret: string | null = null;

export function getSessionSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured) return configured;
  if (!processSessionSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    processSessionSecret = Buffer.from(bytes).toString('hex');
  }
  return processSessionSecret;
}

export function signSessionToken(payload: { userId: string; piUid: string; piUsername: string }): string {
  const body = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined): { userId: string; piUid: string; piUsername: string } | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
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

export function extractSessionToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim()) return cookieToken.trim();
  return undefined;
}

export async function verifyPiAccessToken(accessToken: string): Promise<{ uid: string; username: string }> {
  const url = (process.env.PI_PLATFORM_ME_URL || 'https://api.minepi.com/v2/me').trim();
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Pi verification failed (${res.status})`);
  }
  const data = (await res.json()) as { uid?: unknown; username?: unknown };
  const uid = typeof data.uid === 'string' ? data.uid.trim() : '';
  const username = typeof data.username === 'string' ? data.username.trim() : '';
  if (!uid || !username) {
    throw new Error('Pi verification returned incomplete identity');
  }
  return { uid, username };
}
