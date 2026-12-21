import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    field_errors?: Record<string, string[] | undefined>;
    request_id: string;
  };
}

export class AppError extends Error {
  status: number;
  code: string;
  fieldErrors?: Record<string, string[] | undefined>;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string[] | undefined>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export function makeRequestId(): string {
  return `req_${crypto.randomBytes(8).toString('hex')}`;
}

export function errorResponse(err: unknown, requestId = makeRequestId()) {
  if (err instanceof AppError) {
    const body: ApiErrorBody = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.fieldErrors ? { field_errors: err.fieldErrors } : {}),
        request_id: requestId,
      },
    };
    return NextResponse.json(body, {
      status: err.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  console.error(`[api:${requestId}] unhandled error:`, err instanceof Error ? err.message : 'unknown');
  const body: ApiErrorBody = {
    error: {
      code: 'INTERNAL_ERROR',
      message: '服务处理失败，请稍后重试',
      request_id: requestId,
    },
  };
  return NextResponse.json(body, {
    status: 500,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function getIdempotencyKey(req: Request): string | null {
  const raw = req.headers.get('idempotency-key')?.trim();
  if (!raw) return null;
  if (raw.length > 128) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key 长度超出限制');
  }
  return raw;
}

export function assertSameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin) return; // Non-browser clients / same-origin fetch without Origin header
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return;
  try {
    const o = new URL(origin);
    if (o.host !== host) {
      throw new AppError(403, 'CSRF_BLOCKED', '跨站请求已被拦截');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(403, 'CSRF_BLOCKED', '无效的 Origin 请求头');
  }
}
