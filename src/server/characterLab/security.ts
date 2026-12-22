import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Request } from 'express';

const FAL_KEY_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9_-]{12,}\b/gi;
const BEARER_HEADER_PATTERN = /\b(Bearer|Key)\s+[A-Za-z0-9._:-]{10,}\b/gi;

/**
 * Redacts FAL_KEY, operator passcodes, and authorization tokens from strings
 * before logging or returning error payloads to callers.
 */
export function redactSecrets(
  raw: string,
  extraSecrets: Array<string | undefined | null> = [],
): string {
  if (!raw) return '';
  let out = raw;

  const candidates = [
    process.env.FAL_KEY,
    process.env.CHARACTER_LAB_PASSCODE,
    process.env.GEMINI_API_KEY,
    ...extraSecrets,
  ];

  for (const secret of candidates) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }

  out = out.replace(FAL_KEY_PATTERN, '[REDACTED_FAL_KEY]');
  out = out.replace(BEARER_HEADER_PATTERN, '$1 [REDACTED_TOKEN]');
  return out;
}

const ALLOWED_FAL_HOST_SUFFIXES = [
  '.fal.media',
  '.fal.ai',
  '.fal.run',
  'fal.media',
  'fal.ai',
  'storage.googleapis.com',
];

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (cleaned === '::1' || cleaned === '::' || cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
    return true;
  }
  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  const mapped = cleaned.startsWith('::ffff:') ? cleaned.slice(7) : cleaned;
  const ipv4Match = mapped.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) // CGNAT 100.64.0.0/10
    ) {
      return true;
    }
  }
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }
  if (net.isIP(lower) !== 0) {
    return isPrivateOrLoopbackIp(lower);
  }
  return false;
}

/**
 * Validates that a URL is a genuine HTTPS fal storage / CDN artifact URL
 * (rejecting local paths, file://, data:, private IPs, or arbitrary external hosts).
 */
export function assertSafeFalArtifactUrl(
  urlStr: string,
  extraAllowedHosts: string[] = [],
  options: { allowHttpForAllowedHosts?: boolean } = {},
): URL {
  if (typeof urlStr !== 'string' || urlStr.trim().length === 0) {
    throw new Error('Artifact URL must be a non-empty HTTPS URL.');
  }
  const trimmed = urlStr.trim();
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('file:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:')
  ) {
    throw new Error(
      'Local file paths, blob URLs, and data URIs are not permitted; assets must come from validated fal storage.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Malformed URL supplied.');
  }

  const host = parsed.hostname.toLowerCase();
  const isExplicitTestHost = extraAllowedHosts.some(
    (h) => host === h.toLowerCase(),
  );

  if (parsed.protocol !== 'https:') {
    if (!(options.allowHttpForAllowedHosts && isExplicitTestHost && parsed.protocol === 'http:')) {
      throw new Error('Only HTTPS fal storage URLs are permitted.');
    }
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not permitted.');
  }
  if (!isExplicitTestHost && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Loopback and private network URLs are forbidden.');
  }

  const isAllowed =
    isExplicitTestHost ||
    ALLOWED_FAL_HOST_SUFFIXES.some((suffix) =>
      suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix,
    );

  if (!isAllowed) {
    throw new Error(
      `Host "${host}" is not an approved fal storage or CDN domain.`,
    );
  }

  return parsed;
}

/**
 * Verifies DNS resolution does not point to private/loopback/link-local addresses.
 * Skips DNS lookup for explicitly allowlisted local test hosts.
 */
