import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MESHY_RIGGING_ENDPOINT,
  RODIN_V25_ENDPOINT,
  type CharacterLabAuditEntry,
  type CharacterLabEndpoint,
  type CharacterLabJobError,
  type CharacterLabJobRecord,
  type CharacterLabJobState,
  type CharacterLabQueueLog,
  type LocalCachedArtifact,
  type ServerApprovalRecord,
  type UploadedReferenceImage,
} from '../../shared/characterLabTypes.ts';
import type { BroadcastSpeakerId } from '../../types/league.ts';

export interface DailySpendingSummary {
  dayKey: string;
  rodinCountToday: number;
  riggingCountToday: number;
  totalReservedSpendUsd: number;
  activeUnresolvedCount: number;
}

export interface ReserveJobRequest {
  approvalId: string;
  operatorId: string;
  endpoint: CharacterLabEndpoint;
  commentatorId: BroadcastSpeakerId;
  inputFingerprint: string;
  sourceAssetHash: string;
  quotedCostUsd: number;
  rodinDailyLimit: number;
  riggingDailyLimit: number;
  dailyBudgetUsd: number;
  jobFactory: (now: number) => CharacterLabJobRecord;
}

export interface ReserveJobResult {
  ok: boolean;
  code?:
    | 'PERSISTENCE_UNAVAILABLE'
    | 'APPROVAL_INVALID_OR_EXPIRED'
    | 'DUPLICATE_OR_UNRESOLVED_SUBMISSION'
    | 'DAILY_LIMIT_REACHED'
    | 'DAILY_BUDGET_EXCEEDED';
  message?: string;
  remedy?: string;
  httpStatus?: number;
  existingJob?: CharacterLabJobRecord;
  job?: CharacterLabJobRecord;
}

/**
 * Storage abstraction so Character Lab can run on local SQLite WAL persistence
 * or a future hosted relational database adapter with identical transactional guarantees.
 */
export interface ICharacterLabStore {
  readonly backendKind: 'sqlite_wal' | 'hosted_sql';
  isHealthy(): boolean;
  getStoreError(): string | null;
  getUiDisarmed(): boolean;
  setUiDisarmed(disarmed: boolean): void;
  saveUpload(upload: UploadedReferenceImage): void;
  getUpload(uploadId: string): UploadedReferenceImage | null;
  getUploadsByIds(uploadIds: string[]): UploadedReferenceImage[];
  issueApproval(params: {
    operatorId: string;
    endpoint: CharacterLabEndpoint;
    commentatorId: BroadcastSpeakerId;
    inputFingerprint: string;
    sourceAssetHash: string;
    quotedCostUsd: number;
    ttlMs?: number;
  }): ServerApprovalRecord;
  getApproval(approvalId: string): ServerApprovalRecord | null;
  reserveAndCreateJob(req: ReserveJobRequest): ReserveJobResult;
  getJob(jobId: string): CharacterLabJobRecord | null;
  findJobByRequestId(requestId: string): CharacterLabJobRecord | null;
  listJobs(limit?: number): CharacterLabJobRecord[];
  updateJobMonotonic(
    jobId: string,
    updater: (job: CharacterLabJobRecord) => void,
  ): CharacterLabJobRecord | null;
  recordWebhookDeliveryIfNew(
    requestId: string,
    signatureHash: string,
    receivedAt: number,
  ): boolean;
  getDailySpendingSummary(now?: number): DailySpendingSummary;
  close(): void;
}

const STATE_RANK: Record<CharacterLabJobState, number> = {
  DRAFT: 0,
  UPLOADING: 1,
  READY: 2,
  SUBMITTING: 3,
  SUBMISSION_UNKNOWN: 4,
  IN_QUEUE: 5,
  IN_PROGRESS: 6,
  COMPLETED: 7,
  FAILED: 7,
  CANCELLED: 7,
};

