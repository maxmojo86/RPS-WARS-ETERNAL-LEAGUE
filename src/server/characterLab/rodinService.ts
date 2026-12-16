import { fal } from '@fal-ai/client';
import {
  isQualityCompatibleWithTier,
  RODIN_MATERIALS,
  RODIN_QUALITY_MESH_OPTIONS,
  RODIN_TIERS,
  RODIN_V25_ENDPOINT,
  type CharacterLabJobError,
  type CharacterLabPricingInfo,
  type CharacterLabQueueLog,
  type RodinMaterial,
  type RodinQualityMeshOption,
  type RodinTier,
  type RodinV25Input,
  type RodinV25Output,
} from '../../shared/characterLabTypes.ts';
import { assertSafeFalArtifactUrl, redactSecrets } from './security.ts';

/**
 * Verified pricing from https://fal.ai/models/fal-ai/hyper3d/rodin/v2.5/llms.txt:
 * "Your request will cost $0.4 per generation. If HighPack is added to the addons,
 *  it will cost an additional $0.8 per generation."
 */
export const RODIN_V25_PRICING: CharacterLabPricingInfo = {
  endpoint: RODIN_V25_ENDPOINT,
  verified: true,
  baseCostUsd: 0.4,
  highPackAddonUsd: 0.8,
  currency: 'USD',
  sourceNote:
    'Verified from official fal-ai/hyper3d/rodin/v2.5 model specification ($0.40 USD per generation; +$0.80 USD if HighPack addon is enabled). Always confirm current account billing on fal.ai.',
  pricingUrl: 'https://fal.ai/pricing',
  creditsUrl: 'https://fal.ai/dashboard/usage-billing/credits',
};

export interface FalQueueSubmitResult {
  request_id: string;
  status_url?: string;
  response_url?: string;
  cancel_url?: string;
}

export interface FalQueueStatusResult {
  status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED';
  request_id: string;
  queue_position?: number;
  logs?: Array<{ message: string; timestamp?: string }>;
}

export interface FalQueueCompletedResult {
  requestId: string;
  data: RodinV25Output;
}

/**
 * Minimal adapter over @fal-ai/client so tests can mock fal storage & queue calls
 * without touching external network or triggering paid billing.
 */
export interface FalClientAdapter {
  isConfigured: () => boolean;
  uploadStorageFile: (
    buffer: Buffer,
    mimeType: string,
    fileName: string,
  ) => Promise<string>;
  submitQueueJob: (input: RodinV25Input) => Promise<FalQueueSubmitResult>;
  getQueueStatus: (requestId: string) => Promise<FalQueueStatusResult>;
  getQueueResult: (requestId: string) => Promise<FalQueueCompletedResult>;
}

