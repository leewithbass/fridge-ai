import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { getDb, nowUtcSql } from '@/db';
import { settings } from '@/db/schema';
import { decryptSecret, encryptSecret, extractLast4, maskApiKey } from '@/lib/crypto';
import { getBackupsDir, getEnvAiFallback } from '@/lib/env';
import { AppError } from '@/lib/http';
import { normalizeBaseUrl } from '@/lib/ssrf';
import type { AiCredentials } from '@/lib/llm';

export interface PublicSettings {
  version: number;
  custom_api_enabled: boolean;
  api_base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  vision_model: string;
  auto_delete_image: boolean;
  keep_name_aliases: boolean;
  last_backup_at: string | null;
}

function readLastBackupAt(): string | null {
  try {
    const dir = getBackupsDir();
    if (!fs.existsSync(dir)) return null;
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^fridge-\d{4}-\d{2}-\d{2}\.db$/.test(f))
      .sort()
      .reverse();
    if (files.length === 0) return null;
    return fs.statSync(path.join(dir, files[0])).mtime.toISOString();
  } catch {
    return null;
  }
}

function safeOrigin(raw: string): string {
  try {
    return raw ? new URL(raw).origin : '';
  } catch {
    return '';
  }
}

/**
 * Pure helper exported for unit testing: enforces that changing api_base_url origin
 * cannot silently retain a previously saved API key.
 */
export function assertKeyOriginBinding(params: {
  previousBaseUrl: string;
  nextBaseUrl: string;
  hasSavedKey: boolean;
  newApiKey?: string;
  clearApiKey?: boolean;
}) {
  const prevOrigin = safeOrigin(params.previousBaseUrl);
  const nextOrigin = safeOrigin(params.nextBaseUrl);
  const suppliedNewKey = typeof params.newApiKey === 'string' && params.newApiKey.trim().length > 0;

  if (
    params.hasSavedKey &&
    !params.clearApiKey &&
    !suppliedNewKey &&
    prevOrigin !== nextOrigin
  ) {
    throw new AppError(
      400,
      'KEY_ORIGIN_MISMATCH',
      '修改 API Base URL 的 origin 时禁止保留旧 API Key，请重新输入新 Key 或勾选清除旧 Key'
    );
  }
}

export function getSettingsRow() {
  const db = getDb();
  let row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row) {
    db.insert(settings).values({ id: 1 }).onConflictDoNothing().run();
    row = db.select().from(settings).where(eq(settings.id, 1)).get()!;
  }
  return row;
}

export function getPublicSettings(): PublicSettings {
  const row = getSettingsRow();
  return {
    version: row.version,
    custom_api_enabled: row.customApiEnabled === 1,
    api_base_url: row.apiBaseUrl,
    api_key_masked: maskApiKey(row.apiKeyLast4),
    has_api_key: Boolean(row.apiKeyEnc),
    vision_model: row.visionModel,
    auto_delete_image: row.autoDeleteImage === 1,
    keep_name_aliases: row.keepNameAliases === 1,
    last_backup_at: readLastBackupAt(),
  };
}

