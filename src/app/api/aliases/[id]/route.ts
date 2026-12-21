import { NextResponse } from 'next/server';
import { AppError, errorResponse, assertSameOrigin } from '@/lib/http';
import { AliasIdParamSchema } from '@/lib/validators';
import { deleteAlias } from '@/services/aliases';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    assertSameOrigin(req);
    const { id } = await ctx.params;
    const parsedId = AliasIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_ID', '无效的别名 ID');
    }

    deleteAlias(parsedId.data);
    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return errorResponse(err);
  }
}
