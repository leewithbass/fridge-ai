import { eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { getDb } from '@/db';
import { mutationRequests } from '@/db/schema';
import { AppError, errorResponse, getIdempotencyKey, sha256Hex, assertSameOrigin } from '@/lib/http';
import { deleteRetainedImage, preprocessImages, saveRetainedImage } from '@/lib/image';
import { recognizeFoodImages } from '@/lib/llm';
import { SourceTypeEnum } from '@/lib/validators';
import { createRecognizedBatch, getBatchDetail } from '@/services/batches';
import { getSettingsRow, resolveActiveAiCredentials } from '@/services/settings';

export const dynamic = 'force-dynamic';

const MAX_CONCURRENT_RECOGNIZE = 2;
const MAX_CONTENT_LENGTH = 26 * 1024 * 1024; // 26 MB (25 MB files + multipart overhead)
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;
const TOTAL_DEADLINE_MS = 90_000;
const ENDPOINT_NAME = 'POST /api/recognize';

let activeRecognizeCount = 0;
const rateHits = new Map<string, number[]>();
const inFlight = new Map<string, { requestHash: string; promise: Promise<unknown> }>();

function checkRateLimit(clientKey: string) {
  const now = Date.now();
  const recent = (rateHits.get(clientKey) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    throw new AppError(429, 'RATE_LIMITED', '识别请求过于频繁，请 1 分钟后再试');
  }
  recent.push(now);
  rateHits.set(clientKey, recent);
}

/**
 * Counts actual streamed request bytes instead of trusting Content-Length alone.
 * Aborts immediately with 413 if the payload exceeds maxBytes.
 */
async function readRequestBodyWithLimit(req: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', '上传总大小超出 25 MB 限制');
  }
  if (!req.body) return Buffer.alloc(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AppError(413, 'PAYLOAD_TOO_LARGE', '上传总大小超出 25 MB 限制');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks);
}

function computeRecognizeRequestHash(
  sourceType: string,
  imageSha256List: string[],
  model: string
): string {
  const sortedHashes = [...imageSha256List].sort().join(',');
  return sha256Hex(`${sourceType}|${sortedHashes}|${model}`);
}

function assertIdempotencyHashMatch(
  existingEndpoint: string,
  existingHash: string,
  expectedEndpoint: string,
  expectedHash: string
) {
  if (existingEndpoint !== expectedEndpoint || existingHash !== expectedHash) {
    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', '相同的 Idempotency-Key 不能用于不同请求');
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const idemKey = getIdempotencyKey(req);
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';

    // 1. Stream-count actual bytes BEFORE parsing FormData (do not trust Content-Length alone)
    const rawBody = await readRequestBodyWithLimit(req, MAX_CONTENT_LENGTH);
    const contentType = req.headers.get('content-type') || '';
    const form = await new Response(new Uint8Array(rawBody), {
      headers: { 'content-type': contentType },
    }).formData();

    const sourceRaw = form.get('source_type');
    const sourceParsed = SourceTypeEnum.optional().safeParse(sourceRaw === null || sourceRaw === '' ? undefined : sourceRaw);
    if (!sourceParsed.success) {
      throw new AppError(400, 'INVALID_SOURCE_TYPE', '识别场景无效');
    }

    const files = form
      .getAll('files')
      .filter((f): f is File => typeof File !== 'undefined' && f instanceof File);

    const creds = resolveActiveAiCredentials();
    const settingsRow = getSettingsRow();
    const rawFileHashes = await Promise.all(
      files.map(async (f) => sha256Hex(Buffer.from(await f.arrayBuffer())))
    );
    const requestHash = computeRecognizeRequestHash(
      sourceParsed.data ?? 'auto',
      rawFileHashes,
      creds.model || ''
    );

    // 2. Persistent idempotency replay with strict request_hash validation
    if (idemKey) {
      const db = getDb();
      const persisted = db
        .select()
        .from(mutationRequests)
        .where(eq(mutationRequests.idempotencyKey, idemKey))
        .get();
      if (persisted) {
        assertIdempotencyHashMatch(
          persisted.endpoint,
          persisted.requestHash,
          ENDPOINT_NAME,
          requestHash
        );
        const stored = JSON.parse(persisted.responseJson) as { batch_id?: string };
        if (stored.batch_id) {
          const fresh = getBatchDetail(stored.batch_id);
          return NextResponse.json(
            { ...fresh, duplicate_candidates: [], replayed: true },
            { status: 200, headers: { 'Cache-Control': 'no-store' } }
          );
        }
      }
      const running = inFlight.get(idemKey);
      if (running) {
        assertIdempotencyHashMatch(
          ENDPOINT_NAME,
          running.requestHash,
          ENDPOINT_NAME,
          requestHash
        );
        const result = await running.promise;
        return NextResponse.json(result, {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
    }

    // 3. Sliding-window rate limit + global concurrency semaphore (max 2)
    checkRateLimit(clientIp);
    if (activeRecognizeCount >= MAX_CONCURRENT_RECOGNIZE) {
      throw new AppError(429, 'CONCURRENCY_LIMIT', '当前有 2 个识别任务正在处理，请稍后再试');
    }

    const deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
    activeRecognizeCount += 1;

    const work = async () => {
      const processed = await preprocessImages(files, sourceParsed.data);

      const retainedPaths: Array<string | null> = [];
      try {
        const llmOutput = await recognizeFoodImages(
          creds,
          sourceParsed.data,
          processed.map((p) => p.dataUrl),
          deadlineMs
        );

        for (const img of processed) {
          if (settingsRow.autoDeleteImage === 0) {
            retainedPaths.push(saveRetainedImage(img.buffer));
          } else {
            retainedPaths.push(null);
          }
        }

        // Persist batch + images + items + idempotency record in the SAME SQLite transaction
        const result = createRecognizedBatch({
          llmOutput,
          images: processed.map((img, idx) => ({
            position: img.position,
            sha256: img.sha256,
            mimeType: img.mimeType,
            retainedPath: retainedPaths[idx],
          })),
          keepNameAliases: settingsRow.keepNameAliases === 1,
          idempotency: idemKey
            ? {
                key: idemKey,
                endpoint: ENDPOINT_NAME,
                requestHash,
              }
            : undefined,
        });

        return result;
      } catch (err) {
        for (const rp of retainedPaths) {
          deleteRetainedImage(rp);
        }
        throw err;
      }
    };

    const promise = work();
    if (idemKey) inFlight.set(idemKey, { requestHash, promise });
    try {
      const result = await promise;
      return NextResponse.json(result, {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      });
    } finally {
      activeRecognizeCount = Math.max(0, activeRecognizeCount - 1);
      if (idemKey) inFlight.delete(idemKey);
    }
  } catch (err) {
    return errorResponse(err);
  }
}
