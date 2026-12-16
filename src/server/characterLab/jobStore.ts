import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CharacterLabJobError,
  CharacterLabJobRecord,
  CharacterLabJobState,
  RodinV25Input,
  UploadedReferenceImage,
} from '../../shared/characterLabTypes.ts';
import type { BroadcastSpeakerId } from '../../types/league.ts';

interface PersistedJobStoreData {
  schemaVersion: 1;
  jobs: CharacterLabJobRecord[];
  uploads: Array<UploadedReferenceImage & { ownerId: string }>;
}

export interface JobStoreOptions {
  dataDir: string;
  initialMasterEnabled?: boolean;
  getDailyLimit?: () => number;
}

function getUtcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function computeRodinInputFingerprint(
  commentatorId: string,
  input: RodinV25Input,
): string {
  const canonical = JSON.stringify({
    commentatorId,
    image_urls: [...input.image_urls],
    prompt: input.prompt ?? '',
    tier: input.tier,
    geometry_file_format: input.geometry_file_format,
    material: input.material,
    quality_mesh_option: input.quality_mesh_option,
    TAPose: input.TAPose,
    texture_delight: input.texture_delight,
    enable_creative_mode: input.enable_creative_mode,
    hd_texture: input.hd_texture,
    preview_render: input.preview_render,
    enable_safety_checker: input.enable_safety_checker,
    use_original_alpha: input.use_original_alpha ?? false,
    seed: input.seed ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export class CharacterLabJobStore {
  private readonly storePath: string;
  private readonly getDailyLimitFn: () => number;
  private masterEnabled: boolean;
  private jobs: CharacterLabJobRecord[] = [];
  private uploads: Array<UploadedReferenceImage & { ownerId: string }> = [];

  constructor(options: JobStoreOptions) {
    fs.mkdirSync(options.dataDir, { recursive: true });
    this.storePath = path.join(options.dataDir, 'character-lab-jobs.json');
    this.masterEnabled =
      options.initialMasterEnabled ??
      process.env.CHARACTER_LAB_ENABLED === 'true';
    this.getDailyLimitFn =
      options.getDailyLimit ??
      (() => {
        const raw = Number(process.env.CHARACTER_LAB_DAILY_LIMIT ?? 5);
        return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 5;
      });
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.storePath)) return;
    try {
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedJobStoreData;
      this.jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
      this.uploads = Array.isArray(parsed.uploads) ? parsed.uploads : [];

      // Crash recovery: any job stranded in SUBMITTING without requestId
      // transitions to SUBMISSION_UNKNOWN so it is never silently re-billed.
      let mutated = false;
      for (const job of this.jobs) {
        if (job.state === 'SUBMITTING') {
          mutated = true;
          if (job.requestId) {
            job.state = 'IN_QUEUE';
          } else {
            job.state = 'SUBMISSION_UNKNOWN';
            job.error = {
              code: 'SUBMISSION_AMBIGUOUS',
              message:
                'Server restarted while job submission was in flight before request_id was recorded.',
              remedy:
                'Verify in fal.ai dashboard whether a request was enqueued. Attach its request_id to reconcile, or dismiss this job once confirmed absent.',
              retryable: false,
            };
          }
          job.updatedAt = Date.now();
        }
      }
      if (mutated) {
        this.flushToDisk();
      }
    } catch {
      this.jobs = [];
      this.uploads = [];
    }
  }

  private flushToDisk(): void {
    const payload: PersistedJobStoreData = {
      schemaVersion: 1,
      jobs: this.jobs,
      uploads: this.uploads.slice(-250),
    };
    const tmpPath = `${this.storePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.storePath);
  }

  public isMasterEnabled(): boolean {
    return this.masterEnabled;
  }

  public setMasterEnabled(enabled: boolean): void {
    this.masterEnabled = enabled;
  }

  public getDailyLimit(): number {
    return this.getDailyLimitFn();
  }

  public getDailyUsedCount(now = Date.now()): number {
    const today = getUtcDayKey(now);
    // Count every job that reached queue submission attempt today unless it failed pre-enqueue auth/schema
    return this.jobs.filter((j) => {
      if (getUtcDayKey(j.createdAt) !== today) return false;
      if (
        j.state === 'FAILED' &&
        !j.requestId &&
        (j.error?.code === 'INVALID_INPUT_SCHEMA' ||
          j.error?.code === 'MISSING_FAL_KEY' ||
          j.error?.code === 'FAL_AUTH_FAILED' ||
          j.error?.code === 'FAL_BILLING_OR_LOCKED')
      ) {
        return false;
      }
      return (
        j.state === 'SUBMITTING' ||
        j.state === 'IN_QUEUE' ||
        j.state === 'IN_PROGRESS' ||
        j.state === 'COMPLETED' ||
        j.state === 'SUBMISSION_UNKNOWN' ||
        Boolean(j.requestId)
      );
    }).length;
  }

  public recordUpload(
    ownerId: string,
    upload: UploadedReferenceImage,
  ): UploadedReferenceImage {
    this.uploads.push({ ...upload, ownerId });
    this.flushToDisk();
    return upload;
  }

  public findUploadsByUrls(
    ownerId: string,
    urls: string[],
  ): Array<UploadedReferenceImage & { ownerId: string }> {
    return urls
      .map((u) =>
        this.uploads.find((item) => item.ownerId === ownerId && item.falUrl === u),
      )
      .filter((x): x is UploadedReferenceImage & { ownerId: string } => Boolean(x));
  }

  public findBlockingDuplicateOrUnknown(
    ownerId: string,
    inputFingerprint: string,
  ): CharacterLabJobRecord | undefined {
    return this.jobs.find((job) => {
      if (job.ownerId !== ownerId) return false;
      if (job.state === 'SUBMISSION_UNKNOWN') {
        return true;
      }
      if (
        job.inputFingerprint === inputFingerprint &&
        (job.state === 'SUBMITTING' ||
          job.state === 'IN_QUEUE' ||
          job.state === 'IN_PROGRESS')
      ) {
        return true;
      }
      return false;
    });
  }

  public createSubmittingJob(params: {
    ownerId: string;
    commentatorId: BroadcastSpeakerId;
    commentatorName: string;
    input: RodinV25Input;
    inputFingerprint: string;
    referenceUploads: CharacterLabJobRecord['referenceUploads'];
    estimatedCostUsd: number;
    pricingVerified: boolean;
  }): CharacterLabJobRecord {
    const now = Date.now();
    const id = `cljob_${now}_${crypto.randomBytes(5).toString('hex')}`;
    const record: CharacterLabJobRecord = {
      id,
      ownerId: params.ownerId,
      commentatorId: params.commentatorId,
      commentatorName: params.commentatorName,
      endpoint: 'fal-ai/hyper3d/rodin/v2.5',
      state: 'SUBMITTING',
      requestId: null,
      inputFingerprint: params.inputFingerprint,
      input: params.input,
      referenceUploads: params.referenceUploads,
      estimatedCostUsd: params.estimatedCostUsd,
      pricingVerified: params.pricingVerified,
      operatorApprovedAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      queuePosition: null,
      logs: [
        {
          timestamp: now,
          message: 'Operator explicitly approved paid Rodin v2.5 generation. Submitting to fal queue...',
        },
      ],
      result: null,
      approvedAssetVersion: null,
      error: null,
    };

    this.jobs.unshift(record);
    this.flushToDisk();
    return record;
  }

  public markEnqueued(jobId: string, requestId: string): CharacterLabJobRecord {
    const job = this.mustFindById(jobId);
    job.requestId = requestId;
    job.state = 'IN_QUEUE';
    job.error = null;
    job.updatedAt = Date.now();
    job.logs.push({
      timestamp: job.updatedAt,
      message: `Enqueued on fal-ai/hyper3d/rodin/v2.5 (request_id: ${requestId}).`,
    });
    this.flushToDisk();
    return job;
  }

  public updateJobState(
    jobId: string,
    patch: {
      state?: CharacterLabJobState;
      requestId?: string | null;
      queuePosition?: number | null;
      logs?: CharacterLabJobRecord['logs'];
      result?: CharacterLabJobRecord['result'];
      approvedAssetVersion?: number | null;
      error?: CharacterLabJobError | null;
    },
  ): CharacterLabJobRecord {
    const job = this.mustFindById(jobId);
    if (patch.state !== undefined) {
      job.state = patch.state;
      if (patch.state === 'COMPLETED' && !job.completedAt) {
        job.completedAt = Date.now();
      }
    }
    if (patch.requestId !== undefined) job.requestId = patch.requestId;
    if (patch.queuePosition !== undefined) job.queuePosition = patch.queuePosition;
    if (patch.logs !== undefined) job.logs = patch.logs;
    if (patch.result !== undefined) job.result = patch.result;
    if (patch.approvedAssetVersion !== undefined) {
      job.approvedAssetVersion = patch.approvedAssetVersion;
    }
    if (patch.error !== undefined) job.error = patch.error;
    job.updatedAt = Date.now();
    this.flushToDisk();
    return job;
  }

  public listJobsForOwner(ownerId: string): CharacterLabJobRecord[] {
    return this.jobs.filter((j) => j.ownerId === ownerId);
  }

  public getJobById(jobId: string): CharacterLabJobRecord | undefined {
    return this.jobs.find((j) => j.id === jobId);
  }

  private mustFindById(jobId: string): CharacterLabJobRecord {
    const found = this.getJobById(jobId);
    if (!found) {
      throw new Error(`Job ${jobId} not found.`);
    }
    return found;
  }
}
