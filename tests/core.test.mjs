import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

function readSrc(rel) {
  const full = path.join(root, rel);
  return fs.readFileSync(full, 'utf8');
}

function loadRealSourceModule(rel, injectedGlobals = {}) {
  let code = readSrc(rel);
  code = code.replace(/^\s*import\s[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  code = code.replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+[\s\S]*?;\s*/g, '');
  code = code.replace(/^export\s+/gm, '');

  code = code
    .replace(/:\s*(string|number|boolean|void|unknown|never|Buffer|URL|Set<[^>]+>|number\[\]\s*\|\s*null|Location\s*\|\s*null|string\s*\|\s*null)\b/g, '')
    .replace(/\)\s*:\s*(\{[\s\S]*?\}|string|number|boolean|void|number\[\]\s*\|\s*null|URL)\s*(?=\{)/g, ') ')
    .replace(/as\s+\{[\s\S]*?\}/g, '')
    .replace(/as\s+(string|number|boolean|unknown)/g, '')
    .replace(/(\w+)\?\s*:/g, '$1:');

  const ctx = vm.createContext({
    net,
    crypto,
    URL,
    Buffer,
    Uint8Array,
    Math,
    Array,
    Object,
    JSON,
    Number,
    String,
    Boolean,
    Error,
    globalThis,
    ...injectedGlobals,
  });
  return { code, ctx };
}

test('REAL src/lib/uuid.ts falls back cleanly when crypto.randomUUID is missing (LAN HTTP)', () => {
  const { code, ctx } = loadRealSourceModule('src/lib/uuid.ts', {
    globalThis: { crypto: { getRandomValues: (arr) => crypto.randomFillSync(arr) } },
  });
  const fn = vm.runInContext(`${code}\nsafeRandomUUID;`, ctx);
  const id = fn();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(fn(), fn());
});

test('REAL src/lib/ssrf.ts blocks IPv4/IPv6/IPv4-mapped(hex & dotted)/cloud metadata & literal IPs', () => {
  const src = readSrc('src/lib/ssrf.ts');
  const startIdx = src.indexOf('function ipv4ToInt');
  const endIdx = src.indexOf('export function normalizeBaseUrl');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  let slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/const\s+(groups|nums)\s*:\s*[^=]+=/g, 'const $1 =')
    .replace(/:\s*(string\[\]|number\[\]\s*\|\s*null|number\[\]|string|number|boolean)/g, '')
    .replace(/\)\s*:\s*(boolean|number|number\[\]\s*\|\s*null)\s*(?=\{)/g, ') ');

  const ctx = vm.createContext({ net, Array, Number, parseInt });
  const { isBlockedIp, isCloudMetadataIp } = vm.runInContext(
    `${slice}\n({ isBlockedIp, isCloudMetadataIp });`,
    ctx
  );

  for (const ip of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.5', '192.168.1.10', '224.0.0.1']) {
    assert.equal(isBlockedIp(ip), true, `Expected IPv4 ${ip} to be blocked`);
  }
  for (const ip of ['::', '::1', 'fe80::1', 'fc00::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:7f00:0001']) {
    assert.equal(isBlockedIp(ip), true, `Expected IPv6 ${ip} to be blocked`);
  }
  assert.equal(isCloudMetadataIp('169.254.169.254'), true);
  assert.equal(isCloudMetadataIp('::ffff:a9fe:a9fe'), true);
  assert.equal(isCloudMetadataIp('fd00:ec2::254'), true);
  assert.equal(isBlockedIp('8.8.8.8'), false);
  assert.equal(isBlockedIp('1.1.1.1'), false);
});

