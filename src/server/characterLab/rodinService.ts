import crypto from 'node:crypto';
import { createFalClient } from '@fal-ai/client';
import {
  isQualityCompatibleWithTier,
  RODIN_MATERIALS,
  RODIN_PILOT_DEFAULTS,
  RODIN_QUALITY_MESH_OPTIONS,
  RODIN_TIERS,
  RODIN_V25_ENDPOINT,
  type CharacterLabJobError,
  type CharacterLabPricingInfo,
  type RodinMaterial,
  type RodinQualityMeshOption,
  type RodinTier,
  type RodinV25Input,
  type RodinV25Output,
} from '../../shared/characterLabTypes.ts';
import { assertSafeFalArtifactUrl, redactSecrets } from './security.ts';
import { sanitizeDirectWebhookUrl } from './webhookVerifier.ts';

/**
 * Verified fal.ai/hyper3d/rodin/v2.5 pricing:
 * - Standard generation: $0.40 per generation
 * - HighPack addon (+$0.10): intentionally disabled in Character Lab V2
 */
export const RODIN_V25_PRICING: CharacterLabPricingInfo = {
  endpoint: RODIN_V25_ENDPOINT,
  verified: true,
  baseCostUsd: 0.4,
  highPackAddonUsd: 0.1,
  currency: 'USD',
  sourceNote:
    'Verified from fal.ai/models/fal-ai/hyper3d/rodin/v2.5 documentation: $0.40 base per generation. HighPack (+$0.10) is disabled for pilot stability.',
  pricingUrl: 'https://fal.ai/models/fal-ai/hyper3d/rodin/v2.5',
  creditsUrl: 'https://fal.ai/dashboard/billing',
};

export const SDK_RETRY_POLICY_NOTE =
  '@fal-ai/client queue.submit() internally configures maxRetries=3 for HTTP 429/502/503/504 and network resets. Character Lab V2 wraps every billable queue.submit() with a strict single-attempt transport guard (max 1 POST per approval; any retry attempt throws AbortError and transitions the job to SUBMISSION_UNKNOWN).';

export const ALLOWED_RODIN_REQUEST_KEYS = new Set<string>([
  'image_urls',
  'prompt',
  'tier',
  'geometry_file_format',
  'material',
  'quality_mesh_option',
  'TAPose',
  'texture_delight',
  'enable_creative_mode',
  'hd_texture',
  'preview_render',
  'enable_safety_checker',
  'use_original_alpha',
  'seed',
]);

export const FORBIDDEN_RODIN_KEYS = new Set<string>([
  'addons',
  'high_pack',
  'highPack',
  'rig',
  'rigging',
  'auto_rig',
  'skeleton',
  'animation',
  'animations',
  't_pose',
]);

export interface FalQueueSubmitResponse {
  request_id: string;
  status_url?: string;
  response_url?: string;
  cancel_url?: string;
}

export interface FalQueueStatusResponse {
  status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED';
  queue_position?: number;
  logs?: Array<{ message: string; timestamp?: string }>;
  error?: string | null;
  error_type?: string | null;
}

export interface FalQueueResultResponse<T = RodinV25Output> {
  requestId: string;
  data: T;
}

export interface RodinFalAdapter {
  uploadImage(
    buffer: Buffer,
    fileName: string,
    mimeType: string,
  ): Promise<string>;
  submitQueue(
    input: RodinV25Input,
    options?: { webhookUrl?: string },
  ): Promise<FalQueueSubmitResponse>;
  getQueueStatus(requestId: string): Promise<FalQueueStatusResponse>;
  getQueueResult(requestId: string): Promise<FalQueueResultResponse<RodinV25Output>>;
}

/**
 * Wraps a fetch implementation so that any `@fal-ai/client` `queue.submit()`
 * invocation can execute AT MOST ONE network attempt per call.
 * Because `@fal-ai/client/src/queue.js` hardcodes `QUEUE_RETRY_CONFIG.maxRetries = 3`
 * for 429/502/503/504 and transport resets, throwing an `AbortError` on attempt >= 2
 * forces `@fal-ai/client/src/retry.js` (`inspectErrorChain -> cancelled: true`)
 * to terminate immediately without issuing a second paid POST.
 */
