import crypto from 'node:crypto';
import { createFalClient } from '@fal-ai/client';
import {
  MESHY_PILOT_DEFAULTS,
  MESHY_RIGGING_ENDPOINT,
  MESHY_SKELETON_TEMPLATES,
  type CharacterLabPricingInfo,
  type MeshyRiggingInput,
  type MeshyRiggingOutput,
  type MeshySkeletonTemplate,
} from '../../shared/characterLabTypes.ts';
import {
  createSingleAttemptFalFetch,
  type FalQueueResultResponse,
  type FalQueueStatusResponse,
  type FalQueueSubmitResponse,
} from './rodinService.ts';
import { assertSafeFalArtifactUrl } from './security.ts';
import { sanitizeDirectWebhookUrl } from './webhookVerifier.ts';

/**
 * Verified pricing from https://fal.ai/models/fal-ai/meshy/rigging/llms.txt:
 * - Rigging base: $0.20 per request
 * - Animation add-on (when enable_animation = true): +$0.12 ($0.32 total)
 */
export const MESHY_RIGGING_PRICING: CharacterLabPricingInfo = {
  endpoint: MESHY_RIGGING_ENDPOINT,
  verified: true,
  baseCostUsd: 0.2,
  animationAddonUsd: 0.12,
  currency: 'USD',
  sourceNote:
    'Verified from fal.ai/models/fal-ai/meshy/rigging documentation: $0.20 per rig request, plus $0.12 when enable_animation=true ($0.32 total). Provides body skeletal rigging + optional single body clip; does NOT provide facial rigging or lip-sync morph targets.',
  pricingUrl: 'https://fal.ai/models/fal-ai/meshy/rigging',
  creditsUrl: 'https://fal.ai/dashboard/billing',
};

export const ALLOWED_MESHY_REQUEST_KEYS = new Set<string>([
  'height_meters',
  'skeleton_template',
  'include_fingers',
  'enable_animation',
  'animation_action_id',
  'enable_safety_checker',
]);

export const FORBIDDEN_MESHY_KEYS = new Set<string>([
  'model_url', // Must ALWAYS be server-uploaded from an approved immutable local GLB
  'image_urls',
  'tier',
  'quality_mesh_option',
  'TAPose',
  'facial_rig',
  'lip_sync',
]);

export function calculateMeshyRiggingCostUsd(enableAnimation: boolean): number {
  return enableAnimation
    ? Number(
        (
          MESHY_RIGGING_PRICING.baseCostUsd +
          (MESHY_RIGGING_PRICING.animationAddonUsd ?? 0.12)
        ).toFixed(4),
      )
    : MESHY_RIGGING_PRICING.baseCostUsd;
}