test('REAL src/lib/ssrf.ts ssrfSafeFetchJson keeps timeout active through body streaming and destroys dispatcher', async () => {
  const src = readSrc('src/lib/ssrf.ts');
  const startIdx = src.indexOf('export async function readBodyWithLimit');
  assert.ok(startIdx > 0);

  let slice = src
    .slice(startIdx)
    .replace(/^export\s+/gm, '')
    .replace(/as\s+unknown\s+as\s+Dispatcher/g, '')
    .replace(/as\s+unknown\s+as\s+ReadableStream<Uint8Array>\s*\|\s*null/g, '')
    .replace(/as\s+unknown\s+as\s+\{\s*get\(name:\s*string\):\s*string\s*\|\s*null\s*\}/g, '')
    .replace(/as\s+unknown\s+as\s+Headers/g, '')
    .replace(/as\s+Record<string,\s*unknown>/g, '')
    .replace(/:\s*ReadableStream<Uint8Array>\s*\|\s*null/g, '')
    .replace(/headers:\s*\{[^}]*\}/g, 'headers')
    .replace(/:\s*RequestInit\s*&\s*\{[^}]*\}/g, '')
    .replace(/:\s*Promise<\{[\s\S]*?\}>/g, '')
    .replace(/:\s*Promise<[^>]+>/g, '')
    .replace(/onOversize\?\s*:\s*\(\)\s*=>\s*void/g, 'onOversize')
    .replace(/:\s*(string|number|boolean|unknown|Buffer|Uint8Array\[\]|Headers)/g, '');

  let destroyCalls = 0;
  let closeCalls = 0;
  let abortedDuringRead = false;

  class AppError extends Error {
    constructor(status, code, msg) {
      super(msg);
      this.status = status;
      this.code = code;
    }
  }

  const mockDispatcher = {
    destroy: async () => { destroyCalls += 1; },
    close: async () => { closeCalls += 1; },
  };

  const mockUndiciFetch = async (_url, opts) => {
    const signal = opts.signal;
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                abortedDuringRead = true;
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
              });
            }),
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    };
  };

  const ctx = vm.createContext({
    DEFAULT_MAX_RESPONSE_BYTES: 1024,
    normalizeBaseUrl: () => {},
    createSsrfSafeDispatcher: () => mockDispatcher,
    undiciFetch: mockUndiciFetch,
    AppError,
    AbortController,
    Buffer,
    Math,
    Number,
    JSON,
    Error,
    setTimeout,
    clearTimeout,
  });

  const ssrfSafeFetchJson = vm.runInContext(`${slice}\nssrfSafeFetchJson;`, ctx);
  await assert.rejects(
    () => ssrfSafeFetchJson('https://example.com/v1/chat/completions', { timeoutMs: 1000 }, false),
    (err) => err.status === 504 && err.code === 'UPSTREAM_TIMEOUT'
  );
  assert.equal(abortedDuringRead, true, 'Expected abort signal to fire during slow body stream');
  assert.ok(destroyCalls >= 1, 'Expected dispatcher.destroy() to be called on timeout');
  assert.equal(closeCalls, 0, 'Expected dispatcher.close() NOT to be called on timeout');
});

test('REAL src/services/settings.ts assertKeyOriginBinding prevents cross-origin key reuse', () => {
  const src = readSrc('src/services/settings.ts');
  const startIdx = src.indexOf('function safeOrigin');
  const endIdx = src.indexOf('export function getSettingsRow');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  const slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/:\s*string\b/g, '')
    .replace(/params:\s*\{[\s\S]*?\}/, 'params');

  class AppError extends Error {
    constructor(status, code, msg) {
      super(msg);
      this.status = status;
      this.code = code;
    }
  }

  const ctx = vm.createContext({ URL, AppError });
  const assertKeyOriginBinding = vm.runInContext(`${slice}\nassertKeyOriginBinding;`, ctx);

  assert.throws(
    () =>
      assertKeyOriginBinding({
        previousBaseUrl: 'https://api.example.com/v1',
        nextBaseUrl: 'https://evil.example.net/v1',
        hasSavedKey: true,
      }),
    (err) => err.status === 400 && err.code === 'KEY_ORIGIN_MISMATCH'
  );
  assert.doesNotThrow(() =>
    assertKeyOriginBinding({
      previousBaseUrl: 'https://api.example.com/v1',
      nextBaseUrl: 'https://api.example.com/v2',
      hasSavedKey: true,
    })
  );
  assert.doesNotThrow(() =>
    assertKeyOriginBinding({
      previousBaseUrl: 'https://api.example.com/v1',
      nextBaseUrl: 'https://other.example.com/v1',
      hasSavedKey: true,
      newApiKey: 'sk-new-key',
    })
  );
  assert.doesNotThrow(() =>
    assertKeyOriginBinding({
      previousBaseUrl: 'https://api.example.com/v1',
      nextBaseUrl: 'https://other.example.com/v1',
      hasSavedKey: true,
      clearApiKey: true,
    })
  );
});

