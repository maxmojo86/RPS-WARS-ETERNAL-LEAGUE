import crypto from 'node:crypto';

export const FAL_JWKS_URL = 'https://rest.fal.ai/.well-known/jwks.json';
const JWKS_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (under 24h max)
const MAX_TIMESTAMP_SKEW_SEC = 300; // ±5 minutes per fal webhook docs

export interface FalJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid?: string;
}

export interface FalWebhookHeaders {
  requestId: string;
  userId: string;
  timestamp: string;
  signatureHex: string;
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
  requestId?: string;
  signatureHash?: string;
}

export type JwksProvider = () => Promise<FalJwk[]>;

const DISABLED_WEBHOOK_SENTINELS = new Set([
  'disabled',
  'false',
  'none',
  'off',
  '0',
]);

/**
 * Resolves optional `CHARACTER_LAB_WEBHOOK_BASE_URL` into a verified HTTPS fal webhook URL.
 * Returns `undefined` when missing, empty, `"disabled"` (case-insensitive), or not a valid HTTPS URL,
 * causing Character Lab to rely on authenticated server-side fal queue polling instead.
 */
export function resolveOptionalFalWebhookUrl(
  rawBaseUrl: string | undefined | null,
): string | undefined {
  if (typeof rawBaseUrl !== 'string') return undefined;
  const trimmed = rawBaseUrl.trim();
  if (!trimmed || DISABLED_WEBHOOK_SENTINELS.has(trimmed.toLowerCase())) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    return undefined;
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const suffix = '/api/character-lab/webhooks/fal';
  const finalPath = basePath.endsWith(suffix) ? basePath : `${basePath}${suffix}`;
  return `${parsed.origin}${finalPath}`;
}

/**
 * Defensive guard for direct `webhookUrl` arguments passed to fal SDK adapters.
 * Guarantees `"disabled"` or malformed/non-HTTPS values are never forwarded to fal.
 */
export function sanitizeDirectWebhookUrl(
  rawUrl: string | undefined | null,
): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || DISABLED_WEBHOOK_SENTINELS.has(trimmed.toLowerCase())) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Verifies official fal.ai Ed25519 webhook signatures:
 * Signed message: `${requestId}\n${userId}\n${timestamp}\n${sha256Hex(rawBody)}`
 * Timestamp tolerance: ±300 seconds.
 */
export class FalWebhookVerifier {
  private readonly jwksProvider: JwksProvider;
  private cachedKeys: FalJwk[] = [];
  private cacheFetchedAt = 0;

  constructor(jwksProvider?: JwksProvider) {
    this.jwksProvider = jwksProvider ?? (() => this.fetchRemoteJwks());
  }

  private async fetchRemoteJwks(): Promise<FalJwk[]> {
    const res = await fetch(FAL_JWKS_URL, {
      method: 'GET',
      redirect: 'error',
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch fal JWKS (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { keys?: FalJwk[] };
    const keys = (body.keys ?? []).filter(
      (k) => k && k.kty === 'OKP' && k.crv === 'Ed25519' && typeof k.x === 'string',
    );
    if (keys.length === 0) {
      throw new Error('No Ed25519 keys returned in fal JWKS payload.');
    }
    return keys;
  }

  private async getKeys(forceRefresh = false): Promise<FalJwk[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedKeys.length > 0 &&
      now - this.cacheFetchedAt < JWKS_CACHE_TTL_MS
    ) {
      return this.cachedKeys;
    }
    const keys = await this.jwksProvider();
    this.cachedKeys = keys;
    this.cacheFetchedAt = now;
    return keys;
  }

  public async verify(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
    nowMs = Date.now(),
  ): Promise<WebhookVerificationResult> {
    const getHeader = (name: string): string => {
      const val = headers[name] ?? headers[name.toLowerCase()];
      if (Array.isArray(val)) return val[0]?.trim() ?? '';
      return typeof val === 'string' ? val.trim() : '';
    };

    const requestId = getHeader('x-fal-webhook-request-id');
    const userId = getHeader('x-fal-webhook-user-id');
    const timestamp = getHeader('x-fal-webhook-timestamp');
    const signatureHex = getHeader('x-fal-webhook-signature');

    if (!requestId || !userId || !timestamp || !signatureHex) {
      return {
        valid: false,
        reason:
          'Missing required fal webhook headers (x-fal-webhook-request-id, x-fal-webhook-user-id, x-fal-webhook-timestamp, x-fal-webhook-signature).',
      };
    }

    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum) || !Number.isInteger(tsNum)) {
      return {
        valid: false,
        reason: 'Invalid x-fal-webhook-timestamp header.',
      };
    }

    const nowSec = Math.floor(nowMs / 1000);
    if (Math.abs(nowSec - tsNum) > MAX_TIMESTAMP_SKEW_SEC) {
      return {
        valid: false,
        reason: `Webhook timestamp outside ±${MAX_TIMESTAMP_SKEW_SEC}s tolerance window.`,
      };
    }

    let signatureBytes: Buffer;
    try {
      if (!/^[0-9a-fA-F]{128}$/.test(signatureHex)) {
        return {
          valid: false,
          reason: 'Malformed Ed25519 signature hex length.',
        };
      }
      signatureBytes = Buffer.from(signatureHex, 'hex');
    } catch {
      return {
        valid: false,
        reason: 'Invalid hex encoding in x-fal-webhook-signature.',
      };
    }

    const bodyHashHex = crypto
      .createHash('sha256')
      .update(rawBody)
      .digest('hex');

    const signedMessage = Buffer.from(
      `${requestId}\n${userId}\n${timestamp}\n${bodyHashHex}`,
      'utf8',
    );

    const tryKeys = (keys: FalJwk[]): boolean => {
      for (const jwk of keys) {
        try {
          const publicKey = crypto.createPublicKey({
            key: {
              kty: 'OKP',
              crv: 'Ed25519',
              x: jwk.x,
            },
            format: 'jwk',
          });
          if (crypto.verify(null, signedMessage, publicKey, signatureBytes)) {
            return true;
          }
        } catch {
          // continue checking remaining keys
        }
      }
      return false;
    };

    try {
      let keys = await this.getKeys(false);
      let ok = tryKeys(keys);
      if (!ok) {
        // Refresh once in case JWKS rotated
        keys = await this.getKeys(true);
        ok = tryKeys(keys);
      }

      if (!ok) {
        return {
          valid: false,
          reason: 'Ed25519 webhook signature verification failed against fal JWKS.',
        };
      }

      const signatureHash = crypto
        .createHash('sha256')
        .update(signatureBytes)
        .digest('hex');

      return {
        valid: true,
        requestId,
        signatureHash,
      };
    } catch (err) {
      return {
        valid: false,
        reason: `Webhook verification error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
