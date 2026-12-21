import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { errorResponse } from '@/lib/http';
import { listHistoryEvents } from '@/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    await requireAuth(req);
    const { searchParams } = new URL(req.url);
    const data = listHistoryEvents({
      item_id: searchParams.get('item_id') || undefined,
      action: searchParams.get('action') || undefined,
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
