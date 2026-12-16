import crypto from 'node:crypto';

const FAL_KEY_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9_-]{12,}\b/gi;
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

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return true;
    }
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
      'Local file paths, blob URLs, and data URIs are not permitted; images must be uploaded to fal storage first.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Malformed URL supplied.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS fal storage URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not permitted.');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Loopback and private network URLs are forbidden.');
  }

  const host = parsed.hostname.toLowerCase();
  const isAllowed =
    extraAllowedHosts.some((h) => host === h.toLowerCase()) ||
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

  public consume(key: string, now = Date.now()): {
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
