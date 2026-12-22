import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  getTrustedClientIp,
  SlidingWindowRateLimiter,
  timingSafeStringMatch,
} from './security.ts';

export interface OperatorSession {
  sessionId: string;
  operatorId: string;
  authMode: 'env_passcode' | 'local_bootstrap';
  createdAt: number;
  expiresAt: number;
}

interface PersistedBootstrapOperator {
  operatorId: string;
  saltHex: string;
  hashHex: string;
  claimedAt: number;
}

export interface AuthManagerOptions {
  dataDir: string;
  getEnvPasscode?: () => string | undefined;
  getNodeEnv?: () => string | undefined;
  getAllowLocalBootstrap?: () => boolean;
  sessionTtlMs?: number;
  maxFailedAttemptsPerWindow?: number;
  failedAttemptWindowMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
/** Canonical server-assigned identity for CHARACTER_LAB_PASSCODE authentication. */
export const CANONICAL_ENV_OPERATOR_ID = 'operator_admin';

function normalizeBootstrapOperatorId(raw: unknown): string {
  if (typeof raw !== 'string') return 'operator_local';
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 40) {
    return 'operator_local';
  }
  return cleaned;
}

export class CharacterLabAuthManager {
  private readonly operatorFile: string;
  private readonly getEnvPasscode: () => string | undefined;
  private readonly getNodeEnv: () => string | undefined;
  private readonly getAllowLocalBootstrap: () => boolean;
  private readonly sessionTtlMs: number;
  private readonly sessions = new Map<string, OperatorSession>();
  private readonly failedLoginLimiter: SlidingWindowRateLimiter;

  constructor(options: AuthManagerOptions) {
    this.operatorFile = path.join(options.dataDir, 'character-lab-operator.json');
    this.getEnvPasscode =
      options.getEnvPasscode ?? (() => process.env.CHARACTER_LAB_PASSCODE);
    this.getNodeEnv = options.getNodeEnv ?? (() => process.env.NODE_ENV);
    this.getAllowLocalBootstrap =
      options.getAllowLocalBootstrap ??
      (() => process.env.CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP === 'true');
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.failedLoginLimiter = new SlidingWindowRateLimiter(
      options.maxFailedAttemptsPerWindow ?? 8,
      options.failedAttemptWindowMs ?? 15 * 60 * 1000,
    );
    fs.mkdirSync(options.dataDir, { recursive: true });
  }

  public isProductionMode(): boolean {
    return (this.getNodeEnv() ?? '').trim().toLowerCase() === 'production';
  }

  public isEnvPasscodeConfigured(): boolean {
    const envPass = this.getEnvPasscode()?.trim();
    return Boolean(envPass && envPass.length > 0);
  }

  /**
   * Production fail-closed lock:
   * In production, Character Lab is locked completely unless CHARACTER_LAB_PASSCODE is set.
   * Public broadcast routes remain unaffected.
   */
  public isLabLocked(): boolean {
    if (this.isProductionMode() && !this.isEnvPasscodeConfigured()) {
      return true;
    }
    if (
      !this.isEnvPasscodeConfigured() &&
      !this.getAllowLocalBootstrap() &&
      this.readBootstrapRecord() === null
    ) {
      return true;
    }
    return false;
  }

  public getLockReason(): string | null {
    if (this.isProductionMode() && !this.isEnvPasscodeConfigured()) {
      return 'CHARACTER_LAB_PASSCODE is required in production. Character Lab is locked (public broadcast remains operational).';
    }
    if (
      !this.isEnvPasscodeConfigured() &&
      !this.getAllowLocalBootstrap() &&
      this.readBootstrapRecord() === null
    ) {
      return 'Set CHARACTER_LAB_PASSCODE in server environment, or set CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP=true for local development only.';
    }
    return null;
  }

  /**
   * Unauthenticated bootstrap claiming is STRICTLY disabled in production,
   * and in local development is only allowed when CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP=true.
   */
  public canBootstrapClaim(): boolean {
    if (this.isProductionMode()) {
      return false;
    }
    if (this.isEnvPasscodeConfigured()) {
      return false;
    }
    if (!this.getAllowLocalBootstrap()) {
      return false;
    }
    return this.readBootstrapRecord() === null;
  }

