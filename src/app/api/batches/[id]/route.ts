import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { BatchPatchSchema, IdParamSchema } from '@/lib/validators';
import { discardBatch, getBatchDetail, patchBatchDraft } from '@/services/batches';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req);
    const { id } = await ctx.params;
    const parsedId = IdParamSchema.safeParse(id);
    if (!parsedId.success) throw new AppError(400, 'INVALID_ID', '无效的批次 ID');
    return NextResponse.json(getBatchDetail(parsedId.data), {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req, true);
    const { id } = await ctx.params;
    const parsedId = IdParamSchema.safeParse(id);
    if (!parsedId.success) throw new AppError(400, 'INVALID_ID', '无效的批次 ID');

    const body = await req.json().catch(() => null);
    const parsed = BatchPatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '草稿数据格式有误', parsed.error.flatten().fieldErrors);
    }

    const updated = patchBatchDraft(parsedId.data, parsed.data.version, parsed.data.items);
    return NextResponse.json(updated, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req, true);
    const { id } = await ctx.params;
    const parsedId = IdParamSchema.safeParse(id);
    if (!parsedId.success) throw new AppError(400, 'INVALID_ID', '无效的批次 ID');
    return NextResponse.json(discardBatch(parsedId.data), {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
