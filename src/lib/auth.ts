import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { getAccessToken, getSettingsSecret } from './env';
import { AppError } from './http';

export const SESSION_COOKIE = 'fridge_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

// Simple in-process rate limiter for login attempts
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function checkLoginRateLimit(clientKey: string) {
  const now = Date.now();
  const entry = loginAttempts.get(clientKey);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(clientKey, { count: 1, resetAt: now + 60_000 });
    return;
  }
  entry.count += 1;
  if (entry.count > 10) {
    throw new AppError(429, 'RATE_LIMITED', '登录尝试过于频繁，请 1 分钟后重试');
  }
}

function getSigningKey(): Buffer {
  try {
    return getSettingsSecret();
  } catch {
    return crypto.createHash('sha256').update(getAccessToken()).digest();
  }
}

export function createSessionToken(): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const nonce = crypto.randomBytes(12).toString('base64url');
  const payload = `${exp}.${nonce}`;
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const expected = crypto
    .createHmac('sha256', getSigningKey())
    .update(`${expStr}.${nonce}`)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyAccessToken(candidate: string): boolean {
  const expected = getAccessToken();
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function isRequestSecure(req?: Request): boolean {
  if (!req) return process.env.NODE_ENV === 'production';
  const proto = req.headers.get('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim() === 'https';
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export async function isAuthenticated(): Promise<boolean> {
  const store = await cookies();
  return verifySessionToken(store.get(SESSION_COOKIE)?.value);
}

export function assertSameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin) return; // Non-browser clients / same-origin fetch without Origin header
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return;
  try {
    const o = new URL(origin);
    if (o.host !== host) {
      throw new AppError(403, 'CSRF_BLOCKED', '跨站请求已被拦截');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(403, 'CSRF_BLOCKED', '无效的 Origin 请求头');
  }
}

export async function requireAuth(req: Request, checkCsrf = false) {
  if (checkCsrf) {
    assertSameOrigin(req);
  }
  const ok = await isAuthenticated();
  if (!ok) {
    throw new AppError(401, 'UNAUTHORIZED', '请先登录');
  }
}

export function getSessionCookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isRequestSecure(req),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}