const TERMINAL_STATES = new Set<CharacterLabJobState>([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);

const ACTIVE_UNRESOLVED_STATES = new Set<CharacterLabJobState>([
  'SUBMITTING',
  'SUBMISSION_UNKNOWN',
  'IN_QUEUE',
  'IN_PROGRESS',
]);

const BILLABLE_RESERVATION_STATES = new Set<CharacterLabJobState>([
  'SUBMITTING',
  'SUBMISSION_UNKNOWN',
  'IN_QUEUE',
  'IN_PROGRESS',
  'COMPLETED',
]);

export function isMonotonicTransitionAllowed(
  from: CharacterLabJobState,
  to: CharacterLabJobState,
): boolean {
  if (from === to) return true;
  if (TERMINAL_STATES.has(from)) {
    return false;
  }
  // Allow recovery from SUBMISSION_UNKNOWN -> IN_QUEUE / IN_PROGRESS / COMPLETED / FAILED / CANCELLED
  if (from === 'SUBMISSION_UNKNOWN') {
    return (
      to === 'IN_QUEUE' ||
      to === 'IN_PROGRESS' ||
      to === 'COMPLETED' ||
      to === 'FAILED' ||
      to === 'CANCELLED'
    );
  }
  return STATE_RANK[to] >= STATE_RANK[from];
}

export function getUtcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function computeNextPollDelayMs(pollCount: number): number {
  // Exponential bounded backoff: 2.5s -> 4s -> 6s -> 10s -> 15s cap
  const schedule = [2500, 4000, 6000, 10000, 15000];
  return schedule[Math.min(Math.max(0, pollCount), schedule.length - 1)];
}

export const STALE_JOB_THRESHOLD_MS = 15 * 60 * 1000; // 15 minutes without terminal state

/**
 * Durable SQLite WAL transactional store using Node 22 built-in `node:sqlite`.
 * Guarantees:
 * - Atomic `BEGIN IMMEDIATE` quota, daily USD budget, duplicate check, and approval consumption.
 * - Non-destructive migration of legacy V1 `.data/character-lab-jobs.json`.
 * - Fail-closed behavior on database corruption (never silently wipes records).
 */
export class SqliteCharacterLabStore implements ICharacterLabStore {
  public readonly backendKind = 'sqlite_wal' as const;
  private readonly dbPath: string;
  private readonly legacyJsonPath: string;
  private db: DatabaseSync | null = null;
  private healthy = false;
  private storeError: string | null = null;

  constructor(dataDir: string, dbFileName = 'character-lab.sqlite') {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, dbFileName);
    this.legacyJsonPath = path.join(dataDir, 'character-lab-jobs.json');
    this.initialize();
  }

  private initialize(): void {
    try {
      const db = new DatabaseSync(this.dbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = FULL;');
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec('PRAGMA busy_timeout = 5000;');

      const integrityRow = db.prepare('PRAGMA quick_check;').get() as
        | { quick_check?: string }
        | undefined;
      if (integrityRow?.quick_check !== 'ok') {
        db.close();
        this.healthy = false;
        this.storeError = `SQLite integrity check failed: ${integrityRow?.quick_check ?? 'unknown'}. Paid generation is locked until an operator inspects or restores the database.`;
        return;
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS uploads (
          upload_id TEXT PRIMARY KEY,
          commentator_id TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          uploaded_at INTEGER NOT NULL,
          json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS approvals (
          approval_id TEXT PRIMARY KEY,
          operator_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          commentator_id TEXT NOT NULL,
          input_fingerprint TEXT NOT NULL,
          source_asset_hash TEXT NOT NULL,
          quoted_cost_usd REAL NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          job_id TEXT
        );

        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          commentator_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          state TEXT NOT NULL,
          request_id TEXT,
          input_fingerprint TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          day_key TEXT NOT NULL,
          reserved_cost_usd REAL NOT NULL,
          json TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_jobs_day_key ON jobs(day_key);
        CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(state);
        CREATE INDEX IF NOT EXISTS idx_jobs_request_id ON jobs(request_id);
        CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint ON jobs(input_fingerprint);

        CREATE TABLE IF NOT EXISTS webhook_deliveries (
          delivery_key TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          received_at INTEGER NOT NULL
        );
      `);

      this.db = db;
      this.migrateLegacyJsonIfPresent();
      this.recoverInterruptedSubmittingJobs();
      this.healthy = true;
      this.storeError = null;
    } catch (err) {
      this.db = null;
      this.healthy = false;
      this.storeError = `Durable SQLite persistence failed to initialize (${err instanceof Error ? err.message : String(err)}). Paid generation is fail-closed; corrupted data was NOT wiped.`;
    }
  }

  private migrateLegacyJsonIfPresent(): void {
    if (!this.db || !fs.existsSync(this.legacyJsonPath)) return;

    const migratedFlag = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get('legacy_json_migrated') as { value?: string } | undefined;
    if (migratedFlag?.value === 'true') return;

    const raw = fs.readFileSync(this.legacyJsonPath, 'utf8');
    let parsed: {
      jobs?: Array<Record<string, unknown>>;
      uploads?: Record<string, UploadedReferenceImage>;
    };
    try {
      parsed = JSON.parse(raw) as {
        jobs?: Array<Record<string, unknown>>;
        uploads?: Record<string, UploadedReferenceImage>;
      };
    } catch (err) {
      // Never silently wipe corrupted legacy JSON — fail closed!
      throw new Error(
        `Legacy character-lab-jobs.json is corrupted and cannot be safely migrated: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const insertUpload = this.db.prepare(
        'INSERT OR IGNORE INTO uploads (upload_id, commentator_id, sha256, uploaded_at, json) VALUES (?, ?, ?, ?, ?)',
      );
      for (const up of Object.values(parsed.uploads ?? {})) {
        if (up && typeof up.uploadId === 'string') {
          insertUpload.run(
            up.uploadId,
            up.commentatorId,
            up.sha256,
            up.uploadedAt ?? Date.now(),
            JSON.stringify(up),
          );
        }
      }

      const insertJob = this.db.prepare(
        `INSERT OR IGNORE INTO jobs (
          id, owner_id, commentator_id, endpoint, state, request_id,
          input_fingerprint, created_at, updated_at, day_key, reserved_cost_usd, json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const legacy of parsed.jobs ?? []) {
        if (!legacy || typeof legacy.id !== 'string') continue;
        const createdAt =
          typeof legacy.createdAt === 'number' ? legacy.createdAt : Date.now();
        const estimatedCost =
          typeof legacy.estimatedCostUsd === 'number'
            ? legacy.estimatedCostUsd
            : 0.4;
        const migrated: CharacterLabJobRecord = {
          id: legacy.id,
          ownerId:
            typeof legacy.ownerId === 'string'
              ? legacy.ownerId
              : 'operator_legacy',
          commentatorId: legacy.commentatorId as BroadcastSpeakerId,
          commentatorName:
            typeof legacy.commentatorName === 'string'
              ? legacy.commentatorName
              : String(legacy.commentatorId),
          endpoint:
            legacy.endpoint === MESHY_RIGGING_ENDPOINT
              ? MESHY_RIGGING_ENDPOINT
              : RODIN_V25_ENDPOINT,
          state: (legacy.state as CharacterLabJobState) ?? 'FAILED',
          requestId:
            typeof legacy.requestId === 'string' ? legacy.requestId : null,
          statusUrl:
            typeof legacy.statusUrl === 'string' ? legacy.statusUrl : null,
          responseUrl:
            typeof legacy.responseUrl === 'string' ? legacy.responseUrl : null,
          approvalId:
            typeof legacy.approvalId === 'string'
              ? legacy.approvalId
              : 'legacy_v1_approval',
          parentJobId: null,
          sourceAssetVersion: null,
          sourceAssetHash:
            typeof legacy.inputHash === 'string' ? legacy.inputHash : '',
          inputFingerprint:
            typeof legacy.inputHash === 'string'
              ? legacy.inputHash
              : `legacy_${legacy.id}`,
          input: legacy.input as CharacterLabJobRecord['input'],
          referenceUploads: Array.isArray(legacy.referenceUploads)
            ? (legacy.referenceUploads as CharacterLabJobRecord['referenceUploads'])
            : [],
          quotedCostUsd: estimatedCost,
          reservedCostUsd: estimatedCost,
          estimatedCostUsd: estimatedCost,
          pricingVerified: Boolean(legacy.pricingVerified),
          operatorApprovedAt:
            typeof legacy.operatorApprovedAt === 'number'
              ? legacy.operatorApprovedAt
              : createdAt,
          createdAt,
          updatedAt:
            typeof legacy.updatedAt === 'number' ? legacy.updatedAt : createdAt,
          completedAt:
            typeof legacy.completedAt === 'number' ? legacy.completedAt : null,
          queuePosition:
            typeof legacy.queuePosition === 'number'
              ? legacy.queuePosition
              : null,
          pollCount: 0,
          nextPollAfter: 0,
          staleDetectedAt: null,
          logs: Array.isArray(legacy.logs)
            ? (legacy.logs as CharacterLabQueueLog[])
            : [],
          auditTrail: [
            {
              timestamp: Date.now(),
              operatorId: 'system_migration',
              action: 'MIGRATED_FROM_V1_JSON',
              detail:
                'Non-destructively imported from legacy character-lab-jobs.json into SQLite WAL.',
            },
          ],
          result: (legacy.result as CharacterLabJobRecord['result']) ?? null,
          cachedArtifacts: [],
          approvedAssetVersion:
            typeof legacy.approvedAssetVersion === 'number'
              ? legacy.approvedAssetVersion
              : null,
          error: (legacy.error as CharacterLabJobError | null) ?? null,
        };

        insertJob.run(
          migrated.id,
          migrated.ownerId,
          migrated.commentatorId,
          migrated.endpoint,
          migrated.state,
          migrated.requestId,
          migrated.inputFingerprint,
          migrated.createdAt,
          migrated.updatedAt,
          getUtcDayKey(migrated.createdAt),
          migrated.reservedCostUsd,
          JSON.stringify(migrated),
        );
      }

      this.db
        .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
        .run('legacy_json_migrated', 'true');
      this.db.exec('COMMIT;');

      // Keep legacy file as non-destructive backup
      const backupPath = `${this.legacyJsonPath}.v1.migrated.bak`;
      if (!fs.existsSync(backupPath)) {
        fs.renameSync(this.legacyJsonPath, backupPath);
      }
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  /**
   * Any job stuck in SUBMITTING on restart had an ambiguous network handoff
   * before crash/restart — mark SUBMISSION_UNKNOWN without ever auto-retrying.
   */
  private recoverInterruptedSubmittingJobs(): void {
    if (!this.db) return;
    const rows = this.db
      .prepare('SELECT id, json FROM jobs WHERE state = ?')
      .all('SUBMITTING') as Array<{ id: string; json: string }>;
    if (rows.length === 0) return;

    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const updateStmt = this.db.prepare(
        'UPDATE jobs SET state = ?, updated_at = ?, json = ? WHERE id = ?',
      );
      for (const row of rows) {
        const job = JSON.parse(row.json) as CharacterLabJobRecord;
        job.state = 'SUBMISSION_UNKNOWN';
        job.updatedAt = now;
        job.error = {
          code: 'SUBMISSION_AMBIGUOUS',
          message:
            'Server restarted while fal queue submission was in flight. Remote billing/queue state is unknown.',
          remedy:
            'Inspect your fal dashboard before retrying. Reconcile with the verified fal request_id or confirm it was not enqueued.',
          retryable: false,
        };
        job.auditTrail.push({
          timestamp: now,
          operatorId: 'system_recovery',
          action: 'RECOVERED_INTERRUPTED_SUBMISSION',
          detail:
            'Transitioned SUBMITTING -> SUBMISSION_UNKNOWN after restart; auto-resubmit is forbidden.',
        });
        updateStmt.run(job.state, now, JSON.stringify(job), job.id);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  public isHealthy(): boolean {
    return this.healthy && this.db !== null;
  }

  public getStoreError(): string | null {
    return this.storeError;
  }

  public getUiDisarmed(): boolean {
    if (!this.db) return true;
    const row = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get('ui_disarmed') as { value?: string } | undefined;
    return row?.value === 'true';
  }

  public setUiDisarmed(disarmed: boolean): void {
    if (!this.db) {
      throw new Error('Persistence store unavailable.');
    }
    this.db
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run('ui_disarmed', disarmed ? 'true' : 'false');
  }

  public saveUpload(upload: UploadedReferenceImage): void {
    if (!this.db) {
      throw new Error('Persistence store unavailable.');
    }
    this.db
      .prepare(
        'INSERT OR REPLACE INTO uploads (upload_id, commentator_id, sha256, uploaded_at, json) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        upload.uploadId,
        upload.commentatorId,
        upload.sha256,
        upload.uploadedAt,
        JSON.stringify(upload),
      );
  }

  public getUpload(uploadId: string): UploadedReferenceImage | null {
    if (!this.db) return null;
    const row = this.db
      .prepare('SELECT json FROM uploads WHERE upload_id = ?')
      .get(uploadId) as { json?: string } | undefined;
    return row?.json ? (JSON.parse(row.json) as UploadedReferenceImage) : null;
  }

  public getUploadsByIds(uploadIds: string[]): UploadedReferenceImage[] {
    const out: UploadedReferenceImage[] = [];
    for (const id of uploadIds) {
      const rec = this.getUpload(id);
      if (rec) out.push(rec);
    }
    return out;
  }

  public issueApproval(params: {
    operatorId: string;
    endpoint: CharacterLabEndpoint;
    commentatorId: BroadcastSpeakerId;
    inputFingerprint: string;
    sourceAssetHash: string;
    quotedCostUsd: number;
    ttlMs?: number;
  }): ServerApprovalRecord {
    if (!this.db) {
      throw new Error('Persistence store unavailable.');
    }
    const now = Date.now();
    const record: ServerApprovalRecord = {
      approvalId: `apr_${crypto.randomBytes(16).toString('hex')}`,
      operatorId: params.operatorId,
      endpoint: params.endpoint,
      commentatorId: params.commentatorId,
      inputFingerprint: params.inputFingerprint,
      sourceAssetHash: params.sourceAssetHash,
      quotedCostUsd: Number(params.quotedCostUsd.toFixed(4)),
      createdAt: now,
      expiresAt: now + (params.ttlMs ?? 10 * 60 * 1000), // 10 min expiry
      consumedAt: null,
      jobId: null,
    };

    this.db
      .prepare(
        `INSERT INTO approvals (
          approval_id, operator_id, endpoint, commentator_id, input_fingerprint,
          source_asset_hash, quoted_cost_usd, created_at, expires_at, consumed_at, job_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        record.approvalId,
        record.operatorId,
        record.endpoint,
        record.commentatorId,
        record.inputFingerprint,
        record.sourceAssetHash,
        record.quotedCostUsd,
        record.createdAt,
        record.expiresAt,
      );

    return record;
  }

  public getApproval(approvalId: string): ServerApprovalRecord | null {
    if (!this.db) return null;
    const row = this.db
      .prepare('SELECT * FROM approvals WHERE approval_id = ?')
      .get(approvalId) as
      | {
          approval_id: string;
          operator_id: string;
          endpoint: CharacterLabEndpoint;
          commentator_id: BroadcastSpeakerId;
          input_fingerprint: string;
          source_asset_hash: string;
          quoted_cost_usd: number;
          created_at: number;
          expires_at: number;
          consumed_at: number | null;
          job_id: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      approvalId: row.approval_id,
      operatorId: row.operator_id,
      endpoint: row.endpoint,
      commentatorId: row.commentator_id,
      inputFingerprint: row.input_fingerprint,
      sourceAssetHash: row.source_asset_hash,
      quotedCostUsd: row.quoted_cost_usd,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
      jobId: row.job_id,
    };
  }

  /**
   * Executes an atomic SQLite `BEGIN IMMEDIATE` transaction that verifies:
   * 1. Valid, unconsumed, unexpired server-issued approval matching operator, endpoint,
   *    commentator, inputFingerprint, sourceAssetHash, and quotedCostUsd.
   * 2. No active or unresolved (`SUBMITTING`, `SUBMISSION_UNKNOWN`, `IN_QUEUE`, `IN_PROGRESS`)
   *    duplicate job across all tabs/sessions/restarts.
   * 3. Endpoint daily count limit (`rodinDailyLimit` / `riggingDailyLimit`).
   * 4. Global daily USD spending budget (`dailyBudgetUsd`) including all queued,
   *    processing, unresolved, and completed jobs today.
   * Atomically marks the approval consumed and inserts the new `SUBMITTING` job.
   */
  public reserveAndCreateJob(req: ReserveJobRequest): ReserveJobResult {
    if (!this.db || !this.healthy) {
      return {
        ok: false,
        code: 'PERSISTENCE_UNAVAILABLE',
        message:
          this.storeError ??
          'Durable Character Lab store is unavailable; paid generation is fail-closed.',
        remedy:
          'Verify persistent disk health and SQLite database integrity before submitting paid jobs.',
        httpStatus: 503,
      };
    }

    const now = Date.now();
    const today = getUtcDayKey(now);

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      // 1. Validate single-use approval record
      const apr = this.getApproval(req.approvalId);
      if (
        !apr ||
        apr.consumedAt !== null ||
        now > apr.expiresAt ||
        apr.operatorId !== req.operatorId ||
        apr.endpoint !== req.endpoint ||
        apr.commentatorId !== req.commentatorId ||
        apr.inputFingerprint !== req.inputFingerprint ||
        apr.sourceAssetHash !== req.sourceAssetHash ||
        Math.abs(apr.quotedCostUsd - req.quotedCostUsd) > 0.0001
      ) {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          code: 'APPROVAL_INVALID_OR_EXPIRED',
          message:
            'Single-use operator approval ID is invalid, expired, already consumed, or does not match the normalized request inputs and quoted cost.',
          remedy:
            'Request a fresh cost quote & approval token for the exact current settings before submitting.',
          httpStatus: 400,
        };
      }

      // 2. Duplicate / active unresolved submission protection across ALL tabs/sessions
      const activeRows = this.db
        .prepare(
          `SELECT json FROM jobs
           WHERE state IN ('SUBMITTING', 'SUBMISSION_UNKNOWN', 'IN_QUEUE', 'IN_PROGRESS')
           ORDER BY created_at DESC`,
        )
        .all() as Array<{ json: string }>;

      for (const row of activeRows) {
        const existing = JSON.parse(row.json) as CharacterLabJobRecord;
        if (
          existing.inputFingerprint === req.inputFingerprint ||
          (existing.commentatorId === req.commentatorId &&
            existing.endpoint === req.endpoint)
        ) {
          this.db.exec('ROLLBACK;');
          return {
            ok: false,
            code: 'DUPLICATE_OR_UNRESOLVED_SUBMISSION',
            message: `An active or unresolved ${existing.endpoint} job (${existing.id}, state: ${existing.state}) already exists for ${existing.commentatorName}.`,
            remedy:
              'Monitor or reconcile the existing job in Job Recovery before submitting another paid request.',
            httpStatus: 409,
            existingJob: existing,
          };
        }
      }

      // 3. Daily endpoint count & global USD spending budget reservation
      const todayRows = this.db
        .prepare(
          `SELECT endpoint, state, reserved_cost_usd FROM jobs
           WHERE day_key = ?`,
        )
        .all(today) as Array<{
        endpoint: CharacterLabEndpoint;
        state: CharacterLabJobState;
        reserved_cost_usd: number;
      }>;

      let rodinUsed = 0;
      let riggingUsed = 0;
      let spendReserved = 0;

      for (const r of todayRows) {
        if (!BILLABLE_RESERVATION_STATES.has(r.state)) continue;
        if (r.endpoint === RODIN_V25_ENDPOINT) rodinUsed += 1;
        if (r.endpoint === MESHY_RIGGING_ENDPOINT) riggingUsed += 1;
        spendReserved += Number(r.reserved_cost_usd) || 0;
      }

      const endpointLimit =
        req.endpoint === RODIN_V25_ENDPOINT
          ? req.rodinDailyLimit
          : req.riggingDailyLimit;
      const endpointUsed =
        req.endpoint === RODIN_V25_ENDPOINT ? rodinUsed : riggingUsed;

      if (endpointUsed >= endpointLimit) {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          code: 'DAILY_LIMIT_REACHED',
          message: `Daily limit reached for ${req.endpoint} (${endpointUsed}/${endpointLimit} jobs used/reserved today UTC).`,
          remedy:
            'Wait until the next UTC day or update server environment daily limit caps.',
          httpStatus: 429,
        };
      }

      const projectedSpend = Number(
        (spendReserved + req.quotedCostUsd).toFixed(4),
      );
      if (projectedSpend > req.dailyBudgetUsd + 0.0001) {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          code: 'DAILY_BUDGET_EXCEEDED',
          message: `Daily USD budget exceeded: $${spendReserved.toFixed(2)} already reserved + $${req.quotedCostUsd.toFixed(2)} quoted exceeds $${req.dailyBudgetUsd.toFixed(2)} daily cap.`,
          remedy:
            'Wait until the next UTC day or raise CHARACTER_LAB_DAILY_BUDGET_USD in server environment.',
          httpStatus: 429,
        };
      }

      // 4. Consume approval & persist job atomically
      const job = req.jobFactory(now);
      const consumeResult = this.db
        .prepare(
          'UPDATE approvals SET consumed_at = ?, job_id = ? WHERE approval_id = ? AND consumed_at IS NULL',
        )
        .run(now, job.id, req.approvalId);

      if (consumeResult.changes !== 1) {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          code: 'APPROVAL_INVALID_OR_EXPIRED',
          message: 'Approval token was already consumed by a concurrent request.',
          remedy: 'Request a new approval quote if another submission is needed.',
          httpStatus: 409,
        };
      }

      this.db
        .prepare(
          `INSERT INTO jobs (
            id, owner_id, commentator_id, endpoint, state, request_id,
            input_fingerprint, created_at, updated_at, day_key, reserved_cost_usd, json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.id,
          job.ownerId,
          job.commentatorId,
          job.endpoint,
          job.state,
          job.requestId,
          job.inputFingerprint,
          job.createdAt,
          job.updatedAt,
          today,
          job.reservedCostUsd,
          JSON.stringify(job),
        );

      this.db.exec('COMMIT;');
      return { ok: true, job };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      return {
        ok: false,
        code: 'PERSISTENCE_UNAVAILABLE',
        message: `Transactional job reservation failed: ${err instanceof Error ? err.message : String(err)}`,
        remedy: 'Inspect server SQLite storage health and retry.',
        httpStatus: 500,
      };
    }
  }

  public getJob(jobId: string): CharacterLabJobRecord | null {
    if (!this.db) return null;
    const row = this.db
      .prepare('SELECT json FROM jobs WHERE id = ?')
      .get(jobId) as { json?: string } | undefined;
    return row?.json ? (JSON.parse(row.json) as CharacterLabJobRecord) : null;
  }

  public findJobByRequestId(requestId: string): CharacterLabJobRecord | null {
    if (!this.db) return null;
    const row = this.db
      .prepare('SELECT json FROM jobs WHERE request_id = ? LIMIT 1')
      .get(requestId) as { json?: string } | undefined;
    return row?.json ? (JSON.parse(row.json) as CharacterLabJobRecord) : null;
  }

  public listJobs(limit = 100): CharacterLabJobRecord[] {
    if (!this.db) return [];
    const rows = this.db
      .prepare('SELECT json FROM jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{ json: string }>;
    return rows.map((r) => JSON.parse(r.json) as CharacterLabJobRecord);
  }

  public updateJobMonotonic(
    jobId: string,
    updater: (job: CharacterLabJobRecord) => void,
  ): CharacterLabJobRecord | null {
    if (!this.db) return null;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.db
        .prepare('SELECT json FROM jobs WHERE id = ?')
        .get(jobId) as { json?: string } | undefined;
      if (!row?.json) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      const existing = JSON.parse(row.json) as CharacterLabJobRecord;
      const previousState = existing.state;
      const candidate = structuredClone(existing);
      updater(candidate);

      if (!isMonotonicTransitionAllowed(previousState, candidate.state)) {
        // Ignore stale or out-of-order state regressions idempotently
        candidate.state = previousState;
      }

      candidate.updatedAt = Date.now();
      this.db
        .prepare(
          'UPDATE jobs SET state = ?, request_id = ?, updated_at = ?, reserved_cost_usd = ?, json = ? WHERE id = ?',
        )
        .run(
          candidate.state,
          candidate.requestId,
          candidate.updatedAt,
          candidate.reservedCostUsd,
          JSON.stringify(candidate),
          candidate.id,
        );
      this.db.exec('COMMIT;');
      return candidate;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  public recordWebhookDeliveryIfNew(
    requestId: string,
    signatureHash: string,
    receivedAt: number,
  ): boolean {
    if (!this.db) return false;
    const deliveryKey = `${requestId}:${signatureHash}`;
    const result = this.db
      .prepare(
        'INSERT OR IGNORE INTO webhook_deliveries (delivery_key, request_id, received_at) VALUES (?, ?, ?)',
      )
      .run(deliveryKey, requestId, receivedAt);
    return result.changes === 1;
  }

  public getDailySpendingSummary(now = Date.now()): DailySpendingSummary {
    const dayKey = getUtcDayKey(now);
    if (!this.db) {
      return {
        dayKey,
        rodinCountToday: 0,
        riggingCountToday: 0,
        totalReservedSpendUsd: 0,
        activeUnresolvedCount: 0,
      };
    }

    const todayRows = this.db
      .prepare('SELECT endpoint, state, reserved_cost_usd FROM jobs WHERE day_key = ?')
      .all(dayKey) as Array<{
      endpoint: CharacterLabEndpoint;
      state: CharacterLabJobState;
      reserved_cost_usd: number;
    }>;

    let rodinCountToday = 0;
    let riggingCountToday = 0;
    let totalReservedSpendUsd = 0;

    for (const r of todayRows) {
      if (!BILLABLE_RESERVATION_STATES.has(r.state)) continue;
      if (r.endpoint === RODIN_V25_ENDPOINT) rodinCountToday += 1;
      if (r.endpoint === MESHY_RIGGING_ENDPOINT) riggingCountToday += 1;
      totalReservedSpendUsd += Number(r.reserved_cost_usd) || 0;
    }

    const activeRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM jobs WHERE state IN ('SUBMITTING', 'SUBMISSION_UNKNOWN', 'IN_QUEUE', 'IN_PROGRESS')`,
      )
      .get() as { cnt?: number } | undefined;

    return {
      dayKey,
      rodinCountToday,
      riggingCountToday,
      totalReservedSpendUsd: Number(totalReservedSpendUsd.toFixed(4)),
      activeUnresolvedCount: activeRow?.cnt ?? 0,
    };
  }

  public close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore close errors
      }
      this.db = null;
    }
  }
}

export function appendJobAudit(
  job: CharacterLabJobRecord,
  operatorId: string,
  action: string,
  detail: string,
): void {
  const entry: CharacterLabAuditEntry = {
    timestamp: Date.now(),
    operatorId,
    action,
    detail,
  };
  job.auditTrail.push(entry);
  if (job.auditTrail.length > 50) {
    job.auditTrail = job.auditTrail.slice(-50);
  }
}

export function upsertCachedArtifact(
  job: CharacterLabJobRecord,
  artifact: LocalCachedArtifact,
): void {
  const idx = job.cachedArtifacts.findIndex(
    (a) => a.kind === artifact.kind && a.fileName === artifact.fileName,
  );
  if (idx >= 0) {
    job.cachedArtifacts[idx] = artifact;
  } else {
    job.cachedArtifacts.push(artifact);
  }
}

export function isActiveUnresolvedState(state: CharacterLabJobState): boolean {
  return ACTIVE_UNRESOLVED_STATES.has(state);
}