  /** Backwards-compatible alias for auth/status responses. */
  public requiresBootstrapClaim(): boolean {
    return this.canBootstrapClaim();
  }

  private readBootstrapRecord(): PersistedBootstrapOperator | null {
    if (!fs.existsSync(this.operatorFile)) return null;
    try {
      const raw = fs.readFileSync(this.operatorFile, 'utf8');
      const parsed = JSON.parse(raw) as PersistedBootstrapOperator;
      if (
        typeof parsed.operatorId === 'string' &&
        typeof parsed.saltHex === 'string' &&
        typeof parsed.hashHex === 'string'
      ) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  public claimBootstrapOperator(
    rawOperatorId: unknown,
    rawPasscode: unknown,
  ): { token: string; session: OperatorSession } {
    if (this.isProductionMode()) {
      throw Object.assign(
        new Error(
          'Bootstrap operator claiming is permanently disabled in production. Configure CHARACTER_LAB_PASSCODE on the server.',
        ),
        { status: 403, code: 'CHARACTER_LAB_LOCKED' },
      );
    }

    if (!this.getAllowLocalBootstrap()) {
      throw Object.assign(
        new Error(
          'Local bootstrap operator claiming is disabled. Set CHARACTER_LAB_PASSCODE or enable CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP=true in local development.',
        ),
        { status: 403, code: 'FORBIDDEN' },
      );
    }

    if (!this.canBootstrapClaim()) {
      throw Object.assign(
        new Error(
          'Operator bootstrap claim is locked because an operator credential is already configured.',
        ),
        { status: 403, code: 'FORBIDDEN' },
      );
    }

    if (typeof rawPasscode !== 'string' || rawPasscode.trim().length < 10) {
      throw Object.assign(
        new Error('Operator passcode must be at least 10 characters long.'),
        { status: 400, code: 'UNAUTHORIZED' },
      );
    }

    const operatorId = normalizeBootstrapOperatorId(rawOperatorId);
    const salt = crypto.randomBytes(16);
    const derived = crypto.scryptSync(rawPasscode.trim(), salt, 64);

    const record: PersistedBootstrapOperator = {
      operatorId,
      saltHex: salt.toString('hex'),
      hashHex: derived.toString('hex'),
      claimedAt: Date.now(),
    };

    fs.writeFileSync(this.operatorFile, JSON.stringify(record, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });

    return this.issueSession(operatorId, 'local_bootstrap');
  }

  /**
   * Authenticates an operator and binds the session strictly to the canonical
   * server-assigned operator identity. Caller-supplied `operatorId` cannot spoof
   * or alter the server-assigned identity.
   */
  public login(
    rawPasscode: unknown,
    clientIp = 'unknown',
  ): { token: string; session: OperatorSession } {
    if (this.isLabLocked()) {
      throw Object.assign(
        new Error(
          this.getLockReason() ??
            'Character Lab is locked because server operator credentials are not configured.',
        ),
        { status: 503, code: 'CHARACTER_LAB_LOCKED' },
      );
    }

    const attemptCheck = this.failedLoginLimiter.consume(`login:${clientIp}`);
    if (!attemptCheck.allowed) {
      throw Object.assign(
        new Error(
          `Too many authentication attempts. Retry in ${attemptCheck.retryAfterSec}s.`,
        ),
        {
          status: 429,
          code: 'RATE_LIMITED',
          retryAfterSec: attemptCheck.retryAfterSec,
        },
      );
    }

    if (typeof rawPasscode !== 'string' || rawPasscode.trim().length === 0) {
      throw Object.assign(new Error('Operator passcode is required.'), {
        status: 401,
        code: 'UNAUTHORIZED',
      });
    }

    const passcode = rawPasscode.trim();
    const envPass = this.getEnvPasscode()?.trim();

    if (envPass && envPass.length > 0) {
      if (!timingSafeStringMatch(passcode, envPass)) {
        throw Object.assign(new Error('Invalid operator passcode.'), {
          status: 401,
          code: 'UNAUTHORIZED',
        });
      }
      // Strictly bind to canonical server identity — never trust caller-supplied operatorId
      return this.issueSession(CANONICAL_ENV_OPERATOR_ID, 'env_passcode');
    }

    // Non-production local bootstrap credential fallback (never reachable in production)
    if (this.isProductionMode()) {
      throw Object.assign(
        new Error(
          'CHARACTER_LAB_PASSCODE is required in production. Character Lab is locked.',
        ),
        { status: 503, code: 'CHARACTER_LAB_LOCKED' },
      );
    }

    const bootstrap = this.readBootstrapRecord();
    if (!bootstrap) {
      throw Object.assign(
        new Error(
          'No local operator credential claimed. Configure CHARACTER_LAB_PASSCODE or enable CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP=true.',
        ),
        { status: 401, code: 'UNAUTHORIZED' },
      );
    }

    const salt = Buffer.from(bootstrap.saltHex, 'hex');
    const expectedHash = Buffer.from(bootstrap.hashHex, 'hex');
    const candidateHash = crypto.scryptSync(passcode, salt, 64);

    if (
      expectedHash.length !== candidateHash.length ||
      !crypto.timingSafeEqual(expectedHash, candidateHash)
    ) {
      throw Object.assign(new Error('Invalid operator passcode.'), {
        status: 401,
        code: 'UNAUTHORIZED',
      });
    }

    // Strictly bind to stored bootstrap operatorId
    return this.issueSession(bootstrap.operatorId, 'local_bootstrap');
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  }

  public issueSession(
    operatorId: string,
    authMode: 'env_passcode' | 'local_bootstrap' = 'env_passcode',
  ): {
    token: string;
    session: OperatorSession;
  } {
    this.pruneExpiredSessions();
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const session: OperatorSession = {
      sessionId: `ses_${crypto.randomBytes(8).toString('hex')}`,
      operatorId,
      authMode,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    this.sessions.set(this.hashToken(token), session);
    return { token, session };
  }

  public verifyBearerHeader(authHeader: string | undefined): OperatorSession | null {
    if (this.isLabLocked()) {
      return null;
    }
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (token.length < 32) return null;

    const key = this.hashToken(token);
    const session = this.sessions.get(key);
    if (!session) return null;

    if (Date.now() >= session.expiresAt) {
      this.sessions.delete(key);
      return null;
    }
    return session;
  }

  public revokeBearerHeader(authHeader: string | undefined): boolean {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) return false;
    return this.sessions.delete(this.hashToken(token));
  }

  public revokeAllSessionsForOperator(operatorId: string): number {
    let count = 0;
    for (const [k, s] of this.sessions.entries()) {
      if (s.operatorId === operatorId) {
        this.sessions.delete(k);
        count += 1;
      }
    }
    return count;
  }

  public getActiveSessionCount(): number {
    this.pruneExpiredSessions();
    return this.sessions.size;
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions.entries()) {
      if (now >= s.expiresAt) {
        this.sessions.delete(k);
      }
    }
  }

  public getClientIp(req: Request): string {
    return getTrustedClientIp(req);
  }

  public requireAuth = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (this.isLabLocked()) {
      res.status(503).json({
        error: {
          code: 'CHARACTER_LAB_LOCKED',
          message:
            this.getLockReason() ??
            'Character Lab is locked until server operator authentication is configured.',
          remedy:
            'Configure CHARACTER_LAB_PASSCODE on the server environment.',
          retryable: false,
        },
      });
      return;
    }

    const session = this.verifyBearerHeader(req.headers.authorization);
    if (!session) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message:
            'Authentication required. Sign in to RPSN Character Lab with your server operator passcode.',
          remedy: 'Authenticate via the Character Lab operator gate.',
          retryable: false,
        },
      });
      return;
    }
    (req as Request & { operatorSession: OperatorSession }).operatorSession =
      session;
    next();
  };
}
