import { NextResponse } from 'next/server';
import { assertSameOrigin, getSessionCookieOptions, SESSION_COOKIE } from '@/lib/auth';
import { errorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const res = NextResponse.json(
      { ok: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    res.cookies.set(SESSION_COOKIE, '', {
      ...getSessionCookieOptions(req),
      maxAge: 0,
    });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
