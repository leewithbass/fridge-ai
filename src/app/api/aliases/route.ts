import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { AliasQuerySchema } from '@/lib/validators';
import { listAliases } from '@/services/aliases';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    await requireAuth(req);
    const { searchParams } = new URL(req.url);
    const parsed = AliasQuerySchema.safeParse({
      q: searchParams.get('q') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_QUERY', '查询参数无效');
    }

    return NextResponse.json(
      { aliases: listAliases(parsed.data.q, parsed.data.limit) },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return errorResponse(err);
  }
}