export function normalizeAndValidateMeshyInput(
  raw: Record<string, unknown>,
  serverUploadedModelUrl: string,
  sourceAssetHash: string,
  extraAllowedHosts: string[] = [],
): {
  input: MeshyRiggingInput;
  estimatedCostUsd: number;
  inputFingerprint: string;
} {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_MESHY_KEYS.has(key)) {
      throw new Error(
        key === 'model_url'
          ? 'Caller-supplied model_url is forbidden. Rigging input GLB must be resolved server-side from an explicitly approved immutable asset version.'
          : `Parameter "${key}" is not valid on ${MESHY_RIGGING_ENDPOINT}.`,
      );
    }
    if (!ALLOWED_MESHY_REQUEST_KEYS.has(key)) {
      throw new Error(
        `Unsupported parameter "${key}" is not part of the verified ${MESHY_RIGGING_ENDPOINT} schema.`,
      );
    }
  }

  const validatedModelUrl = assertSafeFalArtifactUrl(
    serverUploadedModelUrl,
    extraAllowedHosts,
  ).toString();

  const heightRaw =
    raw.height_meters === undefined
      ? MESHY_PILOT_DEFAULTS.height_meters
      : Number(raw.height_meters);
  if (!Number.isFinite(heightRaw) || heightRaw < 0.5 || heightRaw > 3.5) {
    throw new Error('height_meters must be a number between 0.5 and 3.5 meters.');
  }

  let skeletonTemplate: MeshySkeletonTemplate | null | undefined =
    MESHY_PILOT_DEFAULTS.skeleton_template;
  if (raw.skeleton_template !== undefined && raw.skeleton_template !== null && raw.skeleton_template !== '') {
    const candidate = String(raw.skeleton_template) as MeshySkeletonTemplate;
    if (!MESHY_SKELETON_TEMPLATES.includes(candidate)) {
      throw new Error(
        `Invalid skeleton_template "${candidate}". Allowed: ${MESHY_SKELETON_TEMPLATES.join(', ')}.`,
      );
    }
    skeletonTemplate = candidate;
  }

  const includeFingers =
    raw.include_fingers === undefined
      ? MESHY_PILOT_DEFAULTS.include_fingers
      : Boolean(raw.include_fingers);

  const enableAnimation =
    raw.enable_animation === undefined
      ? MESHY_PILOT_DEFAULTS.enable_animation
      : Boolean(raw.enable_animation);

  let animationActionId: number | undefined;
  if (enableAnimation) {
    const actionRaw =
      raw.animation_action_id === undefined
        ? MESHY_PILOT_DEFAULTS.animation_action_id
        : Number(raw.animation_action_id);
    if (!Number.isInteger(actionRaw) || actionRaw < 0 || actionRaw > 696) {
      throw new Error('animation_action_id must be an integer between 0 and 696.');
    }
    animationActionId = actionRaw;
  }

  const enableSafetyChecker =
    raw.enable_safety_checker === undefined
      ? true
      : Boolean(raw.enable_safety_checker);

  const input: MeshyRiggingInput = {
    model_url: validatedModelUrl,
    height_meters: Number(heightRaw.toFixed(2)),
    ...(skeletonTemplate ? { skeleton_template: skeletonTemplate } : {}),
    include_fingers: includeFingers,
    enable_animation: enableAnimation,
    ...(animationActionId !== undefined
      ? { animation_action_id: animationActionId }
      : {}),
    enable_safety_checker: enableSafetyChecker,
  };

  const estimatedCostUsd = calculateMeshyRiggingCostUsd(enableAnimation);

  // Bind fingerprint to sourceAssetHash + Meshy settings (independent of transient fal upload URL)
  const inputFingerprint = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        endpoint: MESHY_RIGGING_ENDPOINT,
        sourceAssetHash,
        height_meters: input.height_meters,
        skeleton_template: input.skeleton_template ?? null,
        include_fingers: input.include_fingers,
        enable_animation: input.enable_animation,
        animation_action_id: input.animation_action_id ?? null,
        enable_safety_checker: input.enable_safety_checker,
      }),
    )
    .digest('hex');

  return {
    input,
    estimatedCostUsd,
    inputFingerprint,
  };
}

export interface MeshyFalAdapter {
  uploadModelGlb(buffer: Buffer, fileName: string): Promise<string>;
  submitQueue(
    input: MeshyRiggingInput,
    options?: { webhookUrl?: string },
  ): Promise<FalQueueSubmitResponse>;
  getQueueStatus(requestId: string): Promise<FalQueueStatusResponse>;
  getQueueResult(
    requestId: string,
  ): Promise<FalQueueResultResponse<MeshyRiggingOutput>>;
}

export class LiveMeshyFalAdapter implements MeshyFalAdapter {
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

  public async uploadModelGlb(buffer: Buffer, fileName: string): Promise<string> {
    const client = this.createReadClient();
    const uint8 = new Uint8Array(new ArrayBuffer(buffer.length));
    uint8.set(buffer);
    const file = new File([uint8], fileName, { type: 'model/gltf-binary' });
    const url = await client.storage.upload(file);
    return assertSafeFalArtifactUrl(url).toString();
  }

  public async submitQueue(
    input: MeshyRiggingInput,
    options?: { webhookUrl?: string },
  ): Promise<FalQueueSubmitResponse> {
    const singleAttempt = createSingleAttemptFalFetch(this.baseFetch);
    const submitClient = createFalClient({
      credentials: this.getCredentials(),
      fetch: singleAttempt.fetch,
    });

    const safeWebhookUrl = sanitizeDirectWebhookUrl(options?.webhookUrl);
    const res = await submitClient.queue.submit(MESHY_RIGGING_ENDPOINT, {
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
    const status = (await client.queue.status(MESHY_RIGGING_ENDPOINT, {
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
  ): Promise<FalQueueResultResponse<MeshyRiggingOutput>> {
    const client = this.createReadClient();
    const result = await client.queue.result(MESHY_RIGGING_ENDPOINT, {
      requestId,
    });
    return {
      requestId: result.requestId ?? requestId,
      data: result.data as MeshyRiggingOutput,
    };
  }
}
