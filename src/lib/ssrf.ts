import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { getPrivateAllowlist } from './env';
import { AppError } from './http';

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

function inCidr4(ip: string, base: string, maskBits: number): boolean {
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

/**
 * Expands any valid IPv6 literal into 8 lowercase 4-hex-digit groups.
 * Handles :: compression and trailing IPv4 dotted-quad (e.g. ::ffff:127.0.0.1).
 */
export function expandIpv6Groups(raw: string): number[] | null {
  let addr = raw.toLowerCase().trim();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  // Convert trailing dotted-quad IPv4 to two 16-bit hex groups
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.includes('.')) {
    const v4Part = addr.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const oct = v4Part.split('.').map(Number);
    const hi = ((oct[0] << 8) | oct[1]).toString(16);
    const lo = ((oct[2] << 8) | oct[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  const nums: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(parseInt(g, 16));
  }
  return nums;
}

export function isCloudMetadataIp(rawAddress: string): boolean {
  const addr = rawAddress.toLowerCase().trim().replace(/^\[|\]$/g, '');
  if (net.isIPv4(addr)) {
    return addr === '169.254.169.254' || inCidr4(addr, '169.254.0.0', 16);
  }
  const groups = expandIpv6Groups(addr);
  if (!groups) return false;
  // IPv4-mapped IPv6 ::ffff:169.254.x.x (hex or dotted)
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4Mapped) {
    const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
    return v4 === '169.254.169.254' || inCidr4(v4, '169.254.0.0', 16);
  }
  // AWS EC2 IPv6 metadata fd00:ec2::254
  return (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 0x0254
  );
}

export function isBlockedIp(rawAddress: string): boolean {
  const addr = rawAddress.toLowerCase().trim().replace(/^\[|\]$/g, '');

  if (net.isIPv4(addr)) {
    return (
      inCidr4(addr, '0.0.0.0', 8) || // unspecified / current network
      inCidr4(addr, '10.0.0.0', 8) || // RFC1918
      inCidr4(addr, '100.64.0.0', 10) || // CGNAT
      inCidr4(addr, '127.0.0.0', 8) || // loopback
      inCidr4(addr, '169.254.0.0', 16) || // link-local / metadata
      inCidr4(addr, '172.16.0.0', 12) || // RFC1918
      inCidr4(addr, '192.0.0.0', 24) || // IETF protocol
      inCidr4(addr, '192.0.2.0', 24) || // TEST-NET-1
      inCidr4(addr, '192.168.0.0', 16) || // RFC1918
      inCidr4(addr, '198.18.0.0', 15) || // benchmark
      inCidr4(addr, '198.51.100.0', 24) || // TEST-NET-2
      inCidr4(addr, '203.0.113.0', 24) || // TEST-NET-3
      inCidr4(addr, '224.0.0.0', 4) || // multicast
      inCidr4(addr, '240.0.0.0', 4) // reserved
    );
  }

  const groups = expandIpv6Groups(addr);
  if (!groups) return true;

  // :: unspecified
  if (groups.every((g) => g === 0)) return true;
  // ::1 loopback
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;

  // IPv4-mapped IPv6 ::ffff:0:0/96 (covers both ::ffff:127.0.0.1 and ::ffff:7f00:1)
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4Mapped) {
    const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
    return isBlockedIp(v4);
  }

  // Unique local addresses fc00::/7 (includes fd00:ec2::254)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;

  return false;
}

export function normalizeBaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError(400, 'INVALID_BASE_URL', 'API Base URL 格式无效');
  }

  if (url.username || url.password) {
    throw new AppError(400, 'INVALID_BASE_URL', 'API Base URL 不允许包含用户名或密码');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AppError(400, 'INVALID_BASE_URL', '仅支持 http/https 协议');
  }

  const allowlist = getPrivateAllowlist();
  const isAllowlisted = allowlist.has(url.origin);

  // Layer 1 (URL pre-validation): block literal IPs before any network call
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost)) {
    if (isCloudMetadataIp(bareHost)) {
      throw new AppError(400, 'SSRF_BLOCKED', '云元数据地址被永久禁止');
    }
    if (!isAllowlisted && isBlockedIp(bareHost)) {
      throw new AppError(400, 'SSRF_BLOCKED', '不允许访问私网、回环或保留 IP 地址');
    }
  }

  if (url.protocol !== 'https:' && !isAllowlisted) {
    throw new AppError(
      400,
      'HTTPS_REQUIRED',
      '默认仅允许 HTTPS 接口；局域网 HTTP 代理请通过 AI_PRIVATE_ALLOWLIST 显式放行'
    );
  }

  let cleanedPath = url.pathname.replace(/\/+$/, '');
  cleanedPath = cleanedPath.replace(/\/chat\/completions$/i, '');
  url.pathname = cleanedPath;
  url.search = '';
  url.hash = '';
  return url;
}

export function buildChatCompletionsUrl(baseUrl: string): {
  fullUrl: string;
  origin: string;
  isAllowlisted: boolean;
} {
  const url = normalizeBaseUrl(baseUrl);
  const allowlist = getPrivateAllowlist();
  const fullPath = `${url.pathname}/chat/completions`.replace(/\/{2,}/g, '/');
  return {
    fullUrl: `${url.origin}${fullPath}`,
    origin: url.origin,
    isAllowlisted: allowlist.has(url.origin),
  };
}

