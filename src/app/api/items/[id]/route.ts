import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse, getIdempotencyKey } from '@/lib/http';
import { IdParamSchema, ItemPatchSchema } from '@/lib/validators';
import { editItem } from '@/services/inventory';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req, true);
    const idemKey = getIdempotencyKey(req);
    const { id } = await ctx.params;
    const parsedId = IdParamSchema.safeParse(id);
    if (!parsedId.success) throw new AppError(400, 'INVALID_ID', '无效的食材 ID');

    const body = await req.json().catch(() => null);
    const parsed = ItemPatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '修改参数有误', parsed.error.flatten().fieldErrors);
    }

    const result = editItem(parsedId.data, parsed.data, idemKey);
    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
