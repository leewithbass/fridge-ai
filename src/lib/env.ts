import path from 'node:path';

export function getDatabasePath(): string {
  return process.env.DATABASE_PATH || '/data/fridge.db';
}

export function getDataDir(dbPath = getDatabasePath()): string {
  return path.dirname(path.resolve(dbPath));
}

export function getRetainedDir(): string {
  return path.join(getDataDir(), 'retained');
}

export function getBackupsDir(): string {
  return path.join(getDataDir(), 'backups');
}

export function getSettingsSecret(): Buffer {
  const raw = process.env.SETTINGS_SECRET;
  if (!raw || raw.trim().length === 0) {
    throw new Error('SETTINGS_SECRET is required and must be a 32-byte Base64 string');
  }
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) {
    throw new Error('SETTINGS_SECRET must decode to exactly 32 bytes (Base64)');
  }
  return key;
}

export function getAccessToken(): string {
  const token = process.env.APP_ACCESS_TOKEN;
  if (!token || token.trim().length < 16) {
    throw new Error('APP_ACCESS_TOKEN is required (min 16 chars)');
  }
  return token.trim();
}

export function getEnvAiFallback() {
  return {
    baseUrl: (process.env.AI_BASE_URL || '').trim(),
    apiKey: (process.env.AI_API_KEY || '').trim(),
    model: (process.env.AI_MODEL || '').trim(),
  };
}

export function getPrivateAllowlist(): Set<string> {
  const raw = process.env.AI_PRIVATE_ALLOWLIST || '';
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const origins = new Set<string>();
  for (const entry of items) {
    try {
      const u = new URL(entry);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        origins.add(u.origin);
      }
    } catch {
      // ignore invalid entries
    }
  }
  return origins;
}