async function assertDnsResolvesPublic(
  hostname: string,
  extraAllowedHosts: string[] = [],
): Promise<void> {
  const host = hostname.toLowerCase();
  if (extraAllowedHosts.some((h) => host === h.toLowerCase())) {
    return;
  }
  if (net.isIP(host) !== 0) {
    if (isPrivateOrLoopbackIp(host)) {
      throw new Error('Resolved IP address is private or loopback.');
    }
    return;
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    for (const rec of records) {
      if (isPrivateOrLoopbackIp(rec.address)) {
        throw new Error(
          `DNS resolution for "${host}" returned private or loopback address.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('private or loopback')) {
      throw err;
    }
    // In offline/mocked environments with custom fetchImpl, allow fetchImpl to govern
  }
}

export class TransferSecurityError extends Error {
  public readonly code: 'UNSAFE_URL_OR_REDIRECT' | 'TRANSFER_LIMIT_EXCEEDED' | 'EXPIRED_RESULT_URL';
  public readonly httpStatus: number;

  constructor(
    code: 'UNSAFE_URL_OR_REDIRECT' | 'TRANSFER_LIMIT_EXCEEDED' | 'EXPIRED_RESULT_URL',
    message: string,
    httpStatus = 400,
  ) {
    super(message);
    this.name = 'TransferSecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class ConcurrencySemaphore {
  private active = 0;
  private readonly maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  public tryAcquire(): boolean {
    if (this.active >= this.maxConcurrent) {
      return false;
    }
    this.active += 1;
    return true;
  }

  public release(): void {
    this.active = Math.max(0, this.active - 1);
  }

  public getActiveCount(): number {
    return this.active;
  }
}

const DEFAULT_TRANSFER_SEMAPHORE = new ConcurrencySemaphore(4);

export interface StreamArtifactOptions {
  maxBytes: number;
  maxRedirects?: number;
  timeoutMs?: number;
  extraAllowedHosts?: string[];
  allowHttpForAllowedHosts?: boolean;
  fetchImpl?: typeof fetch;
  semaphore?: ConcurrencySemaphore;
  skipDnsCheck?: boolean;
}

export interface StreamedArtifactResult {
  buffer: Buffer;
  contentType: string;
  finalUrl: string;
  redirectCount: number;
}

/**
 * Downloads a remote artifact with strict SSRF & memory hardening:
 * - Validates initial URL and EVERY redirect hop against the fal CDN allowlist & private IP blocklist.
 * - Uses manual redirect following (never blindly follows Location headers).
 * - Enforces bounded concurrent downloads via semaphore.
 * - Streams response chunks and aborts immediately when cumulative bytes exceed `maxBytes`
 *   BEFORE allocating full oversized buffers.
 */
export async function streamValidatedArtifact(
  initialUrl: string,
  options: StreamArtifactOptions,
): Promise<StreamedArtifactResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const extraAllowedHosts = options.extraAllowedHosts ?? [];
  const fetchFn = options.fetchImpl ?? fetch;
  const semaphore = options.semaphore ?? DEFAULT_TRANSFER_SEMAPHORE;

  if (!semaphore.tryAcquire()) {
    throw new TransferSecurityError(
      'TRANSFER_LIMIT_EXCEEDED',
      'Too many concurrent artifact transfers are currently in progress. Retry shortly.',
      429,
    );
  }

  try {
    let currentUrl = initialUrl;
    let redirectCount = 0;

    while (true) {
      let validated: URL;
      try {
        validated = assertSafeFalArtifactUrl(currentUrl, extraAllowedHosts, {
          allowHttpForAllowedHosts: options.allowHttpForAllowedHosts,
        });
      } catch (err) {
        throw new TransferSecurityError(
          'UNSAFE_URL_OR_REDIRECT',
          err instanceof Error ? err.message : 'Unsafe artifact URL rejected.',
          400,
        );
      }

      if (!options.skipDnsCheck && !options.fetchImpl) {
        try {
          await assertDnsResolvesPublic(validated.hostname, extraAllowedHosts);
        } catch (err) {
          throw new TransferSecurityError(
            'UNSAFE_URL_OR_REDIRECT',
            err instanceof Error ? err.message : 'Unsafe DNS resolution rejected.',
            400,
          );
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        response = await fetchFn(validated.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof TransferSecurityError) throw err;
        throw new TransferSecurityError(
          'EXPIRED_RESULT_URL',
          redactSecrets(
            `Artifact download failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
          502,
        );
      }

      // Check manual redirects (301, 302, 303, 307, 308)
      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        clearTimeout(timer);
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new TransferSecurityError(
            'UNSAFE_URL_OR_REDIRECT',
            `Redirect response (${response.status}) missing Location header.`,
            400,
          );
        }
        redirectCount += 1;
        if (redirectCount > maxRedirects) {
          throw new TransferSecurityError(
            'UNSAFE_URL_OR_REDIRECT',
            `Artifact download exceeded maximum redirect limit (${maxRedirects}).`,
            400,
          );
        }
        try {
          currentUrl = new URL(location, validated).toString();
        } catch {
          throw new TransferSecurityError(
            'UNSAFE_URL_OR_REDIRECT',
            'Malformed redirect Location URL.',
            400,
          );
        }
        continue;
      }

      if (!response.ok) {
        clearTimeout(timer);
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        throw new TransferSecurityError(
          'EXPIRED_RESULT_URL',
          `Remote artifact unavailable (HTTP ${response.status}). fal result URLs may expire after retention window.`,
          response.status === 404 || response.status === 410 ? 410 : 502,
        );
      }

      // Pre-check Content-Length header before streaming
      const declaredLenRaw = response.headers.get('content-length');
      if (declaredLenRaw) {
        const declaredLen = Number(declaredLenRaw);
        if (Number.isFinite(declaredLen) && declaredLen > options.maxBytes) {
          clearTimeout(timer);
          try {
            await response.body?.cancel();
          } catch {
            // ignore
          }
          throw new TransferSecurityError(
            'TRANSFER_LIMIT_EXCEEDED',
            `Artifact Content-Length (${declaredLen} bytes) exceeds maximum cap (${options.maxBytes} bytes).`,
            413,
          );
        }
      }

      const contentType =
        response.headers.get('content-type') ?? 'application/octet-stream';

      // Stream response chunks under strict cumulative byte cap
      if (!response.body) {
        clearTimeout(timer);
        return {
          buffer: Buffer.alloc(0),
          contentType,
          finalUrl: validated.toString(),
          redirectCount,
        };
      }

      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          totalBytes += value.byteLength;
          if (totalBytes > options.maxBytes) {
            controller.abort();
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            throw new TransferSecurityError(
              'TRANSFER_LIMIT_EXCEEDED',
              `Artifact stream aborted: payload exceeded maximum cap (${options.maxBytes} bytes).`,
              413,
            );
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        clearTimeout(timer);
      }

      return {
        buffer: Buffer.concat(chunks, totalBytes),
        contentType,
        finalUrl: validated.toString(),
        redirectCount,
      };
    }
  } finally {
    semaphore.release();
  }
}

/**
 * Extracts client IP safely using Express's `req.ip` (which only honors
 * X-Forwarded-For when `app.set('trust proxy', ...)` is explicitly configured).
 * Never trusts raw arbitrary `X-Forwarded-For` headers directly.
 */
export function getTrustedClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.trim();
}

export function timingSafeStringMatch(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB) && a.length === b.length;
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  public consume(
    key: string,
    now = Date.now(),
  ): {
    allowed: boolean;
    retryAfterSec: number;
    remaining: number;
  } {
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - now) / 1000),
      );
      this.hits.set(key, active);
      return {
        allowed: false,
        retryAfterSec,
        remaining: 0,
      };
    }

    active.push(now);
    this.hits.set(key, active);
    return {
      allowed: true,
      retryAfterSec: 0,
      remaining: Math.max(0, this.maxRequests - active.length),
    };
  }
}