export function createSingleAttemptFalFetch(
  baseFetch: typeof fetch = fetch,
): {
  fetch: typeof fetch;
  getAttemptCount: () => number;
} {
  let attempts = 0;

  const guardedFetch: typeof fetch = async (input, init) => {
    attempts += 1;
    if (attempts > 1) {
      const abortErr = new Error(
        'Blocked automatic SDK retry on billable fal queue submission (single-attempt billing guard).',
      );
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const response = await baseFetch(input, init);
    // If fal returns a retryable HTTP status (429/502/503/504), prevent SDK retry
    // by converting to a non-retryable AbortError with status metadata attached.
    if (
      response.status === 429 ||
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504
    ) {
      let bodyText = '';
      try {
        bodyText = await response.text();
      } catch {
        // ignore
      }
      const err = new Error(
        `fal queue submission returned HTTP ${response.status} (single-attempt guard halted SDK retry): ${bodyText.slice(0, 240)}`,
      ) as Error & { status?: number; httpStatus?: number; body?: string };
      err.name = 'AbortError';
      err.status = response.status;
      err.httpStatus = response.status;
      err.body = bodyText;
      throw err;
    }

    return response;
  };

  return {
    fetch: guardedFetch,
    getAttemptCount: () => attempts,
  };
}

export function normalizeAndValidateRodinInput(
  raw: Record<string, unknown>,
  serverResolvedImageUrls: string[],
  extraAllowedHosts: string[] = [],
): { input: RodinV25Input; estimatedCostUsd: number; inputFingerprint: string } {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_RODIN_KEYS.has(key)) {
      throw new Error(
        `Parameter "${key}" is disabled or unsupported on ${RODIN_V25_ENDPOINT}. HighPack is disabled and Rodin v2.5 generates static meshes only (use the Meshy Rigging tab after approving the mesh).`,
      );
    }
    if (!ALLOWED_RODIN_REQUEST_KEYS.has(key)) {
      throw new Error(
        `Unsupported parameter "${key}" is not part of the verified ${RODIN_V25_ENDPOINT} schema.`,
      );
    }
  }

  if (
    !Array.isArray(serverResolvedImageUrls) ||
    serverResolvedImageUrls.length < 1 ||
    serverResolvedImageUrls.length > 5
  ) {
    throw new Error(
      'Between 1 and 5 server-validated uploaded reference images are required.',
    );
  }

  const validatedUrls = serverResolvedImageUrls.map((u) =>
    assertSafeFalArtifactUrl(u, extraAllowedHosts).toString(),
  );

  const tierRaw = (raw.tier ?? RODIN_PILOT_DEFAULTS.tier) as RodinTier;
  if (!RODIN_TIERS.includes(tierRaw)) {
    throw new Error(
      `Invalid Rodin tier "${String(raw.tier)}". Allowed: ${RODIN_TIERS.join(', ')}.`,
    );
  }

  const materialRaw = (raw.material ?? RODIN_PILOT_DEFAULTS.material) as RodinMaterial;
  if (!RODIN_MATERIALS.includes(materialRaw)) {
    throw new Error(
      `Invalid material "${String(raw.material)}". Allowed: ${RODIN_MATERIALS.join(', ')}.`,
    );
  }

  const qualityRaw = (raw.quality_mesh_option ??
    RODIN_PILOT_DEFAULTS.quality_mesh_option) as RodinQualityMeshOption;
  if (!RODIN_QUALITY_MESH_OPTIONS.includes(qualityRaw)) {
    throw new Error(
      `Invalid quality_mesh_option "${String(raw.quality_mesh_option)}".`,
    );
  }

  const compat = isQualityCompatibleWithTier(tierRaw, qualityRaw);
  if (!compat.compatible) {
    throw new Error(compat.reason ?? 'Incompatible tier and quality_mesh_option.');
  }

  const geometryFormat = raw.geometry_file_format ?? 'glb';
  if (geometryFormat !== 'glb') {
    throw new Error(
      'Only geometry_file_format="glb" is permitted for Character Lab V2 runtime assets.',
    );
  }

  const promptRaw =
    typeof raw.prompt === 'string' && raw.prompt.trim().length > 0
      ? raw.prompt.trim().slice(0, 600)
      : undefined;

  let seedVal: number | undefined;
  if (raw.seed !== undefined && raw.seed !== null && raw.seed !== '') {
    const num = Number(raw.seed);
    if (!Number.isInteger(num) || num < 0 || num > 65535) {
      throw new Error('seed must be an integer between 0 and 65535.');
    }
    seedVal = num;
  }

  const input: RodinV25Input = {
    image_urls: validatedUrls,
    ...(promptRaw ? { prompt: promptRaw } : {}),
    tier: tierRaw,
    geometry_file_format: 'glb',
    material: materialRaw,
    quality_mesh_option: qualityRaw,
    TAPose: raw.TAPose === undefined ? RODIN_PILOT_DEFAULTS.TAPose : Boolean(raw.TAPose),
    texture_delight:
      raw.texture_delight === undefined
        ? RODIN_PILOT_DEFAULTS.texture_delight
        : Boolean(raw.texture_delight),
    enable_creative_mode: Boolean(raw.enable_creative_mode ?? false),
    hd_texture: Boolean(raw.hd_texture ?? false),
    preview_render:
      raw.preview_render === undefined
        ? RODIN_PILOT_DEFAULTS.preview_render
        : Boolean(raw.preview_render),
    enable_safety_checker:
      raw.enable_safety_checker === undefined
        ? true
        : Boolean(raw.enable_safety_checker),
    ...(raw.use_original_alpha !== undefined
      ? { use_original_alpha: Boolean(raw.use_original_alpha) }
      : {}),
    ...(seedVal !== undefined ? { seed: seedVal } : {}),
  };

  const inputFingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify({ endpoint: RODIN_V25_ENDPOINT, input }))
    .digest('hex');

  return {
    input,
    estimatedCostUsd: RODIN_V25_PRICING.baseCostUsd,
    inputFingerprint,
  };
}

