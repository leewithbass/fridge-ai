import { NextResponse } from 'next/server';
import {
  assertSameOrigin,
  checkLoginRateLimit,
  createSessionToken,
  getSessionCookieOptions,
  SESSION_COOKIE,
  verifyAccessToken,
} from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { LoginSchema } from '@/lib/validators';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
    checkLoginRateLimit(clientIp);

    const raw = await req.json().catch(() => null);
    const parsed = LoginSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '请输入访问口令');
    }

    if (!verifyAccessToken(parsed.data.token)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '访问口令错误');
    }

    const token = createSessionToken();
    const res = NextResponse.json(
      { ok: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    res.cookies.set(SESSION_COOKIE, token, getSessionCookieOptions(req));
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
