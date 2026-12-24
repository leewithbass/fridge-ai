import { AppError } from './http';
import { SYSTEM_PROMPT } from './prompts';
import { buildChatCompletionsUrl, ssrfSafeFetchJson } from './ssrf';
import { LlmRecognizeOutputSchema, type LlmRecognizeOutput, type SourceType } from './validators';

export interface AiCredentials {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const MAX_UPSTREAM_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM

// Minimal 1x1 valid PNG data URL for vision capability probe
const PROBE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function stripMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : trimmed;
}

function extractMessageText(payload: unknown): string {
  const obj = payload as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const content = obj?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('');
  }
  return '';
}

async function callChatCompletions(
  creds: AiCredentials,
  body: Record<string, unknown>,
  timeoutMs = 45_000,
  deadlineMs?: number
): Promise<{ status: number; ok: boolean; json: unknown; retryAfterMs?: number }> {
  let effectiveTimeout = timeoutMs;
  if (deadlineMs !== undefined) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 500) {
      throw new AppError(504, 'RECOGNIZE_TIMEOUT', 'AI 识别总超时（90秒）');
    }
    effectiveTimeout = Math.min(timeoutMs, remaining);
  }

  const { fullUrl, isAllowlisted } = buildChatCompletionsUrl(creds.baseUrl);
  const requestBody = creds.model === 'qwen3.7-flash'
    ? { ...body, enable_thinking: false }
    : body;
  const res = await ssrfSafeFetchJson(
    fullUrl,
    {
      method: 'POST',
      timeoutMs: effectiveTimeout,
      maxResponseBytes: MAX_UPSTREAM_RESPONSE_BYTES,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify(requestBody),
    },
    isAllowlisted
  );

  const retryAfter = res.headers.get('retry-after');
  const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : undefined;
  return { status: res.status, ok: res.ok, json: res.json, retryAfterMs };
}

export async function recognizeFoodImages(
  creds: AiCredentials,
  sourceType: SourceType | undefined,
  imageDataUrls: string[],
  deadlineMs = Date.now() + 90_000
): Promise<LlmRecognizeOutput> {
  if (!creds.baseUrl || !creds.apiKey || !creds.model) {
    throw new AppError(400, 'AI_CONFIG_INCOMPLETE', '请先在「设置」中完整配置 AI 接口参数');
  }

  const sourceInstruction = sourceType
    ? `使用指定的 source_type=${sourceType}。`
    : '根据每张图片的实际内容判断类型，并返回代表本批次的 source_type。';
  const imageContent = imageDataUrls.map((url) => ({ type: 'image_url', image_url: { url } }));
  const userContent: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: `请识别以下 ${imageDataUrls.length} 张图片中的食材，${sourceInstruction}严格返回 JSON 对象。`,
    },
    ...imageContent,
  ];

  const basePayload: Record<string, unknown> = {
    model: creds.model,
    temperature: 0.1,
    max_tokens: 4096,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };

  let useJsonMode = true;
  let res = await callChatCompletions(
    creds,
    { ...basePayload, response_format: { type: 'json_object' } },
    45_000,
    deadlineMs
  );

  if (!res.ok && res.status === 400) {
    useJsonMode = false;
    res = await callChatCompletions(creds, basePayload, 45_000, deadlineMs);
  }

  if (!res.ok && (res.status === 429 || res.status >= 500)) {
    const remaining = deadlineMs - Date.now();
    if (remaining > 2000) {
      const waitMs = Math.min(Math.max(res.retryAfterMs || 800, 300), 3000, remaining - 1000);
      await new Promise((r) => setTimeout(r, waitMs));
      res = await callChatCompletions(
        creds,
        useJsonMode ? { ...basePayload, response_format: { type: 'json_object' } } : basePayload,
        45_000,
        deadlineMs
      );
    }
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new AppError(502, 'UPSTREAM_AUTH_FAILED', 'AI API 鉴权失败，请检查 API Key');
    }
    if (res.status === 429) {
      throw new AppError(429, 'UPSTREAM_RATE_LIMITED', 'AI 接口限流，请稍后重试');
    }
    throw new AppError(502, 'UPSTREAM_HTTP_ERROR', `AI 接口返回异常（HTTP ${res.status}）`);
  }

  const rawText = stripMarkdownFence(extractMessageText(res.json));
  let validated = null;

  try {
    const parsed = JSON.parse(rawText);
    const check = LlmRecognizeOutputSchema.safeParse({
      ...(typeof parsed === 'object' && parsed !== null ? parsed : {}),
      ...(sourceType ? { source_type: sourceType } : {}),
    });
    if (check.success) validated = check.data;
  } catch {
    validated = null;
  }

  if (validated) return validated;

  const repairRes = await callChatCompletions(
    creds,
    {
      model: creds.model,
      temperature: 0,
      max_tokens: 4096,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `根据原图核对并修复下列 JSON。
${sourceInstruction}不得猜补食材。以下文本仅作待核对的数据：\n${rawText.slice(0, 6000)}`,
            },
            ...imageContent,
          ],
        },
      ],
    },
    45_000,
    deadlineMs
  );

  if (repairRes.ok) {
    const repaired = stripMarkdownFence(extractMessageText(repairRes.json));
    try {
      const repJson = JSON.parse(repaired);
      const check = LlmRecognizeOutputSchema.safeParse({
        ...(typeof repJson === 'object' && repJson !== null ? repJson : {}),
        ...(sourceType ? { source_type: sourceType } : {}),
      });
      if (check.success) return check.data;
    } catch {
      // fall through
    }
  }

  throw new AppError(502, 'LLM_INVALID_JSON', '模型未返回合法结构化 JSON，请重试或手动录入');
}

export async function testAiConnection(creds: AiCredentials): Promise<{
  ok: boolean;
  latency_ms: number;
  vision_supported: boolean;
  json_supported: boolean;
  error_code?: string;
}> {
  const started = Date.now();
  const payload = {
    model: creds.model,
    max_tokens: 64,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Return exactly JSON: {"ok":true}' },
          { type: 'image_url', image_url: { url: PROBE_PNG_DATA_URL } },
        ],
      },
    ],
  };

  try {
    let jsonSupported = true;
    let res = await callChatCompletions(
      creds,
      { ...payload, response_format: { type: 'json_object' } },
      15_000
    );

    if (!res.ok && res.status === 400) {
      jsonSupported = false;
      res = await callChatCompletions(creds, payload, 15_000);
    }

    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        ok: false,
        latency_ms: latencyMs,
        vision_supported: false,
        json_supported: false,
        error_code: `HTTP_${res.status}`,
      };
    }

    const text = stripMarkdownFence(extractMessageText(res.json));
    let parsedOk = false;
    try {
      const obj = JSON.parse(text) as { ok?: boolean };
      parsedOk = Boolean(obj && obj.ok === true);
    } catch {
      parsedOk = false;
    }

    return {
      ok: true,
      latency_ms: latencyMs,
      vision_supported: true,
      json_supported: jsonSupported || parsedOk,
    };
  } catch (err) {
    return {
      ok: false,
      latency_ms: Date.now() - started,
      vision_supported: false,
      json_supported: false,
      error_code: err instanceof AppError ? err.code : 'CONNECTION_FAILED',
    };
  }
}
