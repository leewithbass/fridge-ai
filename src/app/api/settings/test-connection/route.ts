import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/http';
import { testAiConnection } from '@/lib/llm';
import { TestConnectionSchema } from '@/lib/validators';
import { resolveTestConnectionCredentials } from '@/services/settings';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    await requireAuth(req, true);
    const body = await req.json().catch(() => null);
    const parsed = TestConnectionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_INPUT', '测试参数有误', parsed.error.flatten().fieldErrors);
    }

    // Enforces v2.1 rule: use_saved_key is rejected with 400 if origin differs from saved api_base_url
    const creds = resolveTestConnectionCredentials(parsed.data);
    const result = await testAiConnection(creds);
    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
