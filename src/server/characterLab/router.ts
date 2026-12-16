import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import {
  CANONICAL_COMMENTATOR_IDS,
  CANONICAL_COMMENTATORS,
  CHARACTER_LAB_APPROVAL_TOKEN,
  FAL_RIGGING_CANDIDATE_ENDPOINT,
  getCanonicalCommentator,
  RODIN_MATERIALS,
  RODIN_QUALITY_MESH_OPTIONS,
  RODIN_TIERS,
  RODIN_V25_ENDPOINT,
  type CharacterLabConfigResponse,
  type CharacterLabErrorCode,
  type CharacterLabJobRecord,
} from '../../shared/characterLabTypes.ts';
import type { BroadcastSpeakerId } from '../../types/league.ts';
import {
  createRouterDeps,
  type CharacterLabAssetManagerAdapter,
} from './routerDeps.ts';
import {
  ImageValidationError,
  MAX_MULTIPART_BODY_BYTES,
  parseMultipartFormData,
  validateReferenceImageBuffer,
} from './imageValidator.ts';
import { computeRodinInputFingerprint } from './jobStore.ts';
import {
  classifyFalSubmissionError,
  normalizeQueueLogs,
  RODIN_V25_PRICING,
  RodinSchemaValidationError,
  validateRodinV25Input,
} from './rodinService.ts';
import {
  assertSafeFalArtifactUrl,
  redactSecrets,
  SlidingWindowRateLimiter,
} from './security.ts';
import type { OperatorSession } from './auth.ts';

function getOperatorSession(req: Request): OperatorSession {
  return (req as Request & { operatorSession: OperatorSession }).operatorSession;
}

function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function sendLabError(
  res: Response,
  httpStatus: number,
  code: CharacterLabErrorCode,
  message: string,
  remedy: string,
  retryable = false,
): void {
  res.status(httpStatus).json({
    error: {
      code,
      message: redactSecrets(message),
      remedy: redactSecrets(remedy),
      retryable,
    },
  });
}