export function classifyFalError(
  err: unknown,
  stage: 'upload' | 'submit' | 'poll' | 'result',
): CharacterLabJobError {
  const rawMessage =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  const safeMsg = redactSecrets(rawMessage);
  const status =
    (err as { status?: number; httpStatus?: number })?.status ??
    (err as { httpStatus?: number })?.httpStatus;

  if (status === 401) {
    return {
      code: 'FAL_AUTH_FAILED',
      message: `fal authentication failed (401): ${safeMsg}`,
      remedy: 'Verify server-side FAL_KEY in environment variables and restart.',
      httpStatus: 401,
      retryable: false,
    };
  }
  if (status === 402 || status === 403 || /exhausted|balance|locked|billing/i.test(safeMsg)) {
    return {
      code: 'FAL_BILLING_OR_LOCKED',
      message: `fal account billing or access error: ${safeMsg}`,
      remedy: 'Check account credits at https://fal.ai/dashboard/billing.',
      httpStatus: status ?? 403,
      retryable: false,
    };
  }
  if (status === 429 || /rate limit|too many requests/i.test(safeMsg)) {
    return {
      code: 'FAL_RATE_LIMITED',
      message: `fal rate limit encountered: ${safeMsg}`,
      remedy: 'Wait before retrying. Do not auto-resubmit without checking fal dashboard.',
      httpStatus: 429,
      retryable: stage !== 'submit',
    };
  }
  if (
    stage === 'submit' &&
    (/timeout|ECONNRESET|ETIMEDOUT|network|fetch failed|AbortError|502|503|504/i.test(
      safeMsg,
    ) ||
      status === 502 ||
      status === 503 ||
      status === 504)
  ) {
    return {
      code: 'SUBMISSION_AMBIGUOUS',
      message: `fal queue submission outcome is unknown (single-attempt guard halted auto-retry): ${safeMsg}`,
      remedy:
        'Check fal.ai dashboard before retrying. If a request_id was created, reconcile it in Job Recovery.',
      httpStatus: status ?? 504,
      retryable: false,
    };
  }
  if (/timeout|timed out/i.test(safeMsg)) {
    return {
      code: 'FAL_QUEUE_TIMEOUT',
      message: `fal request timed out during ${stage}: ${safeMsg}`,
      remedy: 'Refresh job status later using the persisted request_id.',
      httpStatus: 504,
      retryable: stage !== 'submit',
    };
  }
  return {
    code: 'FAL_GENERATION_FAILED',
    message: `fal ${stage} failed: ${safeMsg}`,
    remedy: 'Inspect error details and adjust inputs before requesting a new approval.',
    httpStatus: status ?? 502,
    retryable: false,
  };
}

