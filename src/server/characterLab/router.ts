import crypto from 'node:crypto';
import path from 'node:path';
import express, {
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import {
  CANONICAL_COMMENTATORS,
  CANONICAL_COMMENTATOR_IDS,
  getCanonicalCommentator,
  MESHY_PILOT_DEFAULTS,
  MESHY_RIGGING_ENDPOINT,
  MESHY_SKELETON_TEMPLATES,
  RODIN_MATERIALS,
  RODIN_PILOT_DEFAULTS,
  RODIN_QUALITY_MESH_OPTIONS,
  RODIN_TIERS,
  RODIN_V25_ENDPOINT,
  type CharacterLabConfigResponse,
  type CharacterLabEndpoint,
  type CharacterLabErrorCode,
  type CharacterLabJobRecord,
  type LocalCachedArtifact,
  type MeshyRiggingOutput,
  type RodinV25Output,
  type UploadedReferenceImage,
} from '../../shared/characterLabTypes.ts';
import type { BroadcastSpeakerId } from '../../types/league.ts';
import {
  CharacterLabAssetManager,
  MAX_AUX_ARTIFACT_BYTES,
  MAX_GLB_ARTIFACT_BYTES,
} from './assetManager.ts';
import {
  CharacterLabAuthManager,
  type OperatorSession,
} from './auth.ts';
import {
  appendJobAudit,
  computeNextPollDelayMs,
  isActiveUnresolvedState,
  SqliteCharacterLabStore,
  STALE_JOB_THRESHOLD_MS,
  upsertCachedArtifact,
  type ICharacterLabStore,
} from './durableStore.ts';
import {
  ImageValidationError,
  parseMultipartUploadStream,
  validateReferenceImageBuffer,
} from './imageValidator.ts';
import {
  LiveMeshyFalAdapter,
  MESHY_RIGGING_PRICING,
  normalizeAndValidateMeshyInput,
} from './meshyService.ts';
import {
  classifyFalError,
  LiveRodinFalAdapter,
  normalizeAndValidateRodinInput,
  RODIN_V25_PRICING,
  SDK_RETRY_POLICY_NOTE,
} from './rodinService.ts';
import type { CharacterLabRouterDeps } from './routerDeps.ts';
import {
  getTrustedClientIp,
  redactSecrets,
  SlidingWindowRateLimiter,
  TransferSecurityError,
} from './security.ts';
import {
  FalWebhookVerifier,
  resolveOptionalFalWebhookUrl,
} from './webhookVerifier.ts';

type AuthedRequest = Request & { operatorSession: OperatorSession };

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parsePositiveFloat(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function sendError(
  res: Response,
  status: number,
  code: CharacterLabErrorCode,
  message: string,
  remedy: string,
  retryable = false,
  extra: Record<string, unknown> = {},
): void {
  res.status(status).json({
    error: {
      code,
      message: redactSecrets(message),
      remedy: redactSecrets(remedy),
      httpStatus: status,
      retryable,
    },
    ...extra,
  });
}

function parseJobLogs(
  rawLogs: Array<{ message: string; timestamp?: string }> | undefined,
): Array<{ timestamp: number; message: string }> {
  if (!Array.isArray(rawLogs)) return [];
  return rawLogs.slice(-30).map((entry) => ({
    timestamp: entry.timestamp
      ? Date.parse(entry.timestamp) || Date.now()
      : Date.now(),
    message: redactSecrets(String(entry.message ?? '')),
  }));
}

export interface CharacterLabRuntimeContext {
  router: Router;
  assetManager: CharacterLabAssetManager;
  store: ICharacterLabStore;
  auth: CharacterLabAuthManager;
  getLiveImportedCommentatorsEnabled: () => boolean;
}

export function createCharacterLabRuntime(
  deps: CharacterLabRouterDeps = {},
): CharacterLabRuntimeContext {
  const cwd = process.cwd();
  const dataDir =
    deps.dataDir ??
    process.env.CHARACTER_LAB_DATA_DIR ??
    path.resolve(cwd, '.data');
  const publicAssetsDir =
    deps.publicAssetsDir ??
    process.env.CHARACTER_LAB_PUBLIC_ASSETS_DIR ??
    path.resolve(cwd, 'public', 'assets', 'characters');
  const privateAssetsDir =
    deps.privateAssetsDir ?? path.join(dataDir, 'private-assets');

  const getFalKey = deps.getFalKey ?? (() => process.env.FAL_KEY);
  const getNodeEnv = deps.getNodeEnv ?? (() => process.env.NODE_ENV);
  const getEnvPasscode =
    deps.getEnvPasscode ?? (() => process.env.CHARACTER_LAB_PASSCODE);
  const getAllowLocalBootstrap =
    deps.getAllowLocalBootstrap ??
    (() => process.env.CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP === 'true');

  // Safe non-overridable env gates (default FALSE)
  const getEnvRodinEnabled =
    deps.getEnvRodinEnabled ??
    (() => process.env.CHARACTER_LAB_ENABLED === 'true');
  const getEnvRiggingEnabled =
    deps.getEnvRiggingEnabled ??
    (() => process.env.CHARACTER_LAB_RIGGING_ENABLED === 'true');

  const getRodinDailyLimit =
    deps.getRodinDailyLimit ??
    (() => parsePositiveInt(process.env.CHARACTER_LAB_DAILY_LIMIT, 1));
  const getRiggingDailyLimit =
    deps.getRiggingDailyLimit ??
    (() => parsePositiveInt(process.env.CHARACTER_LAB_RIGGING_DAILY_LIMIT, 1));
  const getDailyBudgetUsd =
    deps.getDailyBudgetUsd ??
    (() => parsePositiveFloat(process.env.CHARACTER_LAB_DAILY_BUDGET_USD, 2.0));

  const getStorageDurable =
    deps.getStorageDurable ??
    (() => {
      const explicit = process.env.CHARACTER_LAB_STORAGE_DURABLE;
      if (explicit === 'true') return true;
      if (explicit === 'false') return false;
      // Fail closed in production unless operator explicitly affirms durable storage
      const isProd = (getNodeEnv() ?? '').trim().toLowerCase() === 'production';
      return !isProd;
    });

  const getLiveImportedCommentatorsEnabled =
    deps.getLiveImportedCommentatorsEnabled ??
    (() => process.env.CHARACTER_LAB_LIVE_IMPORTED_COMMENTATORS === 'true');

  const getWebhookBaseUrl =
    deps.getWebhookBaseUrl ??
    (() => process.env.CHARACTER_LAB_WEBHOOK_BASE_URL);

  const resolveWebhookUrl = (): string | undefined =>
    resolveOptionalFalWebhookUrl(getWebhookBaseUrl());

  const store: ICharacterLabStore =
    deps.store ?? new SqliteCharacterLabStore(dataDir);

  const auth =
    deps.auth ??
    new CharacterLabAuthManager({
      dataDir,
      getEnvPasscode,
      getNodeEnv,
      getAllowLocalBootstrap,
    });

  const rodinAdapter =
    deps.rodinAdapter ?? new LiveRodinFalAdapter(getFalKey, deps.fetchImpl);
  const meshyAdapter =
    deps.meshyAdapter ?? new LiveMeshyFalAdapter(getFalKey, deps.fetchImpl);
  const assetManager =
    deps.assetManager ??
    new CharacterLabAssetManager({
      publicAssetsDir,
      privateAssetsDir,
      extraAllowedArtifactHosts: deps.extraAllowedArtifactHosts,
      allowHttpForAllowedHosts: deps.allowHttpForAllowedHosts,
      fetchImpl: deps.fetchImpl,
    });
  const webhookVerifier = deps.webhookVerifier ?? new FalWebhookVerifier();

  const uploadLimiter = new SlidingWindowRateLimiter(30, 60_000);
  const submitLimiter = new SlidingWindowRateLimiter(12, 60_000);

  const router = express.Router();

  // Security headers on every private Character Lab response
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  function evaluateEndpointGate(endpoint: CharacterLabEndpoint): {
    allowed: boolean;
    code?: CharacterLabErrorCode;
    reason?: string;
    remedy?: string;
    status?: number;
  } {
    const isRodin = endpoint === RODIN_V25_ENDPOINT;
    const envEnabled = isRodin ? getEnvRodinEnabled() : getEnvRiggingEnabled();
    const falKeyConfigured = Boolean(getFalKey()?.trim());

    if (!store.isHealthy()) {
      return {
        allowed: false,
        code: 'PERSISTENCE_UNAVAILABLE',
        reason:
          store.getStoreError() ??
          'Durable SQLite persistence is unhealthy; paid submissions are fail-closed.',
        remedy: 'Inspect or restore the persistent Character Lab database.',
        status: 503,
      };
    }

    if (!getStorageDurable()) {
      return {
        allowed: false,
        code: 'EPHEMERAL_STORAGE_BLOCKED',
        reason:
          'Paid generation is blocked because CHARACTER_LAB_STORAGE_DURABLE is false (ephemeral container disks such as Render Free lose SQLite job/spend history on restart).',
        remedy:
          'Mount a persistent disk or external database and set CHARACTER_LAB_STORAGE_DURABLE=true.',
        status: 503,
      };
    }

    if (!falKeyConfigured) {
      return {
        allowed: false,
        code: 'MISSING_FAL_KEY',
        reason: 'FAL_KEY is not configured in server environment variables.',
        remedy: 'Set server-side FAL_KEY (never VITE_*) and restart the server.',
        status: 503,
      };
    }

    if (!envEnabled) {
      return {
        allowed: false,
        code: isRodin ? 'GENERATION_DISABLED' : 'RIGGING_DISABLED',
        reason: isRodin
          ? 'CHARACTER_LAB_ENABLED is false on the server. UI toggles cannot override server environment gates.'
          : 'CHARACTER_LAB_RIGGING_ENABLED is false on the server. UI toggles cannot override server environment gates.',
        remedy: isRodin
          ? 'Set CHARACTER_LAB_ENABLED=true in server environment when ready for a manually approved pilot.'
          : 'Set CHARACTER_LAB_RIGGING_ENABLED=true in server environment when ready to rig an approved GLB.',
        status: 403,
      };
    }

    if (store.getUiDisarmed()) {
      return {
        allowed: false,
        code: isRodin ? 'GENERATION_DISABLED' : 'RIGGING_DISABLED',
        reason:
          'Character Lab is currently paused via the UI emergency disarm switch.',
        remedy:
          'Re-arm the UI safety switch in Cost Controls (still bounded by server env gates).',
        status: 403,
      };
    }

    return { allowed: true };
  }

  async function finalizeCompletedJob(
    job: CharacterLabJobRecord,
    rawData: RodinV25Output | MeshyRiggingOutput,
    sourceLabel: 'poll' | 'webhook',
  ): Promise<CharacterLabJobRecord> {
    const isMeshy = job.endpoint === MESHY_RIGGING_ENDPOINT;
    const now = Date.now();

    let updated = store.updateJobMonotonic(job.id, (rec) => {
      rec.state = 'COMPLETED';
      rec.completedAt = rec.completedAt ?? now;
      rec.queuePosition = null;
      rec.error = null;
      if (isMeshy) {
        const d = rawData as MeshyRiggingOutput;
        rec.result = {
          textures: [],
          seed: null,
          riggedCharacterGlb: d.rigged_character_glb ?? null,
          riggedCharacterFbx: d.rigged_character_fbx ?? null,
          basicAnimations: d.basic_animations ?? null,
          animationGlb: d.animation_glb ?? null,
          animationFbx: d.animation_fbx ?? null,
          rigTaskId: d.rig_task_id ?? null,
          fetchedAt: now,
        };
      } else {
        const d = rawData as RodinV25Output;
        rec.result = {
          modelMesh: d.model_mesh,
          textures: Array.isArray(d.textures) ? d.textures : [],
          modelMeshes: Array.isArray(d.model_meshes) ? d.model_meshes : undefined,
          seed: typeof d.seed === 'number' ? d.seed : null,
          fetchedAt: now,
        };
      }
      appendJobAudit(
        rec,
        `system_${sourceLabel}`,
        'JOB_COMPLETED',
        `Completed via ${sourceLabel} and queued for private artifact caching.`,
      );
    });

    if (!updated) return job;

    try {
      const cached = await assetManager.cacheCompletedJobArtifacts(updated);
      const afterCache = store.updateJobMonotonic(updated.id, (rec) => {
        for (const item of cached) {
          upsertCachedArtifact(rec, item);
        }
        appendJobAudit(
          rec,
          `system_${sourceLabel}`,
          'ARTIFACTS_CACHED_PRIVATE',
          `Cached ${cached.length} validated artifact(s) in durable private storage.`,
        );
      });
      if (afterCache) updated = afterCache;
    } catch (err) {
      const cacheErrMsg = redactSecrets(
        err instanceof Error ? err.message : String(err),
      );
      const afterErr = store.updateJobMonotonic(updated.id, (rec) => {
        appendJobAudit(
          rec,
          `system_${sourceLabel}`,
          'ARTIFACT_CACHE_WARNING',
          `Private cache download warning: ${cacheErrMsg}`,
        );
      });
      if (afterErr) updated = afterErr;
    }

    return updated;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 1. FAL WEBHOOK ENDPOINT (Ed25519 signature verified + replay protected)
  // ───────────────────────────────────────────────────────────────────────────
  router.post(
    '/webhooks/fal',
    express.raw({ type: '*/*', limit: '2mb' }),
    async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(
            typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}),
            'utf8',
          );

      const verification = await webhookVerifier.verify(
        req.headers as Record<string, string | string[] | undefined>,
        rawBody,
      );

      if (!verification.valid || !verification.requestId || !verification.signatureHash) {
        sendError(
          res,
          401,
          'WEBHOOK_VERIFICATION_FAILED',
          verification.reason ?? 'Invalid fal webhook signature.',
          'Ensure webhooks are signed by fal.ai with valid Ed25519 headers and current timestamp.',
        );
        return;
      }

      const isFresh = store.recordWebhookDeliveryIfNew(
        verification.requestId,
        verification.signatureHash,
        Date.now(),
      );
      if (!isFresh) {
        res.status(200).json({ ok: true, duplicate: true });
        return;
      }

      const job = store.findJobByRequestId(verification.requestId);
      if (!job) {
        // Acknowledge unknown request IDs without revealing internal job inventory
        res.status(202).json({ ok: true, matched: false });
        return;
      }

      let payload: {
        status?: string;
        payload?: RodinV25Output | MeshyRiggingOutput;
        error?: string | null;
        error_type?: string | null;
      };
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Webhook JSON payload could not be parsed.',
          'Ensure webhook body is valid JSON.',
        );
        return;
      }

      if (payload.error || payload.error_type || payload.status === 'ERROR') {
        const msg = redactSecrets(
          String(payload.error ?? payload.error_type ?? 'fal job reported webhook error'),
        );
        store.updateJobMonotonic(job.id, (rec) => {
          rec.state = 'FAILED';
          rec.completedAt = Date.now();
          rec.error = {
            code: 'FAL_GENERATION_FAILED',
            message: msg,
            remedy:
              'Review error details. Existing approved assets remain untouched.',
            retryable: false,
          };
          appendJobAudit(
            rec,
            'system_webhook',
            'WEBHOOK_ERROR',
            `Webhook reported failure: ${msg}`,
          );
        });
        res.status(200).json({ ok: true, state: 'FAILED' });
        return;
      }

      if (payload.status === 'OK' && payload.payload) {
        await finalizeCompletedJob(job, payload.payload, 'webhook');
        res.status(200).json({ ok: true, state: 'COMPLETED' });
        return;
      }

      res.status(200).json({ ok: true, state: job.state });
    },
  );

  // JSON body parser for all remaining Character Lab routes (except streaming upload)
  const jsonBodyParser = express.json({ limit: '512kb' });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. AUTHENTICATION ROUTES
  // ───────────────────────────────────────────────────────────────────────────
  router.get('/auth/status', (req: Request, res: Response) => {
    const session = auth.verifyBearerHeader(req.headers.authorization);
    res.json({
      authenticated: Boolean(session),
      operatorId: session?.operatorId ?? null,
      authMode: session?.authMode ?? null,
      expiresAt: session?.expiresAt ?? null,
      environmentMode: auth.isProductionMode() ? 'production' : 'development',
      locked: auth.isLabLocked(),
      lockReason: auth.getLockReason(),
      envPasscodeConfigured: auth.isEnvPasscodeConfigured(),
      requiresBootstrapClaim: auth.canBootstrapClaim(),
      canBootstrapClaim: auth.canBootstrapClaim(),
    });
  });

  router.post('/auth/claim', jsonBodyParser, (req: Request, res: Response) => {
    try {
      const { operatorId, passcode } = (req.body ?? {}) as {
        operatorId?: unknown;
        passcode?: unknown;
      };
      const result = auth.claimBootstrapOperator(operatorId, passcode);
      res.status(201).json({
        token: result.token,
        operatorId: result.session.operatorId,
        expiresAt: result.session.expiresAt,
      });
    } catch (err) {
      const e = err as Error & { status?: number; code?: CharacterLabErrorCode };
      sendError(
        res,
        e.status ?? 403,
        e.code ?? 'FORBIDDEN',
        e.message,
        'Configure CHARACTER_LAB_PASSCODE in server environment for production deployments.',
      );
    }
  });

  router.post('/auth/login', jsonBodyParser, (req: Request, res: Response) => {
    try {
      const { passcode } = (req.body ?? {}) as { passcode?: unknown };
      const clientIp = getTrustedClientIp(req);
      // Canonical server-assigned identity — ignore any caller-supplied operatorId
      const result = auth.login(passcode, clientIp);
      res.json({
        token: result.token,
        operatorId: result.session.operatorId,
        authMode: result.session.authMode,
        expiresAt: result.session.expiresAt,
      });
    } catch (err) {
      const e = err as Error & {
        status?: number;
        code?: CharacterLabErrorCode;
        retryAfterSec?: number;
      };
      if (e.retryAfterSec) {
        res.setHeader('Retry-After', String(e.retryAfterSec));
      }
      sendError(
        res,
        e.status ?? 401,
        e.code ?? 'UNAUTHORIZED',
        e.message,
        e.code === 'CHARACTER_LAB_LOCKED'
          ? 'Configure CHARACTER_LAB_PASSCODE on the server environment.'
          : 'Enter the valid server-side operator passcode.',
      );
    }
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const revoked = auth.revokeBearerHeader(req.headers.authorization);
    res.json({ ok: true, revoked });
  });

  router.post('/auth/revoke-all', auth.requireAuth, (req: Request, res: Response) => {
    const { operatorSession } = req as AuthedRequest;
    const count = auth.revokeAllSessionsForOperator(operatorSession.operatorId);
    res.json({ ok: true, revokedCount: count });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. PROTECTED CONFIG & COST CONTROLS
  // ───────────────────────────────────────────────────────────────────────────
  router.get('/config', auth.requireAuth, (_req: Request, res: Response) => {
    const summary = store.getDailySpendingSummary();
    const rodinLimit = getRodinDailyLimit();
    const riggingLimit = getRiggingDailyLimit();
    const dailyBudgetUsd = getDailyBudgetUsd();

    const rodinGate = evaluateEndpointGate(RODIN_V25_ENDPOINT);
    const riggingGate = evaluateEndpointGate(MESHY_RIGGING_ENDPOINT);

    const canGenerate =
      rodinGate.allowed &&
      summary.rodinCountToday < rodinLimit &&
      summary.totalReservedSpendUsd + RODIN_V25_PRICING.baseCostUsd <=
        dailyBudgetUsd + 0.0001;

    const canRig =
      riggingGate.allowed &&
      summary.riggingCountToday < riggingLimit &&
      summary.totalReservedSpendUsd + MESHY_RIGGING_PRICING.baseCostUsd <=
        dailyBudgetUsd + 0.0001;

    const disabledReason = !rodinGate.allowed
      ? (rodinGate.reason ?? 'Rodin generation is disabled.')
      : summary.rodinCountToday >= rodinLimit
        ? `Rodin daily limit reached (${summary.rodinCountToday}/${rodinLimit}).`
        : summary.totalReservedSpendUsd + RODIN_V25_PRICING.baseCostUsd >
            dailyBudgetUsd + 0.0001
          ? `Daily USD budget ($${dailyBudgetUsd.toFixed(2)}) reached ($${summary.totalReservedSpendUsd.toFixed(2)} reserved).`
          : null;

    const riggingDisabledReason = !riggingGate.allowed
      ? (riggingGate.reason ?? 'Meshy rigging is disabled.')
      : summary.riggingCountToday >= riggingLimit
        ? `Meshy rigging daily limit reached (${summary.riggingCountToday}/${riggingLimit}).`
        : summary.totalReservedSpendUsd + MESHY_RIGGING_PRICING.baseCostUsd >
            dailyBudgetUsd + 0.0001
          ? `Daily USD budget ($${dailyBudgetUsd.toFixed(2)}) reached ($${summary.totalReservedSpendUsd.toFixed(2)} reserved).`
          : null;

    const { existingManifests, activePointers, assetVersionHistory } =
      assetManager.getAllManifestsAndPointers();

    const payload: CharacterLabConfigResponse = {
      endpoint: RODIN_V25_ENDPOINT,
      riggingEndpoint: MESHY_RIGGING_ENDPOINT,
      riggingCandidateEndpoint: MESHY_RIGGING_ENDPOINT,
      environmentMode: auth.isProductionMode() ? 'production' : 'development',
      falKeyConfigured: Boolean(getFalKey()?.trim()),
      storageDurable: getStorageDurable(),
      storeHealthy: store.isHealthy(),
      storeError: store.getStoreError(),
      envRodinEnabled: getEnvRodinEnabled(),
      envRiggingEnabled: getEnvRiggingEnabled(),
      uiDisarmed: store.getUiDisarmed(),
      generationMasterEnabled: getEnvRodinEnabled() && !store.getUiDisarmed(),
      canGenerate,
      canRig,
      disabledReason,
      riggingDisabledReason,
      dailyLimit: rodinLimit,
      dailyUsedToday: summary.rodinCountToday,
      dailyRemaining: Math.max(0, rodinLimit - summary.rodinCountToday),
      riggingDailyLimit: riggingLimit,
      riggingDailyUsedToday: summary.riggingCountToday,
      riggingDailyRemaining: Math.max(
        0,
        riggingLimit - summary.riggingCountToday,
      ),
      dailyBudgetUsd,
      dailySpendReservedUsd: summary.totalReservedSpendUsd,
      dailyBudgetRemainingUsd: Number(
        Math.max(0, dailyBudgetUsd - summary.totalReservedSpendUsd).toFixed(4),
      ),
      liveImportedCommentatorsEnabled: getLiveImportedCommentatorsEnabled(),
      pricing: RODIN_V25_PRICING,
      riggingPricing: MESHY_RIGGING_PRICING,
      rodinPilotDefaults: RODIN_PILOT_DEFAULTS,
      meshyPilotDefaults: MESHY_PILOT_DEFAULTS,
      commentators: [...CANONICAL_COMMENTATORS],
      tiers: RODIN_TIERS,
      materials: RODIN_MATERIALS,
      qualityMeshOptions: RODIN_QUALITY_MESH_OPTIONS,
      skeletonTemplates: MESHY_SKELETON_TEMPLATES,
      performanceBudget: assetManager.getPerformanceBudget(),
      existingManifests,
      activePointers,
      assetVersionHistory,
      sdkRetryPolicyNote: SDK_RETRY_POLICY_NOTE,
    };

    res.json(payload);
  });

  /**
   * UI emergency pause/disarm switch ONLY.
   * Explicitly forbids enabling generation or rigging when server env flags are false.
   */
  router.post(
    '/config/cost-controls',
    auth.requireAuth,
    jsonBodyParser,
    (req: Request, res: Response) => {
      const body = (req.body ?? {}) as {
        uiDisarmed?: unknown;
        generationMasterEnabled?: unknown;
        envRodinEnabled?: unknown;
        envRiggingEnabled?: unknown;
      };

      // Reject any attempt to override non-overridable server environment gates
      if (
        (body.generationMasterEnabled === true && !getEnvRodinEnabled()) ||
        (body.envRodinEnabled === true && !getEnvRodinEnabled()) ||
        (body.envRiggingEnabled === true && !getEnvRiggingEnabled())
      ) {
        sendError(
          res,
          403,
          'GENERATION_DISABLED',
          'Server environment gates (CHARACTER_LAB_ENABLED / CHARACTER_LAB_RIGGING_ENABLED) are false and cannot be enabled from the UI or API.',
          'Update server environment variables and redeploy/restart to arm paid endpoints.',
        );
        return;
      }

      if (typeof body.uiDisarmed === 'boolean') {
        if (!store.isHealthy()) {
          sendError(
            res,
            503,
            'PERSISTENCE_UNAVAILABLE',
            store.getStoreError() ?? 'Store unavailable.',
            'Restore SQLite store health first.',
          );
          return;
        }
        store.setUiDisarmed(body.uiDisarmed);
      } else if (body.generationMasterEnabled === false) {
        store.setUiDisarmed(true);
      } else {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Provide boolean "uiDisarmed" to pause or unpause the UI safety gate.',
          'Note: unpausing only works when server env gates are already true.',
        );
        return;
      }

      res.json({
        ok: true,
        uiDisarmed: store.getUiDisarmed(),
        envRodinEnabled: getEnvRodinEnabled(),
        envRiggingEnabled: getEnvRiggingEnabled(),
      });
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 4. STREAMING MULTIPART REFERENCE IMAGE UPLOAD (Busboy + Pixel Decoding)
  // ───────────────────────────────────────────────────────────────────────────
  router.post('/upload', auth.requireAuth, async (req: Request, res: Response) => {
    const { operatorSession } = req as AuthedRequest;
    const rate = uploadLimiter.consume(operatorSession.operatorId);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      sendError(
        res,
        429,
        'RATE_LIMITED',
        'Upload rate limit reached.',
        `Retry in ${rate.retryAfterSec} seconds.`,
        true,
      );
      return;
    }

    if (!getFalKey()?.trim()) {
      sendError(
        res,
        503,
        'MISSING_FAL_KEY',
        'FAL_KEY is not configured on the server; reference upload to fal storage is disabled.',
        'Configure server-side FAL_KEY.',
      );
      return;
    }

    if (!store.isHealthy()) {
      sendError(
        res,
        503,
        'PERSISTENCE_UNAVAILABLE',
        store.getStoreError() ?? 'Persistence store unavailable.',
        'Inspect server SQLite database.',
      );
      return;
    }

    let parsed;
    try {
      parsed = await parseMultipartUploadStream(req);
    } catch (err) {
      if (err instanceof ImageValidationError) {
        sendError(res, err.httpStatus, err.code, err.message, err.remedy);
        return;
      }
      sendError(
        res,
        400,
        'INVALID_IMAGE_FILE',
        err instanceof Error ? err.message : 'Multipart upload failed.',
        'Submit a valid PNG, JPEG, or WebP reference image under 12 MB.',
      );
      return;
    }

    const commentatorId = (parsed.fields.commentatorId ?? '').trim();
    if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
      sendError(
        res,
        400,
        'INVALID_COMMENTATOR_ID',
        `Invalid commentatorId "${commentatorId}".`,
        'Select one of the canonical RPSN commentators.',
      );
      return;
    }

    if (!parsed.file) {
      sendError(
        res,
        400,
        'INVALID_IMAGE_FILE',
        'No image file found in multipart upload.',
        'Attach a PNG, JPEG, or WebP file.',
      );
      return;
    }

    let info;
    try {
      info = validateReferenceImageBuffer(
        parsed.file.buffer,
        parsed.file.mimeType,
      );
    } catch (err) {
      if (err instanceof ImageValidationError) {
        sendError(res, err.httpStatus, err.code, err.message, err.remedy);
        return;
      }
      sendError(
        res,
        400,
        'INVALID_IMAGE_FILE',
        err instanceof Error ? err.message : 'Image validation failed.',
        'Upload a valid PNG, JPEG, or WebP image.',
      );
      return;
    }

    try {
      const falUrl = await rodinAdapter.uploadImage(
        parsed.file.buffer,
        parsed.file.fileName,
        info.mimeType,
      );
      const upload: UploadedReferenceImage = {
        uploadId: `upl_${crypto.randomBytes(12).toString('hex')}`,
        commentatorId: commentatorId as BroadcastSpeakerId,
        fileName: parsed.file.fileName,
        mimeType: info.mimeType,
        sizeBytes: info.sizeBytes,
        width: info.width,
        height: info.height,
        sha256: info.sha256,
        falUrl,
        uploadedAt: Date.now(),
        warnings: info.warnings,
      };
      store.saveUpload(upload);
      res.status(201).json({ upload });
    } catch (err) {
      const classified = classifyFalError(err, 'upload');
      sendError(
        res,
        classified.httpStatus ?? 502,
        classified.code,
        classified.message,
        classified.remedy,
        classified.retryable,
      );
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 5. SERVER-ISSUED SINGLE-USE EXPIRING APPROVAL QUOTE
  // ───────────────────────────────────────────────────────────────────────────
  router.post(
    '/approvals',
    auth.requireAuth,
    jsonBodyParser,
    (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const endpoint = body.endpoint as CharacterLabEndpoint;
      const commentatorId = String(body.commentatorId ?? '').trim();

      if (
        endpoint !== RODIN_V25_ENDPOINT &&
        endpoint !== MESHY_RIGGING_ENDPOINT
      ) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          `Unsupported approval endpoint "${String(endpoint)}".`,
          `Use ${RODIN_V25_ENDPOINT} or ${MESHY_RIGGING_ENDPOINT}.`,
        );
        return;
      }

      if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
        sendError(
          res,
          400,
          'INVALID_COMMENTATOR_ID',
          `Invalid commentatorId "${commentatorId}".`,
          'Select a canonical RPSN commentator.',
        );
        return;
      }

      const gate = evaluateEndpointGate(endpoint);
      if (!gate.allowed) {
        sendError(
          res,
          gate.status ?? 403,
          gate.code ?? 'GENERATION_DISABLED',
          gate.reason ?? 'Paid endpoint is currently locked.',
          gate.remedy ?? 'Check server environment configuration.',
        );
        return;
      }

      if (endpoint === RODIN_V25_ENDPOINT) {
        if ('image_urls' in body || (body.settings && typeof body.settings === 'object' && 'image_urls' in (body.settings as Record<string, unknown>))) {
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            'Arbitrary image_urls are forbidden. Supply server-owned uploadIds returned by POST /api/character-lab/upload.',
            'Upload reference images through Reference Studio first.',
          );
          return;
        }

        const uploadIds = Array.isArray(body.uploadIds)
          ? (body.uploadIds as unknown[]).filter(
              (u): u is string => typeof u === 'string' && u.trim().length > 0,
            )
          : [];

        const uploads = store.getUploadsByIds(uploadIds);
        if (
          uploadIds.length === 0 ||
          uploads.length !== uploadIds.length ||
          uploads.some((u) => u.commentatorId !== commentatorId)
        ) {
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            'All uploadIds must exist on the server and belong to the selected commentator.',
            'Re-upload reference images for this commentator.',
          );
          return;
        }

        const settingsObj =
          body.settings && typeof body.settings === 'object'
            ? (body.settings as Record<string, unknown>)
            : {};

        let normalized;
        try {
          normalized = normalizeAndValidateRodinInput(
            settingsObj,
            uploads.map((u) => u.falUrl),
            deps.extraAllowedArtifactHosts,
          );
        } catch (err) {
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            err instanceof Error ? err.message : 'Invalid Rodin input settings.',
            'Verify Rodin v2.5 tier, quality, and schema parameters.',
          );
          return;
        }

        const sourceAssetHash = crypto
          .createHash('sha256')
          .update(uploads.map((u) => u.sha256).join(':'))
          .digest('hex');

        const approval = store.issueApproval({
          operatorId: operatorSession.operatorId,
          endpoint: RODIN_V25_ENDPOINT,
          commentatorId: commentatorId as BroadcastSpeakerId,
          inputFingerprint: normalized.inputFingerprint,
          sourceAssetHash,
          quotedCostUsd: normalized.estimatedCostUsd,
        });

        res.status(201).json({
          approval,
          normalizedInput: normalized.input,
          quotedCostUsd: normalized.estimatedCostUsd,
        });
        return;
      }

      // MESHY RIGGING APPROVAL
      const sourceVersion = Number(body.sourceAssetVersion);
      if (!Number.isInteger(sourceVersion) || sourceVersion < 1) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'A valid approved immutable sourceAssetVersion integer is required for Meshy rigging.',
          'Approve a Rodin GLB version first before requesting skeletal rigging.',
        );
        return;
      }

      let approvedSource;
      try {
        approvedSource = assetManager.readApprovedVersionGlb(
          commentatorId as BroadcastSpeakerId,
          sourceVersion,
        );
      } catch (err) {
        sendError(
          res,
          400,
          'INVALID_GLB_FILE',
          err instanceof Error ? err.message : 'Approved source GLB unavailable.',
          'Select an approved immutable asset version for this commentator.',
        );
        return;
      }

      const settingsObj =
        body.settings && typeof body.settings === 'object'
          ? (body.settings as Record<string, unknown>)
          : {};

      let normalized;
      try {
        normalized = normalizeAndValidateMeshyInput(
          settingsObj,
          'https://fal.media/placeholder/approved-source.glb',
          approvedSource.manifest.sha256,
          deps.extraAllowedArtifactHosts,
        );
      } catch (err) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          err instanceof Error ? err.message : 'Invalid Meshy rigging settings.',
          'Verify height_meters, skeleton_template, and animation_action_id.',
        );
        return;
      }

      const approval = store.issueApproval({
        operatorId: operatorSession.operatorId,
        endpoint: MESHY_RIGGING_ENDPOINT,
        commentatorId: commentatorId as BroadcastSpeakerId,
        inputFingerprint: normalized.inputFingerprint,
        sourceAssetHash: approvedSource.manifest.sha256,
        quotedCostUsd: normalized.estimatedCostUsd,
      });

      res.status(201).json({
        approval,
        sourceManifest: approvedSource.manifest,
        quotedCostUsd: normalized.estimatedCostUsd,
      });
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 6. PAID SUBMISSION: RODIN V2.5 STATIC MESH GENERATION
  // ───────────────────────────────────────────────────────────────────────────
  router.post(
    '/generate',
    auth.requireAuth,
    jsonBodyParser,
    async (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const rate = submitLimiter.consume(operatorSession.operatorId);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        sendError(
          res,
          429,
          'RATE_LIMITED',
          'Submission rate limit exceeded.',
          `Retry in ${rate.retryAfterSec}s.`,
          true,
        );
        return;
      }

      const gate = evaluateEndpointGate(RODIN_V25_ENDPOINT);
      if (!gate.allowed) {
        sendError(
          res,
          gate.status ?? 403,
          gate.code ?? 'GENERATION_DISABLED',
          gate.reason ?? 'Generation disabled.',
          gate.remedy ?? 'Check server environment configuration.',
        );
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const approvalId =
        typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
      if (!approvalId) {
        sendError(
          res,
          400,
          'APPROVAL_REQUIRED',
          'A single-use server-issued approvalId from POST /api/character-lab/approvals is required.',
          'Review the quoted cost and confirm approval before submitting.',
        );
        return;
      }

      if (
        'image_urls' in body ||
        (body.settings &&
          typeof body.settings === 'object' &&
          'image_urls' in (body.settings as Record<string, unknown>))
      ) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Browser-supplied image_urls are rejected. Supply server-owned uploadIds only.',
          'Upload reference images via POST /api/character-lab/upload first.',
        );
        return;
      }

      const commentatorId = String(body.commentatorId ?? '').trim();
      const commentator = getCanonicalCommentator(commentatorId);
      if (!commentator) {
        sendError(
          res,
          400,
          'INVALID_COMMENTATOR_ID',
          `Invalid commentatorId "${commentatorId}".`,
          'Select one of the canonical RPSN commentators.',
        );
        return;
      }

      const uploadIds = Array.isArray(body.uploadIds)
        ? (body.uploadIds as unknown[]).filter(
            (u): u is string => typeof u === 'string' && u.trim().length > 0,
          )
        : [];
      const uploads = store.getUploadsByIds(uploadIds);
      if (
        uploadIds.length === 0 ||
        uploads.length !== uploadIds.length ||
        uploads.some((u) => u.commentatorId !== commentator.id)
      ) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'All uploadIds must be valid server-owned uploads belonging to this commentator.',
          'Re-upload reference images for this commentator.',
        );
        return;
      }

      const settingsObj =
        body.settings && typeof body.settings === 'object'
          ? (body.settings as Record<string, unknown>)
          : {};

      let normalized;
      try {
        normalized = normalizeAndValidateRodinInput(
          settingsObj,
          uploads.map((u) => u.falUrl),
          deps.extraAllowedArtifactHosts,
        );
      } catch (err) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          err instanceof Error ? err.message : 'Invalid Rodin v2.5 settings.',
          'Fix the Rodin input parameters and request a new approval.',
        );
        return;
      }

      const sourceAssetHash = crypto
        .createHash('sha256')
        .update(uploads.map((u) => u.sha256).join(':'))
        .digest('hex');

      const reservation = store.reserveAndCreateJob({
        approvalId,
        operatorId: operatorSession.operatorId,
        endpoint: RODIN_V25_ENDPOINT,
        commentatorId: commentator.id,
        inputFingerprint: normalized.inputFingerprint,
        sourceAssetHash,
        quotedCostUsd: normalized.estimatedCostUsd,
        rodinDailyLimit: getRodinDailyLimit(),
        riggingDailyLimit: getRiggingDailyLimit(),
        dailyBudgetUsd: getDailyBudgetUsd(),
        jobFactory: (now): CharacterLabJobRecord => ({
          id: `job_${crypto.randomBytes(10).toString('hex')}`,
          ownerId: operatorSession.operatorId,
          commentatorId: commentator.id,
          commentatorName: commentator.name,
          endpoint: RODIN_V25_ENDPOINT,
          state: 'SUBMITTING',
          requestId: null,
          statusUrl: null,
          responseUrl: null,
          approvalId,
          parentJobId: null,
          sourceAssetVersion: null,
          sourceAssetHash,
          inputFingerprint: normalized.inputFingerprint,
          input: normalized.input,
          referenceUploads: uploads.map((u) => ({
            uploadId: u.uploadId,
            fileName: u.fileName,
            mimeType: u.mimeType,
            width: u.width,
            height: u.height,
            sizeBytes: u.sizeBytes,
            sha256: u.sha256,
            falUrl: u.falUrl,
          })),
          quotedCostUsd: normalized.estimatedCostUsd,
          reservedCostUsd: normalized.estimatedCostUsd,
          estimatedCostUsd: normalized.estimatedCostUsd,
          pricingVerified: RODIN_V25_PRICING.verified,
          operatorApprovedAt: now,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
          queuePosition: null,
          pollCount: 0,
          nextPollAfter: now + 2000,
          staleDetectedAt: null,
          logs: [],
          auditTrail: [
            {
              timestamp: now,
              operatorId: operatorSession.operatorId,
              action: 'APPROVAL_CONSUMED_AND_RESERVED',
              detail: `Reserved $${normalized.estimatedCostUsd.toFixed(2)} for Rodin v2.5 (${normalized.input.tier}, ${normalized.input.quality_mesh_option}).`,
            },
          ],
          result: null,
          cachedArtifacts: [],
          approvedAssetVersion: null,
          error: null,
        }),
      });

      if (!reservation.ok || !reservation.job) {
        sendError(
          res,
          reservation.httpStatus ?? 400,
          reservation.code ?? 'APPROVAL_INVALID_OR_EXPIRED',
          reservation.message ?? 'Could not reserve paid Rodin job.',
          reservation.remedy ?? 'Inspect Cost Controls and Job Recovery.',
          false,
          reservation.existingJob ? { existingJob: reservation.existingJob } : {},
        );
        return;
      }

      const job = reservation.job;
      const webhookUrl = resolveWebhookUrl();

      try {
        const queued = await rodinAdapter.submitQueue(
          normalized.input,
          webhookUrl ? { webhookUrl } : undefined,
        );
        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = 'IN_QUEUE';
          rec.requestId = queued.request_id;
          rec.statusUrl = queued.status_url ?? null;
          rec.responseUrl = queued.response_url ?? null;
          rec.nextPollAfter = Date.now() + 2500;
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'SUBMITTED_TO_FAL_QUEUE',
            `Enqueued on ${RODIN_V25_ENDPOINT} with request_id=${queued.request_id}.`,
          );
        });
        res.status(202).json({ job: updated ?? job });
      } catch (err) {
        const classified = classifyFalError(err, 'submit');
        const isAmbiguous = classified.code === 'SUBMISSION_AMBIGUOUS';
        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = isAmbiguous ? 'SUBMISSION_UNKNOWN' : 'FAILED';
          rec.error = classified;
          if (!isAmbiguous) {
            rec.completedAt = Date.now();
          }
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            isAmbiguous ? 'SUBMISSION_AMBIGUOUS' : 'SUBMISSION_FAILED',
            classified.message,
          );
        });
        res.status(classified.httpStatus ?? 502).json({
          job: updated ?? job,
          error: classified,
        });
      }
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 7. PAID SUBMISSION: MESHY AUTO-RIGGING (FROM APPROVED IMMUTABLE GLB ONLY)
  // ───────────────────────────────────────────────────────────────────────────
  router.post(
    '/rig',
    auth.requireAuth,
    jsonBodyParser,
    async (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const rate = submitLimiter.consume(operatorSession.operatorId);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        sendError(
          res,
          429,
          'RATE_LIMITED',
          'Submission rate limit exceeded.',
          `Retry in ${rate.retryAfterSec}s.`,
          true,
        );
        return;
      }

      const gate = evaluateEndpointGate(MESHY_RIGGING_ENDPOINT);
      if (!gate.allowed) {
        sendError(
          res,
          gate.status ?? 403,
          gate.code ?? 'RIGGING_DISABLED',
          gate.reason ?? 'Meshy rigging is disabled.',
          gate.remedy ?? 'Check server environment configuration.',
        );
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const approvalId =
        typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
      if (!approvalId) {
        sendError(
          res,
          400,
          'APPROVAL_REQUIRED',
          'A single-use server-issued approvalId from POST /api/character-lab/approvals is required.',
          'Confirm the Meshy rigging cost quote before submitting.',
        );
        return;
      }

      // Strictly forbid arbitrary browser model_url or local paths
      if (
        'model_url' in body ||
        (body.settings &&
          typeof body.settings === 'object' &&
          'model_url' in (body.settings as Record<string, unknown>))
      ) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Browser-supplied model_url is forbidden. Rigging accepts only an approved immutable server sourceAssetVersion.',
          'Select an approved commentator GLB version from the Rigging tab.',
        );
        return;
      }

      const commentatorId = String(body.commentatorId ?? '').trim();
      const commentator = getCanonicalCommentator(commentatorId);
      if (!commentator) {
        sendError(
          res,
          400,
          'INVALID_COMMENTATOR_ID',
          `Invalid commentatorId "${commentatorId}".`,
          'Select a canonical RPSN commentator.',
        );
        return;
      }

      const sourceVersion = Number(body.sourceAssetVersion);
      if (!Number.isInteger(sourceVersion) || sourceVersion < 1) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'sourceAssetVersion must be an approved immutable asset version number.',
          'Approve a Rodin static GLB mesh before rigging.',
        );
        return;
      }

      let approvedSource;
      try {
        approvedSource = assetManager.readApprovedVersionGlb(
          commentator.id,
          sourceVersion,
        );
      } catch (err) {
        sendError(
          res,
          400,
          'INVALID_GLB_FILE',
          err instanceof Error ? err.message : 'Approved source GLB unavailable.',
          'Verify the approved immutable GLB version exists.',
        );
        return;
      }

      const settingsObj =
        body.settings && typeof body.settings === 'object'
          ? (body.settings as Record<string, unknown>)
          : {};

      // Validate Meshy settings & compute fingerprint BEFORE uploading GLB to fal storage
      let preValidated;
      try {
        preValidated = normalizeAndValidateMeshyInput(
          settingsObj,
          'https://fal.media/placeholder/approved-source.glb',
          approvedSource.manifest.sha256,
          deps.extraAllowedArtifactHosts,
        );
      } catch (err) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          err instanceof Error ? err.message : 'Invalid Meshy rigging settings.',
          'Check Meshy rigging parameters and request a fresh approval.',
        );
        return;
      }

      // Reserve quota/budget & consume approval BEFORE touching fal storage or queue
      const reservation = store.reserveAndCreateJob({
        approvalId,
        operatorId: operatorSession.operatorId,
        endpoint: MESHY_RIGGING_ENDPOINT,
        commentatorId: commentator.id,
        inputFingerprint: preValidated.inputFingerprint,
        sourceAssetHash: approvedSource.manifest.sha256,
        quotedCostUsd: preValidated.estimatedCostUsd,
        rodinDailyLimit: getRodinDailyLimit(),
        riggingDailyLimit: getRiggingDailyLimit(),
        dailyBudgetUsd: getDailyBudgetUsd(),
        jobFactory: (now): CharacterLabJobRecord => ({
          id: `rig_${crypto.randomBytes(10).toString('hex')}`,
          ownerId: operatorSession.operatorId,
          commentatorId: commentator.id,
          commentatorName: commentator.name,
          endpoint: MESHY_RIGGING_ENDPOINT,
          state: 'SUBMITTING',
          requestId: null,
          statusUrl: null,
          responseUrl: null,
          approvalId,
          parentJobId: approvedSource.manifest.jobId,
          sourceAssetVersion: sourceVersion,
          sourceAssetHash: approvedSource.manifest.sha256,
          inputFingerprint: preValidated.inputFingerprint,
          input: preValidated.input,
          referenceUploads: [],
          quotedCostUsd: preValidated.estimatedCostUsd,
          reservedCostUsd: preValidated.estimatedCostUsd,
          estimatedCostUsd: preValidated.estimatedCostUsd,
          pricingVerified: MESHY_RIGGING_PRICING.verified,
          operatorApprovedAt: now,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
          queuePosition: null,
          pollCount: 0,
          nextPollAfter: now + 2000,
          staleDetectedAt: null,
          logs: [],
          auditTrail: [
            {
              timestamp: now,
              operatorId: operatorSession.operatorId,
              action: 'RIG_APPROVAL_CONSUMED_AND_RESERVED',
              detail: `Reserved $${preValidated.estimatedCostUsd.toFixed(2)} for Meshy rigging of ${commentator.id} v${sourceVersion} (sha256=${approvedSource.manifest.sha256.slice(0, 12)}).`,
            },
          ],
          result: null,
          cachedArtifacts: [],
          approvedAssetVersion: null,
          error: null,
        }),
      });

      if (!reservation.ok || !reservation.job) {
        sendError(
          res,
          reservation.httpStatus ?? 400,
          reservation.code ?? 'APPROVAL_INVALID_OR_EXPIRED',
          reservation.message ?? 'Could not reserve Meshy rigging job.',
          reservation.remedy ?? 'Inspect Cost Controls and Job Recovery.',
          false,
          reservation.existingJob ? { existingJob: reservation.existingJob } : {},
        );
        return;
      }

      const job = reservation.job;

      // Upload immutable approved GLB to fal storage
      let uploadedModelUrl: string;
      try {
        uploadedModelUrl = await meshyAdapter.uploadModelGlb(
          approvedSource.buffer,
          `${commentator.id}_v${sourceVersion}.glb`,
        );
      } catch (err) {
        const classified = classifyFalError(err, 'upload');
        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = 'FAILED';
          rec.completedAt = Date.now();
          rec.error = classified;
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'RIG_UPLOAD_FAILED',
            `Upload of approved GLB failed before queue submission; approved source v${sourceVersion} remains untouched.`,
          );
        });
        res.status(classified.httpStatus ?? 502).json({
          job: updated ?? job,
          error: classified,
        });
        return;
      }

      const finalInput = {
        ...preValidated.input,
        model_url: uploadedModelUrl,
      };
      const webhookUrl = resolveWebhookUrl();

      try {
        const queued = await meshyAdapter.submitQueue(
          finalInput,
          webhookUrl ? { webhookUrl } : undefined,
        );
        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = 'IN_QUEUE';
          rec.input = finalInput;
          rec.requestId = queued.request_id;
          rec.statusUrl = queued.status_url ?? null;
          rec.responseUrl = queued.response_url ?? null;
          rec.nextPollAfter = Date.now() + 2500;
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'SUBMITTED_TO_FAL_QUEUE',
            `Enqueued on ${MESHY_RIGGING_ENDPOINT} with request_id=${queued.request_id}.`,
          );
        });
        res.status(202).json({ job: updated ?? job });
      } catch (err) {
        const classified = classifyFalError(err, 'submit');
        const isAmbiguous = classified.code === 'SUBMISSION_AMBIGUOUS';
        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = isAmbiguous ? 'SUBMISSION_UNKNOWN' : 'FAILED';
          rec.input = finalInput;
          rec.error = classified;
          if (!isAmbiguous) {
            rec.completedAt = Date.now();
          }
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            isAmbiguous ? 'SUBMISSION_AMBIGUOUS' : 'SUBMISSION_FAILED',
            `${classified.message} (Approved source v${sourceVersion} remains intact.)`,
          );
        });
        res.status(classified.httpStatus ?? 502).json({
          job: updated ?? job,
          error: classified,
        });
      }
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 8. JOB LISTING, BOUNDED POLLING, RESULT FETCH & RECONCILIATION
  // ───────────────────────────────────────────────────────────────────────────
  router.get('/jobs', auth.requireAuth, (_req: Request, res: Response) => {
    res.json({ jobs: store.listJobs(100) });
  });

  router.get(
    '/jobs/:id',
    auth.requireAuth,
    async (req: Request, res: Response) => {
      let job = store.getJob(req.params.id);
      if (!job) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Job "${req.params.id}" not found.`,
          'Refresh the jobs list.',
        );
        return;
      }

      const now = Date.now();

      // Stale job detection for long-running unresolved jobs
      if (
        isActiveUnresolvedState(job.state) &&
        !job.staleDetectedAt &&
        now - job.createdAt > STALE_JOB_THRESHOLD_MS
      ) {
        const marked = store.updateJobMonotonic(job.id, (rec) => {
          rec.staleDetectedAt = now;
          appendJobAudit(
            rec,
            'system_watchdog',
            'STALE_JOB_DETECTED',
            'Job exceeded 15 minutes without reaching a terminal state. Inspect fal dashboard or reconcile manually.',
          );
        });
        if (marked) job = marked;
      }

      const forcePoll = req.query.poll === '1' || req.query.poll === 'true';
      const shouldPoll =
        Boolean(job.requestId) &&
        (job.state === 'IN_QUEUE' || job.state === 'IN_PROGRESS') &&
        (forcePoll || now >= job.nextPollAfter);

      if (shouldPoll && job.requestId) {
        const isMeshy = job.endpoint === MESHY_RIGGING_ENDPOINT;
        try {
          const status = isMeshy
            ? await meshyAdapter.getQueueStatus(job.requestId)
            : await rodinAdapter.getQueueStatus(job.requestId);

          // Check explicit error / error_type EVEN WHEN status === 'COMPLETED'
          if (status.error || status.error_type) {
            const errMsg = redactSecrets(
              `${status.error_type ? `[${status.error_type}] ` : ''}${status.error ?? 'fal completed with error'}`,
            );
            const failed = store.updateJobMonotonic(job.id, (rec) => {
              rec.state = 'FAILED';
              rec.completedAt = Date.now();
              rec.logs = parseJobLogs(status.logs);
              rec.error = {
                code: 'FAL_GENERATION_FAILED',
                message: errMsg,
                remedy:
                  'Inspect the fal error message; existing approved assets remain intact.',
                retryable: false,
              };
              appendJobAudit(rec, 'system_poll', 'COMPLETED_WITH_ERROR', errMsg);
            });
            res.json({ job: failed ?? job });
            return;
          }

          if (status.status === 'COMPLETED') {
            const resultPayload = isMeshy
              ? await meshyAdapter.getQueueResult(job.requestId)
              : await rodinAdapter.getQueueResult(job.requestId);
            const completed = await finalizeCompletedJob(
              job,
              resultPayload.data,
              'poll',
            );
            res.json({ job: completed });
            return;
          }

          const nextPollCount = job.pollCount + 1;
          const delayMs = computeNextPollDelayMs(nextPollCount);
          const progressed = store.updateJobMonotonic(job.id, (rec) => {
            rec.state =
              status.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'IN_QUEUE';
            rec.queuePosition =
              typeof status.queue_position === 'number'
                ? status.queue_position
                : null;
            rec.logs = parseJobLogs(status.logs);
            rec.pollCount = nextPollCount;
            rec.nextPollAfter = Date.now() + delayMs;
          });
          res.json({ job: progressed ?? job });
          return;
        } catch (err) {
          const classified = classifyFalError(err, 'poll');
          const nextPollCount = job.pollCount + 1;
          const updated = store.updateJobMonotonic(job.id, (rec) => {
            rec.pollCount = nextPollCount;
            rec.nextPollAfter = Date.now() + computeNextPollDelayMs(nextPollCount);
            if (!classified.retryable) {
              rec.error = classified;
            }
          });
          res.json({ job: updated ?? job, pollWarning: classified });
          return;
        }
      }

      res.json({ job });
    },
  );

  router.get(
    '/jobs/:id/result',
    auth.requireAuth,
    async (req: Request, res: Response) => {
      const job = store.getJob(req.params.id);
      if (!job) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Job "${req.params.id}" not found.`,
          'Refresh jobs.',
        );
        return;
      }
      if (job.result) {
        res.json({ job, result: job.result });
        return;
      }
      if (!job.requestId) {
        sendError(
          res,
          409,
          'SUBMISSION_AMBIGUOUS',
          'Job has no verified fal request_id yet.',
          'Reconcile the request_id in Job Recovery before fetching results.',
        );
        return;
      }

      try {
        const isMeshy = job.endpoint === MESHY_RIGGING_ENDPOINT;
        const resultPayload = isMeshy
          ? await meshyAdapter.getQueueResult(job.requestId)
          : await rodinAdapter.getQueueResult(job.requestId);
        const completed = await finalizeCompletedJob(
          job,
          resultPayload.data,
          'poll',
        );
        res.json({ job: completed, result: completed.result });
      } catch (err) {
        const classified = classifyFalError(err, 'result');
        sendError(
          res,
          classified.httpStatus ?? 502,
          classified.code,
          classified.message,
          classified.remedy,
          classified.retryable,
        );
      }
    },
  );

  /**
   * Manual reconciliation for SUBMISSION_UNKNOWN jobs:
   * - `attach_request_id`: validates request_id format AND verifies existence via fal status()
   *   BEFORE attaching to the job.
   * - `confirm_not_enqueued`: requires operator note and records an immutable audit trail entry.
   */
  router.post(
    '/jobs/:id/reconcile',
    auth.requireAuth,
    jsonBodyParser,
    async (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const job = store.getJob(req.params.id);
      if (!job) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Job "${req.params.id}" not found.`,
          'Refresh jobs.',
        );
        return;
      }

      if (job.state !== 'SUBMISSION_UNKNOWN') {
        sendError(
          res,
          409,
          'INVALID_INPUT_SCHEMA',
          `Only SUBMISSION_UNKNOWN jobs can be reconciled (current state: ${job.state}).`,
          'Poll or inspect the job normally.',
        );
        return;
      }

      const body = (req.body ?? {}) as {
        action?: string;
        requestId?: string;
        reason?: string;
      };

      if (body.action === 'attach_request_id') {
        const candidateId = (body.requestId ?? '').trim();
        if (!/^[a-zA-Z0-9_-]{8,128}$/.test(candidateId)) {
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            'Invalid request_id format. Expected 8-128 alphanumeric/hyphen/underscore characters.',
            'Copy the exact request_id from your fal dashboard.',
          );
          return;
        }

        // Verify request_id against fal BEFORE attaching
        const isMeshy = job.endpoint === MESHY_RIGGING_ENDPOINT;
        let status;
        try {
          status = isMeshy
            ? await meshyAdapter.getQueueStatus(candidateId)
            : await rodinAdapter.getQueueStatus(candidateId);
        } catch (err) {
          const classified = classifyFalError(err, 'poll');
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            `Could not verify request_id "${candidateId}" with fal: ${classified.message}`,
            'Double-check the exact request_id and endpoint in your fal dashboard before attaching.',
          );
          return;
        }

        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.requestId = candidateId;
          rec.state =
            status.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'IN_QUEUE';
          rec.error = null;
          rec.nextPollAfter = Date.now();
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'RECONCILE_VERIFIED_REQUEST_ID',
            `Verified request_id=${candidateId} against fal (status=${status.status}) and attached to job.`,
          );
        });

        if (status.status === 'COMPLETED' && updated) {
          if (status.error || status.error_type) {
            const failed = store.updateJobMonotonic(updated.id, (rec) => {
              rec.state = 'FAILED';
              rec.completedAt = Date.now();
              rec.error = {
                code: 'FAL_GENERATION_FAILED',
                message: redactSecrets(
                  String(status.error ?? status.error_type ?? 'fal job failed'),
                ),
                remedy: 'Review fal error details.',
                retryable: false,
              };
            });
            res.json({ job: failed ?? updated });
            return;
          }
          const resultPayload = isMeshy
            ? await meshyAdapter.getQueueResult(candidateId)
            : await rodinAdapter.getQueueResult(candidateId);
          const completed = await finalizeCompletedJob(
            updated,
            resultPayload.data,
            'poll',
          );
          res.json({ job: completed });
          return;
        }

        res.json({ job: updated ?? job });
        return;
      }

      if (body.action === 'confirm_not_enqueued') {
        const reason = String(body.reason ?? '').trim();
        if (reason.length < 8) {
          sendError(
            res,
            400,
            'INVALID_INPUT_SCHEMA',
            'Provide a brief audit note (at least 8 characters) confirming fal dashboard verification.',
            'Example: "Verified fal dashboard queue history — no request created."',
          );
          return;
        }

        const updated = store.updateJobMonotonic(job.id, (rec) => {
          rec.state = 'CANCELLED';
          rec.completedAt = Date.now();
          rec.reservedCostUsd = 0;
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'RECONCILE_CONFIRMED_NOT_ENQUEUED',
            `Operator confirmed request was not enqueued on fal: ${reason.slice(0, 240)}`,
          );
        });
        res.json({ job: updated ?? job });
        return;
      }

      sendError(
        res,
        400,
        'INVALID_INPUT_SCHEMA',
        'action must be "attach_request_id" or "confirm_not_enqueued".',
        'Use Job Recovery controls.',
      );
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 9. PRIVATE CANDIDATE ARTIFACT STREAMING
  // ───────────────────────────────────────────────────────────────────────────
  router.get(
    '/jobs/:id/artifact',
    auth.requireAuth,
    async (req: Request, res: Response) => {
      const job = store.getJob(req.params.id);
      if (!job) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Job "${req.params.id}" not found.`,
          'Refresh jobs.',
        );
        return;
      }

      const requestedKind =
        typeof req.query.kind === 'string'
          ? (req.query.kind as LocalCachedArtifact['kind'])
          : undefined;
      const requestedUrl =
        typeof req.query.url === 'string' ? req.query.url.trim() : undefined;

      // 1. Prefer durable private local cache
      const candidateCached = requestedKind
        ? job.cachedArtifacts.find((a) => a.kind === requestedKind)
        : requestedUrl
          ? job.cachedArtifacts.find((a) => a.sourceUrl === requestedUrl)
          : job.cachedArtifacts.find(
              (a) =>
                a.kind === 'animation_glb' ||
                a.kind === 'rigged_glb' ||
                a.kind === 'model_glb',
            );

      if (candidateCached) {
        const disk = assetManager.readPrivateCachedArtifact(
          job.id,
          candidateCached.fileName,
        );
        if (disk) {
          res.setHeader('Content-Type', candidateCached.contentType);
          res.setHeader('Content-Length', String(disk.buffer.length));
          res.send(disk.buffer);
          return;
        }
      }

      // 2. Fallback: validate URL belongs strictly to this job's result artifacts
      const allowedJobUrls = new Set<string>();
      if (job.result?.modelMesh?.url) allowedJobUrls.add(job.result.modelMesh.url);
      for (const m of job.result?.modelMeshes ?? []) {
        if (m.url) allowedJobUrls.add(m.url);
      }
      for (const t of job.result?.textures ?? []) {
        if (t.url) allowedJobUrls.add(t.url);
      }
      if (job.result?.riggedCharacterGlb?.url) {
        allowedJobUrls.add(job.result.riggedCharacterGlb.url);
      }
      if (job.result?.riggedCharacterFbx?.url) {
        allowedJobUrls.add(job.result.riggedCharacterFbx.url);
      }
      if (job.result?.animationGlb?.url) {
        allowedJobUrls.add(job.result.animationGlb.url);
      }
      if (job.result?.animationFbx?.url) {
        allowedJobUrls.add(job.result.animationFbx.url);
      }
      if (job.result?.basicAnimations?.walking_glb?.url) {
        allowedJobUrls.add(job.result.basicAnimations.walking_glb.url);
      }
      if (job.result?.basicAnimations?.running_glb?.url) {
        allowedJobUrls.add(job.result.basicAnimations.running_glb.url);
      }

      const targetUrl =
        requestedUrl ??
        job.result?.animationGlb?.url ??
        job.result?.riggedCharacterGlb?.url ??
        job.result?.modelMesh?.url;

      if (!targetUrl || !allowedJobUrls.has(targetUrl)) {
        sendError(
          res,
          403,
          'UNSAFE_URL_OR_REDIRECT',
          'Requested artifact URL is not associated with this completed job.',
          'Load artifacts only from the inspected job output list.',
        );
        return;
      }

      try {
        const downloaded = await assetManager.downloadValidatedArtifact(
          targetUrl,
          targetUrl.endsWith('.fbx')
            ? MAX_AUX_ARTIFACT_BYTES
            : MAX_GLB_ARTIFACT_BYTES,
        );
        res.setHeader('Content-Type', downloaded.contentType);
        res.setHeader('Content-Length', String(downloaded.buffer.length));
        res.send(downloaded.buffer);
      } catch (err) {
        if (err instanceof TransferSecurityError) {
          sendError(
            res,
            err.httpStatus,
            err.code,
            err.message,
            'Check fal result URL retention and security allowlist.',
          );
          return;
        }
        sendError(
          res,
          502,
          'EXPIRED_RESULT_URL',
          err instanceof Error ? err.message : 'Artifact fetch failed.',
          'Refresh job status or inspect private cache.',
        );
      }
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 10. IMMUTABLE ASSET APPROVAL, ACTIVATION & ROLLBACK
  // ───────────────────────────────────────────────────────────────────────────
  router.post(
    '/jobs/:id/approve-asset',
    auth.requireAuth,
    jsonBodyParser,
    async (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const job = store.getJob(req.params.id);
      if (!job) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Job "${req.params.id}" not found.`,
          'Refresh jobs.',
        );
        return;
      }

      if (job.state !== 'COMPLETED') {
        sendError(
          res,
          409,
          'INVALID_INPUT_SCHEMA',
          `Only COMPLETED jobs can be approved into immutable asset storage (current state: ${job.state}).`,
          'Wait for job completion before approving.',
        );
        return;
      }

      const body = (req.body ?? {}) as {
        artifactKind?: LocalCachedArtifact['kind'];
        activateImmediately?: boolean;
      };

      try {
        const approved = await assetManager.approveJobArtifactAsImmutableVersion({
          job,
          artifactKind: body.artifactKind,
          approvedBy: operatorSession.operatorId,
          activateImmediately: Boolean(body.activateImmediately),
        });

        const updatedJob = store.updateJobMonotonic(job.id, (rec) => {
          rec.approvedAssetVersion = approved.manifest.assetVersion;
          appendJobAudit(
            rec,
            operatorSession.operatorId,
            'APPROVED_IMMUTABLE_VERSION',
            `Created immutable v${approved.manifest.assetVersion} (${approved.manifest.classification})${body.activateImmediately ? ' and activated pointer.' : '.'}`,
          );
        });

        res.status(201).json({
          manifest: approved.manifest,
          pointer: approved.pointer,
          inspection: approved.inspection,
          job: updatedJob ?? job,
        });
      } catch (err) {
        if (err instanceof TransferSecurityError) {
          sendError(
            res,
            err.httpStatus,
            err.code,
            err.message,
            'Verify the artifact download URL and size limits.',
          );
          return;
        }
        sendError(
          res,
          400,
          'INVALID_GLB_FILE',
          err instanceof Error ? err.message : 'Asset approval failed.',
          'Inspect GLB validation errors and performance budget diagnostics before approving.',
        );
      }
    },
  );

  router.post(
    '/assets/:commentatorId/activate',
    auth.requireAuth,
    jsonBodyParser,
    (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const commentatorId = req.params.commentatorId;
      if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
        sendError(
          res,
          400,
          'INVALID_COMMENTATOR_ID',
          `Invalid commentatorId "${commentatorId}".`,
          'Select a canonical RPSN commentator.',
        );
        return;
      }

      const version = Number((req.body ?? {}).version);
      if (!Number.isInteger(version) || version < 1) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Provide a valid positive integer version number to activate.',
          'Choose a version from Asset Versions.',
        );
        return;
      }

      try {
        const pointer = assetManager.activateVersion(
          commentatorId as BroadcastSpeakerId,
          version,
          operatorSession.operatorId,
        );
        res.json({ pointer });
      } catch (err) {
        sendError(
          res,
          404,
          'ASSET_SAVE_FAILED',
          err instanceof Error ? err.message : 'Activation failed.',
          'Verify the target version exists.',
        );
      }
    },
  );

  router.post(
    '/assets/:commentatorId/rollback',
    auth.requireAuth,
    jsonBodyParser,
    (req: Request, res: Response) => {
      const { operatorSession } = req as AuthedRequest;
      const commentatorId = req.params.commentatorId as BroadcastSpeakerId;
      if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
        sendError(
          res,
          400,
          'INVALID_COMMENTATOR_ID',
          `Invalid commentatorId "${commentatorId}".`,
          'Select a canonical RPSN commentator.',
        );
        return;
      }

      const currentPointer = assetManager.getActivePointer(commentatorId);
      const requestedTarget = (req.body ?? {}).targetVersion;
      const targetVersion =
        requestedTarget !== undefined
          ? Number(requestedTarget)
          : currentPointer?.previousVersion;

      if (!Number.isInteger(targetVersion) || (targetVersion as number) < 1) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'No previous version recorded for automatic rollback; supply an explicit targetVersion.',
          'Pick a prior immutable version from Asset Versions.',
        );
        return;
      }

      try {
        const pointer = assetManager.activateVersion(
          commentatorId,
          targetVersion as number,
          operatorSession.operatorId,
        );
        res.json({ pointer });
      } catch (err) {
        sendError(
          res,
          404,
          'ASSET_SAVE_FAILED',
          err instanceof Error ? err.message : 'Rollback failed.',
          'Verify the target immutable version exists on disk.',
        );
      }
    },
  );

  router.get(
    '/assets/:commentatorId/versions/:version/manifest',
    auth.requireAuth,
    (req: Request, res: Response) => {
      const commentatorId = req.params.commentatorId as BroadcastSpeakerId;
      const version = Number(req.params.version);
      if (
        !CANONICAL_COMMENTATOR_IDS.has(commentatorId) ||
        !Number.isInteger(version) ||
        version < 1
      ) {
        sendError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Invalid commentatorId or version.',
          'Provide a valid commentator and positive version integer.',
        );
        return;
      }
      const manifest = assetManager.readVersionManifest(commentatorId, version);
      if (!manifest) {
        sendError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Manifest for ${commentatorId} v${version} not found.`,
          'Inspect Asset Versions list.',
        );
        return;
      }
      res.json({ manifest });
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 11. OPERATOR DIAGNOSTICS (REDACTED — ZERO SECRETS)
  // ───────────────────────────────────────────────────────────────────────────
  router.get('/diagnostics', auth.requireAuth, (_req: Request, res: Response) => {
    const summary = store.getDailySpendingSummary();
    const recentJobs = store.listJobs(25);
    const recentAuditEvents = recentJobs
      .flatMap((j) =>
        j.auditTrail.map((a) => ({
          jobId: j.id,
          endpoint: j.endpoint,
          commentatorId: j.commentatorId,
          ...a,
          detail: redactSecrets(a.detail),
        })),
      )
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 40);

    res.json({
      environmentMode: auth.isProductionMode() ? 'production' : 'development',
      nodeVersion: process.version,
      storageBackend: store.backendKind,
      storageDurable: getStorageDurable(),
      storeHealthy: store.isHealthy(),
      storeError: store.getStoreError(),
      activeSessionCount: auth.getActiveSessionCount(),
      falKeyConfigured: Boolean(getFalKey()?.trim()),
      webhookConfigured: Boolean(resolveWebhookUrl()),
      envRodinEnabled: getEnvRodinEnabled(),
      envRiggingEnabled: getEnvRiggingEnabled(),
      uiDisarmed: store.getUiDisarmed(),
      liveImportedCommentatorsEnabled: getLiveImportedCommentatorsEnabled(),
      dailySpending: summary,
      limits: {
        rodinDailyLimit: getRodinDailyLimit(),
        riggingDailyLimit: getRiggingDailyLimit(),
        dailyBudgetUsd: getDailyBudgetUsd(),
        maxGlbBytes: MAX_GLB_ARTIFACT_BYTES,
      },
      sdkRetryPolicyNote: SDK_RETRY_POLICY_NOTE,
      recentAuditEvents,
    });
  });

  return {
    router,
    assetManager,
    store,
    auth,
    getLiveImportedCommentatorsEnabled,
  };
}

export function createCharacterLabRouter(
  deps: CharacterLabRouterDeps = {},
): Router {
  return createCharacterLabRuntime(deps).router;
}