const ALLOWED_INPUT_KEYS = new Set<string>([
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

export class RodinSchemaValidationError extends Error {
  public readonly remedy: string;

  constructor(message: string, remedy: string) {
    super(message);
    this.name = 'RodinSchemaValidationError';
    this.remedy = remedy;
  }
}

/**
 * Strictly validates the Rodin v2.5 input payload against the documented fal schema.
 * Rejects undocumented/invented parameters (e.g. enable_rigging, animation, target_polycount).
 */
export function validateRodinV25Input(
  raw: unknown,
  extraAllowedHosts: string[] = [],
): RodinV25Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RodinSchemaValidationError(
      'Generation input must be a JSON object.',
      'Provide valid Rodin v2.5 generation settings.',
    );
  }

  const record = raw as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw new RodinSchemaValidationError(
        `Unsupported parameter "${key}" is not part of the ${RODIN_V25_ENDPOINT} input schema.`,
        'Remove undocumented parameters. Note: Rodin v2.5 generates unrigged 3D meshes and does not accept rigging or animation flags.',
      );
    }
  }

  // 1. image_urls: 1 to 5 valid HTTPS fal storage URLs
  if (!Array.isArray(record.image_urls)) {
    throw new RodinSchemaValidationError(
      '"image_urls" is required and must be an array of 1 to 5 fal storage URLs.',
      'Upload 1 to 5 reference views of the character first.',
    );
  }
  if (record.image_urls.length < 1 || record.image_urls.length > 5) {
    throw new RodinSchemaValidationError(
      `"image_urls" must contain between 1 and 5 reference images (received ${record.image_urls.length}).`,
      'Include at least 1 and at most 5 reference views of the same character.',
    );
  }

  const validatedUrls: string[] = [];
  for (let i = 0; i < record.image_urls.length; i += 1) {
    const u = record.image_urls[i];
    if (typeof u !== 'string') {
      throw new RodinSchemaValidationError(
        `image_urls[${i}] must be a string URL.`,
        'Upload reference images via /api/character-lab/upload first.',
      );
    }
    try {
      const parsed = assertSafeFalArtifactUrl(u, extraAllowedHosts);
      validatedUrls.push(parsed.toString());
    } catch (err) {
      throw new RodinSchemaValidationError(
        `image_urls[${i}] rejected: ${err instanceof Error ? err.message : 'Invalid fal storage URL.'}`,
        'Upload actual image files via Character Lab so fal.storage.upload returns authentic HTTPS fal URLs.',
      );
    }
  }

  // 2. prompt: optional string <= 1024 characters
  let prompt: string | undefined;
  if (record.prompt !== undefined && record.prompt !== null) {
    if (typeof record.prompt !== 'string') {
      throw new RodinSchemaValidationError(
        '"prompt" must be a string.',
        'Provide a plain text description up to 1024 characters.',
      );
    }
    if (record.prompt.length > 1024) {
      throw new RodinSchemaValidationError(
        `"prompt" length (${record.prompt.length}) exceeds the 1024-character limit.`,
        'Shorten the character prompt to 1024 characters or fewer.',
      );
    }
    const trimmedPrompt = record.prompt.trim();
    if (trimmedPrompt.length > 0) {
      prompt = trimmedPrompt;
    }
  }

  // 3. tier
  const tier = (record.tier ?? 'Gen-2.5-High') as RodinTier;
  if (!RODIN_TIERS.includes(tier)) {
    throw new RodinSchemaValidationError(
      `Invalid "tier" value "${String(record.tier)}".`,
      `Choose one of: ${RODIN_TIERS.join(', ')}.`,
    );
  }

  // 4. geometry_file_format: strictly "glb"
  const format = record.geometry_file_format ?? 'glb';
  if (format !== 'glb') {
    throw new RodinSchemaValidationError(
      `Unsupported geometry_file_format "${String(format)}"; Character Lab requires "glb".`,
      'Set geometry_file_format to "glb" for Three.js GLTFLoader compatibility.',
    );
  }

  // 5. material
  const material = (record.material ?? 'PBR') as RodinMaterial;
  if (!RODIN_MATERIALS.includes(material)) {
    throw new RodinSchemaValidationError(
      `Invalid "material" value "${String(record.material)}".`,
      `Choose one of: ${RODIN_MATERIALS.join(', ')}.`,
    );
  }

  // 6. quality_mesh_option & tier compatibility
  const quality = (record.quality_mesh_option ?? 'Auto') as RodinQualityMeshOption;
  if (!RODIN_QUALITY_MESH_OPTIONS.includes(quality)) {
    throw new RodinSchemaValidationError(
      `Invalid "quality_mesh_option" value "${String(record.quality_mesh_option)}".`,
      `Choose one of: ${RODIN_QUALITY_MESH_OPTIONS.join(', ')}.`,
    );
  }

  const compat = isQualityCompatibleWithTier(tier, quality);
  if (!compat.compatible) {
    throw new RodinSchemaValidationError(
      `Incompatible tier and quality_mesh_option (${tier} + ${quality}): ${compat.reason}`,
      compat.reason ?? 'Select "Auto" or a compatible quality_mesh_option for the chosen tier.',
    );
  }

  // 7. Booleans
  const boolField = (name: string, fallback: boolean): boolean => {
    const val = record[name];
    if (val === undefined) return fallback;
    if (typeof val !== 'boolean') {
      throw new RodinSchemaValidationError(
        `"${name}" must be a boolean (true or false).`,
        `Set "${name}" to true or false.`,
      );
    }
    return val;
  };

  const TAPose = boolField('TAPose', true);
  const texture_delight = boolField('texture_delight', false);
  const enable_creative_mode = boolField('enable_creative_mode', false);
  const hd_texture = boolField('hd_texture', false);
  const preview_render = boolField('preview_render', false);
  const enable_safety_checker = boolField('enable_safety_checker', true);

  let use_original_alpha: boolean | undefined;
  if (record.use_original_alpha !== undefined) {
    use_original_alpha = boolField('use_original_alpha', false);
  }

  // 8. seed: optional integer 0..65535
  let seed: number | undefined;
  if (record.seed !== undefined && record.seed !== null && record.seed !== '') {
    if (
      typeof record.seed !== 'number' ||
      !Number.isInteger(record.seed) ||
      record.seed < 0 ||
      record.seed > 65535
    ) {
      throw new RodinSchemaValidationError(
        `"seed" must be an integer between 0 and 65535 (received ${String(record.seed)}).`,
        'Enter an integer seed from 0 to 65535, or leave seed blank for randomized generation.',
      );
    }
    seed = record.seed;
  }

  const validated: RodinV25Input = {
    image_urls: validatedUrls,
    ...(prompt !== undefined ? { prompt } : {}),
    tier,
    geometry_file_format: 'glb',
    material,
    quality_mesh_option: quality,
    TAPose,
    texture_delight,
    enable_creative_mode,
    hd_texture,
    preview_render,
    enable_safety_checker,
    ...(use_original_alpha !== undefined ? { use_original_alpha } : {}),
    ...(seed !== undefined ? { seed } : {}),
  };

  return validated;
}

