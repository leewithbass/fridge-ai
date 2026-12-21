import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { SettingsPatchSchema } from '@/lib/validators';
import { getPublicSettings, updateSettings } from '@/services/settings';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    await requireAuth(req);
    return NextResponse.json(getPublicSettings(), {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: Request) {
  try {
    await requireAuth(req, true);
    const body = await req.json().catch(() => null);
    const parsed = SettingsPatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '设置参数有误', parsed.error.flatten().fieldErrors);
    }

    const updated = updateSettings(parsed.data);
    return NextResponse.json(updated, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
