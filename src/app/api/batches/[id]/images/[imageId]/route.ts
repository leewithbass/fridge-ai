import fs from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/db';
import { batchImages } from '@/db/schema';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { resolveRetainedImagePath } from '@/lib/image';
import { ImageMimeEnum, ImageRouteParamsSchema } from '@/lib/validators';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; imageId: string }> };

export async function GET(req: Request, ctx: Ctx) {
  try {
    await requireAuth(req);
    const rawParams = await ctx.params;
    const parsed = ImageRouteParamsSchema.safeParse(rawParams);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_PARAMS', '无效的批次或图片 ID');
    }

    const db = getDb();
    const row = db
      .select()
      .from(batchImages)
      .where(
        and(eq(batchImages.batchId, parsed.data.id), eq(batchImages.id, parsed.data.imageId))
      )
      .get();

    if (!row || !row.retainedPath) {
      throw new AppError(404, 'IMAGE_NOT_FOUND', '保留原图不存在或已清理');
    }

    const mimeCheck = ImageMimeEnum.safeParse(row.mimeType);
    if (!mimeCheck.success) {
      throw new AppError(404, 'IMAGE_NOT_FOUND', '图片类型不受支持');
    }

    const safePath = resolveRetainedImagePath(row.retainedPath);
    if (!safePath) {
      throw new AppError(404, 'IMAGE_NOT_FOUND', '保留原图文件不存在');
    }

    const data = fs.readFileSync(safePath);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': mimeCheck.data,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