/**
 * Creates the official server-side fal SDK adapter configured exclusively from process.env.FAL_KEY.
 */
export function createOfficialFalAdapter(
  getFalKey: () => string | undefined = () => process.env.FAL_KEY,
): FalClientAdapter {
  let configuredKey: string | null = null;

  const ensureConfigured = (): boolean => {
    const key = getFalKey()?.trim();
    if (!key) {
      return false;
    }
    if (configuredKey !== key) {
      fal.config({
        credentials: key,
      });
      configuredKey = key;
    }
    return true;
  };

  return {
    isConfigured: () => Boolean(getFalKey()?.trim()),

    uploadStorageFile: async (buffer, mimeType, fileName) => {
      if (!ensureConfigured()) {
        throw Object.assign(new Error('FAL_KEY is not configured on the server.'), {
          status: 503,
          code: 'MISSING_FAL_KEY',
        });
      }
      const fileBlob =
        typeof File !== 'undefined'
          ? new File([new Uint8Array(buffer)], fileName, { type: mimeType })
          : new Blob([new Uint8Array(buffer)], { type: mimeType });
      const uploadedUrl = await fal.storage.upload(fileBlob);
      return uploadedUrl;
    },

    submitQueueJob: async (input) => {
      if (!ensureConfigured()) {
        throw Object.assign(new Error('FAL_KEY is not configured on the server.'), {
          status: 503,
          code: 'MISSING_FAL_KEY',
        });
      }
      const res = await fal.queue.submit(RODIN_V25_ENDPOINT, {
        input,
      });
      return {
        request_id: res.request_id,
        status_url: res.status_url,
        response_url: res.response_url,
        cancel_url: res.cancel_url,
      };
    },

    getQueueStatus: async (requestId) => {
      if (!ensureConfigured()) {
        throw Object.assign(new Error('FAL_KEY is not configured on the server.'), {
          status: 503,
          code: 'MISSING_FAL_KEY',
        });
      }
      const status = await fal.queue.status(RODIN_V25_ENDPOINT, {
        requestId,
        logs: true,
      });
      const logs =
        'logs' in status && Array.isArray(status.logs)
          ? status.logs.map((l) => ({
              message: redactSecrets(String(l.message ?? '')),
              timestamp: l.timestamp,
            }))
          : undefined;
      const queuePosition =
        'queue_position' in status && typeof status.queue_position === 'number'
          ? status.queue_position
          : undefined;

      return {
        status: status.status,
        request_id: status.request_id,
        queue_position: queuePosition,
        logs,
      };
    },

    getQueueResult: async (requestId) => {
      if (!ensureConfigured()) {
        throw Object.assign(new Error('FAL_KEY is not configured on the server.'), {
          status: 503,
          code: 'MISSING_FAL_KEY',
        });
      }
      const result = await fal.queue.result(RODIN_V25_ENDPOINT, {
        requestId,
      });
      const rawData = (result.data ?? {}) as Record<string, unknown>;
      const modelMesh = rawData.model_mesh as RodinV25Output['model_mesh'] | undefined;
      if (!modelMesh || typeof modelMesh.url !== 'string' || !modelMesh.url.trim()) {
        throw Object.assign(
          new Error('Rodin v2.5 completed without returning a model_mesh.url.'),
          { status: 502 },
        );
      }

      const textures = Array.isArray(rawData.textures)
        ? (rawData.textures as RodinV25Output['textures'])
        : [];
      const modelMeshes = Array.isArray(rawData.model_meshes)
        ? (rawData.model_meshes as RodinV25Output['model_meshes'])
        : undefined;
      const seed = typeof rawData.seed === 'number' ? rawData.seed : undefined;

      return {
        requestId: result.requestId,
        data: {
          model_mesh: modelMesh,
          textures,
          ...(modelMeshes ? { model_meshes: modelMeshes } : {}),
          ...(seed !== undefined ? { seed } : {}),
        },
      };
    },
  };
}

/**
 * Classifies upstream fal SDK / network errors into actionable, secret-redacted job errors.
 * Determines whether a submit failure happened definitively BEFORE enqueuing vs ambiguously
 * during transport (which must transition to SUBMISSION_UNKNOWN rather than retrying).
 */
