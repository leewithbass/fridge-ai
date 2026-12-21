import crypto from 'node:crypto';
import { getSettingsSecret } from './env';

const CIPHER_PREFIX = 'v1';

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getSettingsSecret();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(payload: string): string {
  if (!payload) return '';
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error('Invalid encrypted secret format');
  }
  const key = getSettingsSecret();
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ct = Buffer.from(parts[3], 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function maskApiKey(last4: string): string {
  if (!last4) return '';
  return `sk-••••${last4}`;
}

export function extractLast4(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  return trimmed.slice(-4);
}