export function createCharacterLabRouter(
  customDeps?: Partial<CharacterLabAssetManagerAdapter>,
): Router {
  const deps = createRouterDeps(customDeps);
  const router = express.Router();

  const authRateLimiter = new SlidingWindowRateLimiter(12, 5 * 60_000);
  const uploadRateLimiter = new SlidingWindowRateLimiter(30, 5 * 60_000);
  const generateRateLimiter = new SlidingWindowRateLimiter(8, 5 * 60_000);
  const pollRateLimiter = new SlidingWindowRateLimiter(120, 60_000);
  const lastStatusPollAt = new Map<string, number>();

  // Prevent browser caching of authenticated Character Lab responses
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  const jsonSmall = express.json({ limit: '64kb' });

  // ---------------------------------------------------------------------------
  // AUTHENTICATION & BOOTSTRAP ROUTES
  // ---------------------------------------------------------------------------
  router.get('/auth/status', (req, res) => {
    const session = deps.auth.verifyBearerHeader(req.headers.authorization);
    res.json({
      authenticated: Boolean(session),
      operatorId: session?.operatorId ?? null,
      expiresAt: session?.expiresAt ?? null,
      requiresBootstrapClaim: deps.auth.requiresBootstrapClaim(),
      envPasscodeConfigured: deps.auth.isEnvPasscodeConfigured(),
    });
  });

  router.post('/auth/claim', jsonSmall, (req, res) => {
    const rl = authRateLimiter.consume(`claim:${getClientIp(req)}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      sendLabError(
        res,
        429,
        'RATE_LIMITED',
        `Too many authentication attempts. Try again in ${rl.retryAfterSec}s.`,
        'Wait before retrying operator claim.',
      );
      return;
    }

    try {
      const { operatorId, passcode } = (req.body ?? {}) as {
        operatorId?: unknown;
        passcode?: unknown;
      };
      const issued = deps.auth.claimBootstrapOperator(operatorId, passcode);
      res.status(201).json({
        token: issued.token,
        operatorId: issued.session.operatorId,
        expiresAt: issued.session.expiresAt,
      });
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 400;
      const code =
        ((err as { code?: CharacterLabErrorCode })?.code) ?? 'UNAUTHORIZED';
      sendLabError(
        res,
        status,
        code,
        err instanceof Error ? err.message : 'Operator bootstrap claim failed.',
        'Use /api/character-lab/auth/login if an operator passcode has already been claimed or configured.',
      );
    }
  });

  router.post('/auth/login', jsonSmall, (req, res) => {
    const rl = authRateLimiter.consume(`login:${getClientIp(req)}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      sendLabError(
        res,
        429,
        'RATE_LIMITED',
        `Too many sign-in attempts. Try again in ${rl.retryAfterSec}s.`,
        'Wait before retrying operator sign-in.',
      );
      return;
    }

    try {
      const { operatorId, passcode } = (req.body ?? {}) as {
        operatorId?: unknown;
        passcode?: unknown;
      };
      const issued = deps.auth.login(operatorId, passcode);
      res.json({
        token: issued.token,
        operatorId: issued.session.operatorId,
        expiresAt: issued.session.expiresAt,
      });
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 401;
      sendLabError(
        res,
        status,
        'UNAUTHORIZED',
        err instanceof Error ? err.message : 'Invalid operator credentials.',
        'Enter the configured CHARACTER_LAB_PASSCODE or claimed bootstrap passcode.',
      );
    }
  });

  router.post('/auth/logout', (req, res) => {
    deps.auth.revokeBearerHeader(req.headers.authorization);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // ALL ROUTES BELOW REQUIRE AUTHENTICATED OPERATOR SESSION
  // ---------------------------------------------------------------------------
  router.use(deps.auth.requireAuth);

  // GET /api/character-lab/config
  router.get('/config', (_req, res) => {
    const falKeyConfigured = deps.fal.isConfigured();
    const generationMasterEnabled = deps.jobStore.isMasterEnabled();
    const dailyLimit = deps.jobStore.getDailyLimit();
    const dailyUsedToday = deps.jobStore.getDailyUsedCount();
    const dailyRemaining = Math.max(0, dailyLimit - dailyUsedToday);

    let disabledReason: string | null = null;
    if (!falKeyConfigured) {
      disabledReason =
        'FAL_KEY is not configured on the server. Add FAL_KEY in server environment secrets to enable uploads and generation.';
    } else if (dailyLimit <= 0) {
      disabledReason =
        'Daily generation limit (CHARACTER_LAB_DAILY_LIMIT) is set to 0.';
    } else if (dailyRemaining <= 0) {
      disabledReason = `Daily generation limit reached (${dailyUsedToday}/${dailyLimit} used today UTC).`;
    } else if (!generationMasterEnabled) {
      disabledReason =
        'Paid generation master switch is disabled by default for cost protection. Arm the master switch in Cost Controls before approving a generation.';
    }

    const payload: CharacterLabConfigResponse = {
      endpoint: RODIN_V25_ENDPOINT,
      riggingCandidateEndpoint: FAL_RIGGING_CANDIDATE_ENDPOINT,
      falKeyConfigured,
      generationMasterEnabled,
      canGenerate:
        falKeyConfigured &&
        generationMasterEnabled &&
        dailyLimit > 0 &&
        dailyRemaining > 0,
      disabledReason,
      dailyLimit,
      dailyUsedToday,
      dailyRemaining,
      pricing: RODIN_V25_PRICING,
      commentators: [...CANONICAL_COMMENTATORS],
      tiers: RODIN_TIERS,
      materials: RODIN_MATERIALS,
      qualityMeshOptions: RODIN_QUALITY_MESH_OPTIONS,
      existingManifests: deps.assetManager.readExistingManifests(),
    };
    res.json(payload);
  });

  // POST /api/character-lab/config/cost-controls
  router.post('/config/cost-controls', jsonSmall, (req, res) => {
    const { generationMasterEnabled } = (req.body ?? {}) as {
      generationMasterEnabled?: unknown;
    };
    if (typeof generationMasterEnabled !== 'boolean') {
      sendLabError(
        res,
        400,
        'INVALID_INPUT_SCHEMA',
        '"generationMasterEnabled" must be a boolean.',
        'Toggle the Cost Controls switch to arm or disarm paid generation.',
      );
      return;
    }
    deps.jobStore.setMasterEnabled(generationMasterEnabled);
    res.json({
      generationMasterEnabled: deps.jobStore.isMasterEnabled(),
    });
  });

  // POST /api/character-lab/upload
  router.post(
    '/upload',
    express.raw({
      type: (req) =>
        Boolean(
          req.headers['content-type']
            ?.toLowerCase()
            .includes('multipart/form-data'),
        ),
      limit: MAX_MULTIPART_BODY_BYTES,
    }),
    async (req, res) => {
      const session = getOperatorSession(req);
      const rl = uploadRateLimiter.consume(`upload:${session.operatorId}`);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        sendLabError(
          res,
          429,
          'RATE_LIMITED',
          `Upload rate limit reached. Retry in ${rl.retryAfterSec}s.`,
          'Wait before uploading more reference images.',
        );
        return;
      }

      if (!deps.fal.isConfigured()) {
        sendLabError(
          res,
          503,
          'MISSING_FAL_KEY',
          'FAL_KEY is not configured on the server; fal storage uploads are disabled.',
          'Configure FAL_KEY in server environment variables and restart.',
        );
        return;
      }

      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          throw new ImageValidationError(
            'INVALID_IMAGE_FILE',
            'Expected multipart/form-data image payload.',
            'Select a PNG, JPEG, or WebP reference image up to 12 MB.',
          );
        }

        const parsed = parseMultipartFormData(
          req.body,
          req.headers['content-type'],
        );
        const commentatorId = (parsed.fields.commentatorId ?? '').trim();
        if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
          sendLabError(
            res,
            400,
            'INVALID_COMMENTATOR_ID',
            `Invalid commentatorId "${commentatorId}".`,
            'Select one of the canonical RPSN commentators from the registry.',
          );
          return;
        }

        if (!parsed.file) {
          throw new ImageValidationError(
            'INVALID_IMAGE_FILE',
            'No image file was attached to the upload request.',
            'Choose a PNG, JPEG, or WebP file to upload.',
          );
        }

        const validated = validateReferenceImageBuffer(
          parsed.file.buffer,
          parsed.file.mimeType,
        );

        const falUrl = await deps.fal.uploadStorageFile(
          parsed.file.buffer,
          validated.mimeType,
          parsed.file.fileName,
        );

        assertSafeFalArtifactUrl(falUrl, deps.extraAllowedHosts);

        const record = deps.jobStore.recordUpload(session.operatorId, {
          uploadId: `upl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          commentatorId: commentatorId as BroadcastSpeakerId,
          fileName: parsed.file.fileName,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
          width: validated.width,
          height: validated.height,
          sha256: validated.sha256,
          falUrl,
          uploadedAt: Date.now(),
          warnings: validated.warnings,
        });

        res.status(201).json({ upload: record });
      } catch (err) {
        if (err instanceof ImageValidationError) {
          sendLabError(res, err.httpStatus, err.code, err.message, err.remedy);
          return;
        }
        const classified = classifyFalSubmissionError(err);
        sendLabError(
          res,
          classified.jobError.httpStatus ?? 502,
          classified.jobError.code,
          classified.jobError.message,
          classified.jobError.remedy,
        );
      }
    },
  );

  // POST /api/character-lab/generate
  const generateHttpBurstLimiter = new SlidingWindowRateLimiter(45, 60_000);
  router.post('/generate', jsonSmall, async (req, res) => {
    const session = getOperatorSession(req);
    const burst = generateHttpBurstLimiter.consume(`genhttp:${session.operatorId}`);
    if (!burst.allowed) {
      res.setHeader('Retry-After', String(burst.retryAfterSec));
      sendLabError(
        res,
        429,
        'RATE_LIMITED',
        `Too many generation requests. Wait ${burst.retryAfterSec}s.`,
        'Pause before submitting more requests.',
      );
      return;
    }

    if (!deps.fal.isConfigured()) {
      sendLabError(
        res,
        503,
        'MISSING_FAL_KEY',
        'FAL_KEY is missing on the server. Paid 3D generation is disabled.',
        'Configure FAL_KEY in server environment variables.',
      );
      return;
    }

    if (!deps.jobStore.isMasterEnabled()) {
      sendLabError(
        res,
        403,
        'GENERATION_DISABLED',
        'Paid generation master switch is currently disabled.',
        'Explicitly arm paid generation in Character Lab Cost Controls before submitting.',
      );
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const commentatorId =
      typeof body.commentatorId === 'string' ? body.commentatorId.trim() : '';
    const commentator = getCanonicalCommentator(commentatorId);
    if (!commentator) {
      sendLabError(
        res,
        400,
        'INVALID_COMMENTATOR_ID',
        `Invalid commentatorId "${commentatorId}".`,
        'Select a canonical commentator from the project registry.',
      );
      return;
    }

    if (
      body.operatorApprovedPaidGeneration !== true ||
      body.approvalToken !== CHARACTER_LAB_APPROVAL_TOKEN
    ) {
      sendLabError(
        res,
        400,
        'APPROVAL_REQUIRED',
        'Explicit operator confirmation is required before every paid Rodin v2.5 generation.',
        'Review settings and cost estimate, check the paid generation confirmation box, and click Approve Paid Generation.',
      );
      return;
    }

    let validatedInput;
    try {
      validatedInput = validateRodinV25Input(
        body.input,
        deps.extraAllowedHosts,
      );
    } catch (err) {
      if (err instanceof RodinSchemaValidationError) {
        sendLabError(res, 400, 'INVALID_INPUT_SCHEMA', err.message, err.remedy);
        return;
      }
      sendLabError(
        res,
        400,
        'INVALID_INPUT_SCHEMA',
        err instanceof Error ? err.message : 'Invalid Rodin v2.5 input payload.',
        'Check all generation parameters against the Rodin v2.5 specification.',
      );
      return;
    }

    const dailyLimit = deps.jobStore.getDailyLimit();
    const dailyUsed = deps.jobStore.getDailyUsedCount();
    if (dailyLimit <= 0 || dailyUsed >= dailyLimit) {
      sendLabError(
        res,
        429,
        'DAILY_LIMIT_REACHED',
        `Daily paid generation limit reached (${dailyUsed}/${dailyLimit} UTC).`,
        'Wait until the next UTC day or increase CHARACTER_LAB_DAILY_LIMIT on the server.',
      );
      return;
    }

    const fingerprint = computeRodinInputFingerprint(
      commentator.id,
      validatedInput,
    );
    const blockingJob = deps.jobStore.findBlockingDuplicateOrUnknown(
      session.operatorId,
      fingerprint,
    );
    if (blockingJob) {
      const reason =
        blockingJob.state === 'SUBMISSION_UNKNOWN'
          ? `Job ${blockingJob.id} is in SUBMISSION_UNKNOWN state and must be reconciled before starting a new paid generation.`
          : `An identical generation job (${blockingJob.id}) is already active (${blockingJob.state}).`;
      sendLabError(
        res,
        409,
        'DUPLICATE_OR_UNRESOLVED_SUBMISSION',
        reason,
        blockingJob.state === 'SUBMISSION_UNKNOWN'
          ? 'Open the SUBMISSION_UNKNOWN job in the queue panel to attach its fal request_id or dismiss it after checking fal.ai.'
          : 'Wait for the active queue job to finish rather than submitting a duplicate paid job.',
      );
      return;
    }

    const rl = generateRateLimiter.consume(`gen:${session.operatorId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      sendLabError(
        res,
        429,
        'RATE_LIMITED',
        `Generation submission rate limit reached. Wait ${rl.retryAfterSec}s.`,
        'Do not rapid-submit paid generation jobs.',
      );
      return;
    }

    const matchedUploads = deps.jobStore.findUploadsByUrls(
      session.operatorId,
      validatedInput.image_urls,
    );
    const referenceUploads = validatedInput.image_urls.map((url, idx) => {
      const found = matchedUploads.find((u) => u.falUrl === url);
      return (
        found
          ? {
              uploadId: found.uploadId,
              fileName: found.fileName,
              mimeType: found.mimeType,
              width: found.width,
              height: found.height,
              sizeBytes: found.sizeBytes,
              falUrl: found.falUrl,
            }
          : {
              uploadId: `ext_${idx + 1}`,
              fileName: `reference_${idx + 1}`,
              mimeType: 'image/png',
              width: 0,
              height: 0,
              sizeBytes: 0,
              falUrl: url,
            }
      );
    });

    // Persist SUBMITTING job BEFORE calling fal.queue.submit
    const job = deps.jobStore.createSubmittingJob({
      ownerId: session.operatorId,
      commentatorId: commentator.id,
      commentatorName: commentator.name,
      input: validatedInput,
      inputFingerprint: fingerprint,
      referenceUploads,
      estimatedCostUsd: RODIN_V25_PRICING.baseCostUsd ?? 0.4,
      pricingVerified: RODIN_V25_PRICING.verified,
    });

    try {
      const enqueued = await deps.fal.submitQueueJob(validatedInput);
      if (!enqueued?.request_id || typeof enqueued.request_id !== 'string') {
        const updated = deps.jobStore.updateJobState(job.id, {
          state: 'SUBMISSION_UNKNOWN',
          error: {
            code: 'SUBMISSION_AMBIGUOUS',
            message:
              'fal queue submission returned an empty request_id; status is ambiguous.',
            remedy:
              'Check your fal.ai requests dashboard before taking further action. Do not resubmit.',
            retryable: false,
          },
        });
        res.status(202).json({ job: updated });
        return;
      }

      // Immediately persist request_id!
      const updated = deps.jobStore.markEnqueued(job.id, enqueued.request_id);
      res.status(202).json({ job: updated });
    } catch (err) {
      const classified = classifyFalSubmissionError(err);
      const nextState = classified.ambiguousSubmission
        ? 'SUBMISSION_UNKNOWN'
        : 'FAILED';
      const updated = deps.jobStore.updateJobState(job.id, {
        state: nextState,
        error: classified.jobError,
      });
      res
        .status(classified.jobError.httpStatus ?? 502)
        .json({ job: updated, error: classified.jobError });
    }
  });

  // GET /api/character-lab/jobs
  router.get('/jobs', (req, res) => {
    const session = getOperatorSession(req);
    const jobs = deps.jobStore.listJobsForOwner(session.operatorId);
    res.json({ jobs });
  });

  function requireOwnedJob(
    req: Request,
    res: Response,
  ): CharacterLabJobRecord | null {
    const session = getOperatorSession(req);
    const jobId = String(req.params.id ?? '');
    const job = deps.jobStore.getJobById(jobId);
    if (!job) {
      sendLabError(
        res,
        404,
        'JOB_NOT_FOUND',
        `Character Lab job "${jobId}" was not found.`,
        'Refresh the job queue list.',
      );
      return null;
    }
    if (job.ownerId !== session.operatorId) {
      sendLabError(
        res,
        403,
        'FORBIDDEN',
        'You do not have permission to access a job owned by another operator.',
        'Sign in with the operator identity that created this job.',
      );
      return null;
    }
    return job;
  }

  // GET /api/character-lab/jobs/:id
  router.get('/jobs/:id', async (req, res) => {
    const session = getOperatorSession(req);
    const rl = pollRateLimiter.consume(`poll:${session.operatorId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      sendLabError(
        res,
        429,
        'RATE_LIMITED',
        'Polling too rapidly.',
        `Slow queue polling interval (${rl.retryAfterSec}s).`,
        true,
      );
      return;
    }

    const job = requireOwnedJob(req, res);
    if (!job) return;

    if (
      job.requestId &&
      deps.fal.isConfigured() &&
      (job.state === 'IN_QUEUE' ||
        job.state === 'IN_PROGRESS' ||
        job.state === 'SUBMISSION_UNKNOWN')
    ) {
      const now = Date.now();
      const lastPoll = lastStatusPollAt.get(job.id) ?? 0;
      if (now - lastPoll >= deps.minPollIntervalMs) {
        lastStatusPollAt.set(job.id, now);
        try {
          const status = await deps.fal.getQueueStatus(job.requestId);
          const mergedLogs = normalizeQueueLogs(job.logs, status.logs);

          if (status.status === 'IN_QUEUE') {
            deps.jobStore.updateJobState(job.id, {
              state: 'IN_QUEUE',
              queuePosition: status.queue_position ?? null,
              logs: mergedLogs,
              error: null,
            });
          } else if (status.status === 'IN_PROGRESS') {
            deps.jobStore.updateJobState(job.id, {
              state: 'IN_PROGRESS',
              queuePosition: null,
              logs: mergedLogs,
              error: null,
            });
          } else if (status.status === 'COMPLETED') {
            // Also fetch final result immediately upon completion so reload recovery is complete
            const completed = await deps.fal.getQueueResult(job.requestId);
            deps.jobStore.updateJobState(job.id, {
              state: 'COMPLETED',
              queuePosition: null,
              logs: [
                ...mergedLogs,
                {
                  timestamp: Date.now(),
                  message: 'Rodin v2.5 generation completed. GLB mesh and textures ready for 3D inspection.',
                },
              ],
              result: {
                modelMesh: completed.data.model_mesh,
                textures: completed.data.textures ?? [],
                ...(completed.data.model_meshes
                  ? { modelMeshes: completed.data.model_meshes }
                  : {}),
                seed:
                  typeof completed.data.seed === 'number'
                    ? completed.data.seed
                    : null,
                fetchedAt: Date.now(),
              },
              error: null,
            });
          }
        } catch (err) {
          const httpStatus = (err as { status?: number })?.status;
          const redactedMsg = redactSecrets(
            err instanceof Error ? err.message : String(err),
          );
          // Definitive job failure reported by fal queue result/status (e.g. 422/500 execution error, NOT transient poll timeout)
          if (httpStatus === 400 || httpStatus === 422 || httpStatus === 404) {
            deps.jobStore.updateJobState(job.id, {
              state: 'FAILED',
              error: {
                code: 'FAL_GENERATION_FAILED',
                message: `Rodin v2.5 job failed on fal queue (HTTP ${httpStatus}): ${redactedMsg}`,
                remedy:
                  'Inspect reference images and settings before manually approving a new generation. Automatic retry is disabled.',
                httpStatus,
                retryable: false,
              },
            });
          }
        }
      }
    }

    res.json({ job: deps.jobStore.getJobById(job.id) });
  });

  // GET /api/character-lab/jobs/:id/result
  router.get('/jobs/:id/result', async (req, res) => {
    const job = requireOwnedJob(req, res);
    if (!job) return;

    if (!job.requestId) {
      sendLabError(
        res,
        400,
        'FAL_GENERATION_FAILED',
        `Job ${job.id} has no fal request_id (state: ${job.state}).`,
        job.state === 'SUBMISSION_UNKNOWN'
          ? 'Reconcile the SUBMISSION_UNKNOWN job first.'
          : 'Select a completed job.',
      );
      return;
    }

    if (job.result) {
      res.json({ job, result: job.result });
      return;
    }

    if (!deps.fal.isConfigured()) {
      sendLabError(
        res,
        503,
        'MISSING_FAL_KEY',
        'FAL_KEY is unavailable on the server; cannot retrieve queue result.',
        'Configure FAL_KEY on the server.',
      );
      return;
    }

    try {
      const completed = await deps.fal.getQueueResult(job.requestId);
      assertSafeFalArtifactUrl(
        completed.data.model_mesh.url,
        deps.extraAllowedHosts,
      );
      const savedResult: NonNullable<CharacterLabJobRecord['result']> = {
        modelMesh: completed.data.model_mesh,
        textures: completed.data.textures ?? [],
        ...(completed.data.model_meshes
          ? { modelMeshes: completed.data.model_meshes }
          : {}),
        seed:
          typeof completed.data.seed === 'number' ? completed.data.seed : null,
        fetchedAt: Date.now(),
      };
      const updated = deps.jobStore.updateJobState(job.id, {
        state: 'COMPLETED',
        result: savedResult,
        error: null,
      });
      res.json({ job: updated, result: savedResult });
    } catch (err) {
      const httpStatus = (err as { status?: number })?.status ?? 502;
      const msg = redactSecrets(
        err instanceof Error ? err.message : 'Failed to fetch Rodin v2.5 result.',
      );
      if (httpStatus === 400 || httpStatus === 422) {
        const failed = deps.jobStore.updateJobState(job.id, {
          state: 'FAILED',
          error: {
            code: 'FAL_GENERATION_FAILED',
            message: `Generation execution failed: ${msg}`,
            remedy:
              'Review error details and reference images. Automatic retry is disabled.',
            httpStatus,
            retryable: false,
          },
        });
        res.status(httpStatus).json({ job: failed, error: failed.error });
        return;
      }
      sendLabError(
        res,
        httpStatus,
        'FAL_QUEUE_TIMEOUT',
        `Result is not ready or queue retrieval timed out: ${msg}`,
        'Poll job status until state reaches COMPLETED.',
        true,
      );
    }
  });

  // POST /api/character-lab/jobs/:id/reconcile
  // Safe non-billing reconciliation for SUBMISSION_UNKNOWN jobs
  router.post('/jobs/:id/reconcile', jsonSmall, async (req, res) => {
    const job = requireOwnedJob(req, res);
    if (!job) return;

    if (job.state !== 'SUBMISSION_UNKNOWN') {
      sendLabError(
        res,
        400,
        'INVALID_INPUT_SCHEMA',
        `Only SUBMISSION_UNKNOWN jobs can be reconciled (current state: ${job.state}).`,
        'No reconciliation needed for this job.',
      );
      return;
    }

    const body = (req.body ?? {}) as {
      action?: 'attach_request_id' | 'confirm_not_enqueued';
      requestId?: string;
    };

    if (body.action === 'attach_request_id') {
      const reqId = (body.requestId ?? '').trim();
      if (!reqId || reqId.length < 6 || reqId.length > 128 || !/^[\w-]+$/.test(reqId)) {
        sendLabError(
          res,
          400,
          'INVALID_INPUT_SCHEMA',
          'Provide a valid fal request_id from your fal.ai dashboard.',
          'Copy the exact request_id string from fal.ai requests history.',
        );
        return;
      }
      const updated = deps.jobStore.updateJobState(job.id, {
        requestId: reqId,
        state: 'IN_QUEUE',
        error: null,
        logs: [
          ...job.logs,
          {
            timestamp: Date.now(),
            message: `Operator reconciled SUBMISSION_UNKNOWN with request_id ${reqId}. Resuming status tracking without re-billing.`,
          },
        ],
      });
      res.json({ job: updated });
      return;
    }

    if (body.action === 'confirm_not_enqueued') {
      const updated = deps.jobStore.updateJobState(job.id, {
        state: 'CANCELLED',
        logs: [
          ...job.logs,
          {
            timestamp: Date.now(),
            message:
              'Operator confirmed request was not enqueued on fal.ai and marked job CANCELLED.',
          },
        ],
      });
      res.json({ job: updated });
      return;
    }

    sendLabError(
      res,
      400,
      'INVALID_INPUT_SCHEMA',
      'Invalid reconciliation action.',
      'Specify action "attach_request_id" or "confirm_not_enqueued".',
    );
  });

  // GET /api/character-lab/jobs/:id/artifact?kind=glb | ?kind=texture&index=0
  router.get('/jobs/:id/artifact', async (req, res) => {
    const job = requireOwnedJob(req, res);
    if (!job) return;

    if (!job.result) {
      sendLabError(
        res,
        400,
        'FAL_GENERATION_FAILED',
        'Job result has not been retrieved yet.',
        'Fetch job result once the job reaches COMPLETED state.',
      );
      return;
    }

    const kind = String(req.query.kind ?? 'glb');
    let targetUrl: string;
    let fileName: string;
    let expectGlb = false;

    if (kind === 'glb') {
      targetUrl = job.result.modelMesh.url;
      fileName = `${job.commentatorId}_${job.id}.glb`;
      expectGlb = true;
    } else if (kind === 'texture') {
      const idx = Number(req.query.index ?? 0);
      const tex =
        Number.isInteger(idx) && idx >= 0 ? job.result.textures[idx] : undefined;
      if (!tex?.url) {
        sendLabError(
          res,
          404,
          'JOB_NOT_FOUND',
          `Texture index ${String(req.query.index)} does not exist on this job.`,
          'Select an available texture from the job result.',
        );
        return;
      }
      targetUrl = tex.url;
      fileName =
        (tex.file_name ?? `${job.commentatorId}_texture_${idx}.png`).replace(
          /[^\w.-]/g,
          '_',
        );
    } else {
      sendLabError(
        res,
        400,
        'INVALID_INPUT_SCHEMA',
        `Unsupported artifact kind "${kind}".`,
        'Use kind=glb or kind=texture&index=0.',
      );
      return;
    }

    try {
      const downloaded = await deps.assetManager.downloadAndValidateArtifact({
        url: targetUrl,
        expectGlb,
      });
      res.setHeader('Content-Type', downloaded.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${fileName}"`,
      );
      res.setHeader('Content-Length', String(downloaded.buffer.length));
      res.send(downloaded.buffer);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 502;
      const code =
        ((err as { code?: CharacterLabErrorCode })?.code) ??
        'EXPIRED_RESULT_URL';
      sendLabError(
        res,
        status,
        code,
        err instanceof Error ? err.message : 'Failed to download artifact.',
        code === 'EXPIRED_RESULT_URL'
          ? 'Temporary fal CDN URL has expired. Import a previously downloaded local GLB backup or generate a new asset.'
          : 'Generated GLB failed binary glTF 2.0 validation. Do not deploy this mesh to production.',
      );
    }
  });

  // POST /api/character-lab/jobs/:id/approve-asset
  router.post('/jobs/:id/approve-asset', jsonSmall, async (req, res) => {
    const session = getOperatorSession(req);
    const job = requireOwnedJob(req, res);
    if (!job) return;

    const body = (req.body ?? {}) as { approved?: unknown };
    if (body.approved !== true) {
      sendLabError(
        res,
        400,
        'APPROVAL_REQUIRED',
        'Explicit operator approval (approved: true) is required before saving a commentator asset.',
        'Inspect the 3D model in the viewer and explicitly confirm asset approval.',
      );
      return;
    }

    try {
      const { manifest, inspection } =
        await deps.assetManager.approveAndSaveCommentatorAsset({
          job,
          approvedBy: session.operatorId,
        });
      const updatedJob = deps.jobStore.updateJobState(job.id, {
        approvedAssetVersion: manifest.assetVersion,
        logs: [
          ...job.logs,
          {
            timestamp: Date.now(),
            message: `Approved and saved as ${manifest.activeModelPath} (v${manifest.assetVersion}, ${manifest.classification}).`,
          },
        ],
      });
      res.json({
        job: updatedJob,
        manifest,
        inspection,
      });
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 500;
      const code =
        ((err as { code?: CharacterLabErrorCode })?.code) ?? 'ASSET_SAVE_FAILED';
      sendLabError(
        res,
        status,
        code,
        err instanceof Error ? err.message : 'Failed to write approved asset.',
        'If running on a read-only/ephemeral filesystem, use Download GLB and Export Manifest JSON to commit the asset manually.',
      );
    }
  });

  return router;
}
