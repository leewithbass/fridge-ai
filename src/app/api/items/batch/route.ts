import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse, getIdempotencyKey } from '@/lib/http';
import { BatchCommitSchema } from '@/lib/validators';
import { commitBatchItems } from '@/services/inventory';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    await requireAuth(req, true);
    const idemKey = getIdempotencyKey(req);
    const body = await req.json().catch(() => null);
    const parsed = BatchCommitSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '批量入库参数有误', parsed.error.flatten().fieldErrors);
    }

    const result = commitBatchItems(parsed.data, idemKey);
    return NextResponse.json(result, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
