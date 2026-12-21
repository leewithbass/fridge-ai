import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse, getIdempotencyKey } from '@/lib/http';
import { ConsumeSchema, IdParamSchema } from '@/lib/validators';
import { consumeOrRestoreItem } from '@/services/inventory';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req, true);
    const idemKey = getIdempotencyKey(req);
    const { id } = await ctx.params;
    const parsedId = IdParamSchema.safeParse(id);
    if (!parsedId.success) throw new AppError(400, 'INVALID_ID', '无效的食材 ID');

    const body = await req.json().catch(() => null);
    const parsed = ConsumeSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '操作参数有误', parsed.error.flatten().fieldErrors);
    }

    const result = consumeOrRestoreItem(parsedId.data, parsed.data, idemKey);
    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