/**
 * Live `@fal-ai/client` adapter for Rodin v2.5.
 * Uses a single-attempt transport guard on `queue.submit()` to eliminate
 * hidden SDK retries on billable POST submissions.
 */
export class LiveRodinFalAdapter implements RodinFalAdapter {
  private readonly getFalKey: () => string | undefined;
  private readonly baseFetch: typeof fetch;

  constructor(
    getFalKey: () => string | undefined = () => process.env.FAL_KEY,
    baseFetch: typeof fetch = fetch,
  ) {
    this.getFalKey = getFalKey;
    this.baseFetch = baseFetch;
  }

  private getCredentials(): string {
    const key = this.getFalKey()?.trim();
    if (!key) {
      throw Object.assign(
        new Error('FAL_KEY is not configured on the server.'),
        { code: 'MISSING_FAL_KEY', status: 503 },
      );
    }
    return key;
  }

  private createReadClient() {
    return createFalClient({
      credentials: this.getCredentials(),
      fetch: this.baseFetch,
    });
  }

  public async uploadImage(
    buffer: Buffer,
    fileName: string,
    mimeType: string,
  ): Promise<string> {
    const client = this.createReadClient();
    const uint8 = new Uint8Array(new ArrayBuffer(buffer.length));
    uint8.set(buffer);
    const file = new File([uint8], fileName, { type: mimeType });
    const url = await client.storage.upload(file);
    return assertSafeFalArtifactUrl(url).toString();
  }

  public async submitQueue(
    input: RodinV25Input,
    options?: { webhookUrl?: string },
  ): Promise<FalQueueSubmitResponse> {
    const singleAttempt = createSingleAttemptFalFetch(this.baseFetch);
    const submitClient = createFalClient({
      credentials: this.getCredentials(),
      fetch: singleAttempt.fetch,
    });

    const safeWebhookUrl = sanitizeDirectWebhookUrl(options?.webhookUrl);
    const res = await submitClient.queue.submit(RODIN_V25_ENDPOINT, {
      input,
      ...(safeWebhookUrl ? { webhookUrl: safeWebhookUrl } : {}),
    });

    return {
      request_id: res.request_id,
      status_url: res.status_url,
      response_url: res.response_url,
      cancel_url: res.cancel_url,
    };
  }

  public async getQueueStatus(requestId: string): Promise<FalQueueStatusResponse> {
    const client = this.createReadClient();
    const status = (await client.queue.status(RODIN_V25_ENDPOINT, {
      requestId,
      logs: true,
    })) as unknown as FalQueueStatusResponse;

    return {
      status: status.status,
      queue_position: status.queue_position,
      logs: Array.isArray(status.logs) ? status.logs : [],
      error: status.error ?? null,
      error_type: status.error_type ?? null,
    };
  }

  public async getQueueResult(
    requestId: string,
  ): Promise<FalQueueResultResponse<RodinV25Output>> {
    const client = this.createReadClient();
    const result = await client.queue.result(RODIN_V25_ENDPOINT, {
      requestId,
    });
    return {
      requestId: result.requestId ?? requestId,
      data: result.data as RodinV25Output,
    };
  }
}