function createSsrfSafeDispatcher(isAllowlisted: boolean): Agent {
  return new Agent({
    connect: {
      // Layer 2 (connect-time validation): prevents DNS Rebinding while keeping hostname for TLS SNI
      lookup: (hostname, options, callback) => {
        dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) {
            callback(err, '', 4);
            return;
          }
          const list = Array.isArray(addresses) ? addresses : [addresses];
          if (list.length === 0) {
            callback(new Error('DNS_RESOLUTION_EMPTY'), '', 4);
            return;
          }
          for (const item of list) {
            const ip = typeof item === 'string' ? item : item.address;
            if (isCloudMetadataIp(ip)) {
              callback(new Error('SSRF_METADATA_BLOCKED'), '', 4);
              return;
            }
            if (!isAllowlisted && isBlockedIp(ip)) {
              callback(new Error('SSRF_PRIVATE_IP_BLOCKED'), '', 4);
              return;
            }
          }
          const first = list[0];
          const firstAddr = typeof first === 'string' ? first : first.address;
          const firstFam = typeof first === 'string' ? (net.isIPv6(first) ? 6 : 4) : first.family;
          if ((options as { all?: boolean })?.all) {
            (callback as unknown as (e: null, a: typeof list) => void)(null, list);
          } else {
            callback(null, firstAddr, firstFam);
          }
        });
      },
    },
  });
}

/**
 * Reads a streaming response body with a strict byte cap.
 * Throws UPSTREAM_RESPONSE_TOO_LARGE if Content-Length or actual streamed bytes exceed maxBytes.
 */
export async function readBodyWithLimit(
  body: ReadableStream<Uint8Array> | null,
  headers: { get(name: string): string | null },
  maxBytes: number,
  onOversize?: () => void
): Promise<Buffer> {
  const contentLength = Number(headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    onOversize?.();
    throw new AppError(502, 'UPSTREAM_RESPONSE_TOO_LARGE', '上游响应体过大');
  }
  if (!body) return Buffer.alloc(0);

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        onOversize?.();
        await reader.cancel().catch(() => {});
        throw new AppError(502, 'UPSTREAM_RESPONSE_TOO_LARGE', '上游响应体超过安全上限');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks);
}

/**
 * Full-lifecycle SSRF-safe JSON fetch:
 * - Timeout timer covers BOTH connection/headers AND full response body streaming.
 * - On timeout, redirect, oversize response, or error, actively aborts the request
 *   and calls dispatcher.destroy() so slow/stalled sockets cannot hang.
 */
export async function ssrfSafeFetchJson(
  fullUrl: string,
  init: RequestInit & { timeoutMs?: number; maxResponseBytes?: number },
  isAllowlisted: boolean
): Promise<{ status: number; ok: boolean; headers: Headers; json: unknown }> {
  const {
    timeoutMs = 45_000,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    ...rest
  } = init;

  // Re-verify literal URL before dispatch
  normalizeBaseUrl(fullUrl);
  const dispatcher = createSsrfSafeDispatcher(isAllowlisted);
  const controller = new AbortController();
  let timedOut = false;
  let forceDestroy = false;

  const timer = setTimeout(() => {
    timedOut = true;
    forceDestroy = true;
    controller.abort();
    void dispatcher.destroy().catch(() => {});
  }, Math.max(1000, timeoutMs));

  try {
    const res = await undiciFetch(fullUrl, {
      ...(rest as Record<string, unknown>),
      redirect: 'manual',
      signal: controller.signal,
      dispatcher: dispatcher as unknown as Dispatcher,
    });

    if (res.status >= 300 && res.status < 400) {
      forceDestroy = true;
      throw new AppError(502, 'UPSTREAM_REDIRECT_BLOCKED', '上游接口不允许自动重定向');
    }

    const rawBuffer = await readBodyWithLimit(
      res.body as unknown as ReadableStream<Uint8Array> | null,
      res.headers as unknown as { get(name: string): string | null },
      maxResponseBytes,
      () => {
        forceDestroy = true;
        controller.abort();
      }
    );

    let json: unknown = null;
    if (rawBuffer.length > 0) {
      try {
        json = JSON.parse(rawBuffer.toString('utf8'));
      } catch {
        json = null;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers as unknown as Headers,
      json,
    };
  } catch (err) {
    forceDestroy = true;
    controller.abort();
    if (timedOut) {
      throw new AppError(504, 'UPSTREAM_TIMEOUT', 'AI 接口请求超时');
    }
    if (err instanceof AppError) throw err;
    const msg = err instanceof Error ? err.message : '';
    const causeMsg =
      err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
    if (msg.includes('SSRF_') || causeMsg.includes('SSRF_')) {
      throw new AppError(400, 'SSRF_BLOCKED', '目标 API 地址被安全策略拦截');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError(504, 'UPSTREAM_TIMEOUT', 'AI 接口请求超时');
    }
    throw new AppError(502, 'UPSTREAM_ERROR', '无法连接到 AI 接口，请检查 Base URL 与网络');
  } finally {
    clearTimeout(timer);
    if (forceDestroy) {
      await dispatcher.destroy().catch(() => {});
    } else {
      await dispatcher.close().catch(() => {});
    }
  }
}