test('REAL src/app/api/recognize/route.ts enforces deterministic request_hash and 409 conflict on replay mismatch', () => {
  const src = readSrc('src/app/api/recognize/route.ts');
  const startIdx = src.indexOf('export function computeRecognizeRequestHash');
  const endIdx = src.indexOf('export async function POST');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  const slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/:\s*string\[\]/g, '')
    .replace(/:\s*string/g, '');

  class AppError extends Error {
    constructor(status, code, msg) {
      super(msg);
      this.status = status;
      this.code = code;
    }
  }

  const sha256Hex = (input) => crypto.createHash('sha256').update(input).digest('hex');
  const ctx = vm.createContext({ sha256Hex, AppError });
  const { computeRecognizeRequestHash, assertIdempotencyHashMatch } = vm.runInContext(
    `${slice}\n({ computeRecognizeRequestHash, assertIdempotencyHashMatch });`,
    ctx
  );

  const h1 = computeRecognizeRequestHash('receipt', ['bbb', 'aaa'], 'gpt-4o-mini');
  const h2 = computeRecognizeRequestHash('receipt', ['aaa', 'bbb'], 'gpt-4o-mini');
  const h3 = computeRecognizeRequestHash('order_screenshot', ['aaa', 'bbb'], 'gpt-4o-mini');
  assert.equal(h1, h2, 'Image ordering must produce identical deterministic request_hash');
  assert.notEqual(h1, h3, 'Different source_type must produce different request_hash');

  assert.doesNotThrow(() =>
    assertIdempotencyHashMatch('POST /api/recognize', h1, 'POST /api/recognize', h2)
  );
  assert.throws(
    () => assertIdempotencyHashMatch('POST /api/recognize', h1, 'POST /api/recognize', h3),
    (err) => err.status === 409 && err.code === 'IDEMPOTENCY_CONFLICT'
  );
});

test('REAL src/services/inventory.ts cursor encoding/decoding supports both created_at and (name, id)', () => {
  const src = readSrc('src/services/inventory.ts');
  const startIdx = src.indexOf('export function encodeCursor');
  const endIdx = src.indexOf('function formatItem');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  const slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/cursor\?\s*:\s*string\s*\|\s*null/g, 'cursor')
    .replace(/:\s*string(\s*\|\s*null)?/g, '')
    .replace(/\)\s*:\s*\{[\s\S]*?\}\s*\|\s*null/, ')')
    .replace(/as\s*\{[\s\S]*?\}/g, '');

  const ctx = vm.createContext({ Buffer, JSON });
  const { encodeCursor, encodeNameCursor, decodeCursor } = vm.runInContext(
    `${slice}\n({ encodeCursor, encodeNameCursor, decodeCursor });`,
    ctx
  );

  const cur = encodeCursor('2026-12-21 05:00:00', 'i_abc12345');
  assert.deepEqual({ ...decodeCursor(cur) }, { t: '2026-12-21 05:00:00', id: 'i_abc12345' });

  const nameCur = encodeNameCursor('菠菜', 'i_xyz999');
  assert.deepEqual({ ...decodeCursor(nameCur) }, { n: '菠菜', id: 'i_xyz999' });

  assert.equal(decodeCursor('invalid!!!'), null);
  assert.equal(decodeCursor(null), null);
});

test('REAL src/lib/normalize.ts cleans marketing prefixes and builds stable alias keys', () => {
  const src = readSrc('src/lib/normalize.ts');
  const startIdx = src.indexOf('const MARKETING_WORDS');
  const endIdx = src.indexOf('export interface AliasSuggestion');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  const slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/:\s*string\b/g, '');

  const ctx = vm.createContext({});
  const { cleanRawName, makeAliasKey } = vm.runInContext(
    `${slice}\n({ cleanRawName, makeAliasKey });`,
    ctx
  );

  assert.equal(cleanRawName('【冰鲜】盒马日日鲜 有机菠菜 约300g/袋'), '有机菠菜');
  assert.equal(makeAliasKey('  盒马 有机菠菜 '), '盒马有机菠菜');
});

test('REAL src/lib/validators.ts quantity_milli helpers stay exact', () => {
  const src = readSrc('src/lib/validators.ts');
  const startIdx = src.indexOf('export function toQuantityMilli');
  const endIdx = src.indexOf('export const LlmItemSchema');
  assert.ok(startIdx > 0 && endIdx > startIdx);

  const slice = src
    .slice(startIdx, endIdx)
    .replace(/^export\s+/gm, '')
    .replace(/:\s*number\b/g, '');

  const ctx = vm.createContext({ Math, Number });
  const { toQuantityMilli, fromQuantityMilli } = vm.runInContext(
    `${slice}\n({ toQuantityMilli, fromQuantityMilli });`,
    ctx
  );

  assert.equal(toQuantityMilli(0.1) + toQuantityMilli(0.2), 300);
  assert.equal(fromQuantityMilli(300), 0.3);
  assert.equal(fromQuantityMilli(toQuantityMilli(1.255)), 1.255);
});

test('REAL scripts/restore.mjs refuses to run without --confirm-stopped', () => {
  const restoreScript = path.join(root, 'scripts', 'restore.mjs');
  let failed = false;
  let stderr = '';
  try {
    execFileSync(process.execPath, [restoreScript, '/tmp/nonexistent-snapshot.db'], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
  } catch (err) {
    failed = true;
    stderr = String(err.stderr || err.stdout || '');
  }
  assert.equal(failed, true, 'restore.mjs must exit non-zero without --confirm-stopped');
  assert.match(stderr, /--confirm-stopped/);
});