export function updateSettings(input: {
  version: number;
  custom_api_enabled: boolean;
  api_base_url: string;
  api_key?: string;
  clear_api_key?: boolean;
  vision_model: string;
  auto_delete_image: boolean;
  keep_name_aliases: boolean;
}): PublicSettings {
  const db = getDb();
  const current = getSettingsRow();

  if (current.version !== input.version) {
    throw new AppError(409, 'VERSION_CONFLICT', '设置已被其他窗口修改，请刷新后重试');
  }

  let normalizedBase = '';
  if (input.api_base_url) {
    normalizedBase = normalizeBaseUrl(input.api_base_url).toString().replace(/\/+$/, '');
  }

  // P0 fix: strictly bind saved API key to its original Base URL origin on PATCH
  assertKeyOriginBinding({
    previousBaseUrl: current.apiBaseUrl,
    nextBaseUrl: normalizedBase,
    hasSavedKey: Boolean(current.apiKeyEnc),
    newApiKey: input.api_key,
    clearApiKey: input.clear_api_key,
  });

  let nextKeyEnc = current.apiKeyEnc;
  let nextLast4 = current.apiKeyLast4;

  if (input.clear_api_key) {
    nextKeyEnc = '';
    nextLast4 = '';
  } else if (typeof input.api_key === 'string' && input.api_key.trim().length > 0) {
    const cleanKey = input.api_key.trim();
    if (cleanKey.includes('••••')) {
      throw new AppError(400, 'INVALID_API_KEY', '请勿提交掩码文本作为新 API Key');
    }
    nextKeyEnc = encryptSecret(cleanKey);
    nextLast4 = extractLast4(cleanKey);
  }

  const res = db
    .update(settings)
    .set({
      customApiEnabled: input.custom_api_enabled ? 1 : 0,
      apiBaseUrl: normalizedBase,
      apiKeyEnc: nextKeyEnc,
      apiKeyLast4: nextLast4,
      visionModel: input.vision_model.trim(),
      autoDeleteImage: input.auto_delete_image ? 1 : 0,
      keepNameAliases: input.keep_name_aliases ? 1 : 0,
      version: current.version + 1,
      updatedAt: nowUtcSql(),
    })
    .where(and(eq(settings.id, 1), eq(settings.version, input.version)))
    .run();

  if (res.changes === 0) {
    throw new AppError(409, 'VERSION_CONFLICT', '设置保存冲突，请刷新后重试');
  }

  return getPublicSettings();
}

export function resolveActiveAiCredentials(): AiCredentials {
  const row = getSettingsRow();
  if (row.customApiEnabled === 1) {
    if (!row.apiBaseUrl || !row.apiKeyEnc || !row.visionModel) {
      throw new AppError(400, 'AI_CONFIG_INCOMPLETE', '已启用自定义 API，请补全 Base URL、API Key 与模型名称');
    }
    return {
      baseUrl: row.apiBaseUrl,
      apiKey: decryptSecret(row.apiKeyEnc),
      model: row.visionModel,
    };
  }

  const env = getEnvAiFallback();
  if (!env.baseUrl || !env.apiKey || !env.model) {
    throw new AppError(400, 'AI_CONFIG_INCOMPLETE', '未配置环境变量 AI 参数，请在设置页启用自定义 API');
  }
  return env;
}

export function resolveTestConnectionCredentials(input: {
  api_base_url: string;
  vision_model: string;
  api_key?: string;
  use_saved_key: boolean;
}): AiCredentials {
  const targetUrl = normalizeBaseUrl(input.api_base_url);
  const cleanKey = input.api_key?.trim() || '';

  if (cleanKey && !cleanKey.includes('••••')) {
    return {
      baseUrl: targetUrl.toString().replace(/\/+$/, ''),
      apiKey: cleanKey,
      model: input.vision_model.trim(),
    };
  }

  if (!input.use_saved_key) {
    throw new AppError(400, 'API_KEY_REQUIRED', '请输入 API Key，或在同源地址下勾选使用已保存 Key');
  }

  const row = getSettingsRow();
  if (!row.apiKeyEnc || !row.apiBaseUrl) {
    throw new AppError(400, 'NO_SAVED_KEY', '当前没有已保存的 API Key');
  }

  const savedOrigin = safeOrigin(row.apiBaseUrl);
  if (!savedOrigin || savedOrigin !== targetUrl.origin) {
    throw new AppError(
      400,
      'KEY_ORIGIN_MISMATCH',
      'API Base URL origin 已变更，为防 Key 外泄禁止复用已保存密钥，请重新输入 API Key'
    );
  }

  return {
    baseUrl: targetUrl.toString().replace(/\/+$/, ''),
    apiKey: decryptSecret(row.apiKeyEnc),
    model: input.vision_model.trim(),
  };
}
