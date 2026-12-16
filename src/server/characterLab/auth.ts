import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { timingSafeStringMatch } from './security.ts';

export interface OperatorSession {
  operatorId: string;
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
  sessionTtlMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const ENV_OPERATOR_ID = 'operator_primary';

function normalizeOperatorId(raw: unknown): string {
  if (typeof raw !== 'string') return ENV_OPERATOR_ID;
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 40) {
    return ENV_OPERATOR_ID;
  }
  return cleaned;
}

export class CharacterLabAuthManager {
  private readonly operatorFile: string;
  private readonly getEnvPasscode: () => string | undefined;
  private readonly sessionTtlMs: number;
  private readonly sessions = new Map<string, OperatorSession>();

  constructor(options: AuthManagerOptions) {
    this.operatorFile = path.join(options.dataDir, 'character-lab-operator.json');
    this.getEnvPasscode =
      options.getEnvPasscode ?? (() => process.env.CHARACTER_LAB_PASSCODE);
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    fs.mkdirSync(options.dataDir, { recursive: true });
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

  public requiresBootstrapClaim(): boolean {
    const envPass = this.getEnvPasscode()?.trim();
    if (envPass && envPass.length > 0) {
      return false;
    }
    return this.readBootstrapRecord() === null;
  }

  public isEnvPasscodeConfigured(): boolean {
    const envPass = this.getEnvPasscode()?.trim();
    return Boolean(envPass && envPass.length > 0);
  }

  public claimBootstrapOperator(
    rawOperatorId: unknown,
    rawPasscode: unknown,
  ): { token: string; session: OperatorSession } {
    if (!this.requiresBootstrapClaim()) {
      throw Object.assign(
        new Error(
          'Operator bootstrap claim is locked because an operator credential is already configured.',
        ),
        { status: 403, code: 'FORBIDDEN' },
      );
    }

    if (typeof rawPasscode !== 'string' || rawPasscode.trim().length < 8) {
      throw Object.assign(
        new Error('Operator passcode must be at least 8 characters long.'),
        { status: 400, code: 'UNAUTHORIZED' },
      );
    }

    const operatorId = normalizeOperatorId(rawOperatorId);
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

    return this.issueSession(operatorId);
  }

  public login(
    rawOperatorId: unknown,
    rawPasscode: unknown,
  ): { token: string; session: OperatorSession } {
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
      const operatorId = normalizeOperatorId(rawOperatorId);
      return this.issueSession(operatorId);
    }

    const bootstrap = this.readBootstrapRecord();
    if (!bootstrap) {
      throw Object.assign(
        new Error(
          'No operator credential claimed yet. Complete the one-time operator bootstrap claim first.',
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

    const requestedOp =
      typeof rawOperatorId === 'string' && rawOperatorId.trim().length >= 3
        ? normalizeOperatorId(rawOperatorId)
        : bootstrap.operatorId;

    if (requestedOp !== bootstrap.operatorId) {
      throw Object.assign(new Error('Invalid operator identity or passcode.'), {
        status: 401,
        code: 'UNAUTHORIZED',
      });
    }

    return this.issueSession(bootstrap.operatorId);
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  }

  public issueSession(operatorId: string): {
    token: string;
    session: OperatorSession;
  } {
    this.pruneExpiredSessions();
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const session: OperatorSession = {
      operatorId,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    this.sessions.set(this.hashToken(token), session);
    return { token, session };
  }

  public verifyBearerHeader(authHeader: string | undefined): OperatorSession | null {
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

  public revokeBearerHeader(authHeader: string | undefined): void {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return;
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) return;
    this.sessions.delete(this.hashToken(token));
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions.entries()) {
      if (now >= s.expiresAt) {
        this.sessions.delete(k);
      }
    }
  }

  public requireAuth = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    const session = this.verifyBearerHeader(req.headers.authorization);
    if (!session) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message:
            'Authentication required. Sign in to RPSN Character Lab with your operator passcode.',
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
