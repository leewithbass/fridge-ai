import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse, getIdempotencyKey } from '@/lib/http';
import { ManualItemCreateSchema } from '@/lib/validators';
import { createManualItem, listItems } from '@/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    await requireAuth(req);
    const { searchParams } = new URL(req.url);
    const data = listItems({
      q: searchParams.get('q') || undefined,
      location: searchParams.get('location') || 'all',
      status: searchParams.get('status') || 'active',
      sort: searchParams.get('sort') || 'recent',
      cursor: searchParams.get('cursor'),
      limit: Number(searchParams.get('limit') || 50),
    });
    return NextResponse.json(data, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    await requireAuth(req, true);
    const idemKey = getIdempotencyKey(req);
    const body = await req.json().catch(() => null);
    const parsed = ManualItemCreateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '食材参数有误', parsed.error.flatten().fieldErrors);
    }

    const result = createManualItem(parsed.data, idemKey);
    return NextResponse.json(result, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