export function classifyFalSubmissionError(err: unknown): {
  ambiguousSubmission: boolean;
  jobError: CharacterLabJobError;
} {
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? ((err as { status: number }).status)
      : undefined;
  const bodyObj = (err as { body?: unknown })?.body;
  const rawDetail =
    typeof bodyObj === 'object' && bodyObj !== null && 'detail' in bodyObj
      ? JSON.stringify((bodyObj as { detail: unknown }).detail)
      : typeof bodyObj === 'string'
        ? bodyObj
        : '';
  const rawMessage = redactSecrets(
    `${err instanceof Error ? err.message : String(err)} ${rawDetail}`.trim(),
  );

  if (
    (err as { code?: string })?.code === 'MISSING_FAL_KEY' ||
    rawMessage.includes('FAL_KEY is not configured')
  ) {
    return {
      ambiguousSubmission: false,
      jobError: {
        code: 'MISSING_FAL_KEY',
        message: 'FAL_KEY is not configured on the server. 3D generation is disabled.',
        remedy:
          'Add FAL_KEY in the server environment secrets panel and restart the server.',
        httpStatus: 503,
        retryable: false,
      },
    };
  }

  if (status === 401) {
    return {
      ambiguousSubmission: false,
      jobError: {
        code: 'FAL_AUTH_FAILED',
        message: 'fal.ai rejected server authentication (HTTP 401 Invalid FAL_KEY).',
        remedy:
          'Verify that FAL_KEY on the server is active and formatted as key_id:key_secret. Do not retry automatically.',
        httpStatus: 401,
        retryable: false,
      },
    };
  }

  if (status === 403) {
    const lower = rawMessage.toLowerCase();
    if (lower.includes('exhausted balance')) {
      return {
        ambiguousSubmission: false,
        jobError: {
          code: 'FAL_BILLING_OR_LOCKED',
          message:
            'fal.ai account balance is exhausted (HTTP 403 Exhausted balance).',
          remedy:
            'Top up credits at https://fal.ai/dashboard/usage-billing/credits before starting a new generation.',
          httpStatus: 403,
          retryable: false,
        },
      };
    }
    return {
      ambiguousSubmission: false,
      jobError: {
        code: 'FAL_BILLING_OR_LOCKED',
        message: `fal.ai denied generation (HTTP 403): ${rawMessage || 'Account locked or budget limit reached.'}`,
        remedy:
          'Review account status, budget limits, or locks in your fal.ai dashboard. Do not retry automatically.',
        httpStatus: 403,
        retryable: false,
      },
    };
  }

  if (status === 400 || status === 422) {
    return {
      ambiguousSubmission: false,
      jobError: {
        code: 'INVALID_INPUT_SCHEMA',
        message: `fal.ai rejected input validation (HTTP ${status}): ${rawMessage}`,
        remedy:
          'Adjust reference images or Rodin v2.5 settings and submit a new job.',
        httpStatus: 400,
        retryable: false,
      },
    };
  }

  if (status === 429) {
    return {
      ambiguousSubmission: false,
      jobError: {
        code: 'FAL_RATE_LIMITED',
        message: 'fal.ai rate limit reached (HTTP 429).',
        remedy:
          'Wait a minute before manually approving another generation. Automatic retry is disabled to prevent duplicate charges.',
        httpStatus: 429,
        retryable: false,
      },
    };
  }

  // Network timeouts, ECONNRESET, fetch failed, or 5xx during submit:
  // We cannot be certain whether fal enqueued a billable job!
  return {
    ambiguousSubmission: true,
    jobError: {
      code: 'SUBMISSION_AMBIGUOUS',
      message: `Network or upstream interruption during queue submission (${status ? `HTTP ${status}` : 'transport interruption'}): ${rawMessage || 'Connection interrupted before request_id confirmation.'}`,
      remedy:
        'Job placed in SUBMISSION_UNKNOWN to prevent duplicate billing. Check your fal.ai dashboard requests; attach the request_id to reconcile, or explicitly dismiss this job once confirmed not running.',
      httpStatus: 502,
      retryable: false,
    },
  };
}

export function normalizeQueueLogs(
  existing: CharacterLabQueueLog[],
  incoming?: Array<{ message: string; timestamp?: string }>,
): CharacterLabQueueLog[] {
  if (!incoming || incoming.length === 0) return existing;
  const seen = new Set(existing.map((l) => l.message));
  const merged = [...existing];
  for (const item of incoming) {
    const clean = redactSecrets((item.message ?? '').trim());
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      const parsedTs = item.timestamp ? Date.parse(item.timestamp) : NaN;
      merged.push({
        timestamp: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
        message: clean,
      });
    }
  }
  return merged.slice(-80);
}
