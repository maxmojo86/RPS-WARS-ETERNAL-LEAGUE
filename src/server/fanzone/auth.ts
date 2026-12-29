import crypto from 'node:crypto';
import type { Request } from 'express';
import type { CommercialAdminAuthStatus } from '../../shared/fanzoneTypes.ts';

interface CommercialSession {
  tokenHash: string;
  actor: string;
  expiresAtMs: number;
}

interface LoginRateBucket {
  attempts: number;
  windowStartMs: number;
  blockedUntilMs: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 10;
const RATE_BLOCK_MS = 15 * 60 * 1000;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Independent server-side authentication for RPSN Commercial Manager.
 * Strictly separated from Character Lab credentials, routes, and sessions.
 */
export class CommercialAdminAuthManager {
  private readonly sessions = new Map<string, CommercialSession>();
  private readonly loginBuckets = new Map<string, LoginRateBucket>();
  private readonly passcodeOverride?: string;
  private readonly productionOverride?: boolean;
  private readonly allowLocalBootstrapOverride?: boolean;

  constructor(opts?: {
    passcode?: string;
    productionMode?: boolean;
    allowLocalBootstrap?: boolean;
  }) {
    this.passcodeOverride = opts?.passcode;
    this.productionOverride = opts?.productionMode;
    this.allowLocalBootstrapOverride = opts?.allowLocalBootstrap;
  }

  public isProductionMode(): boolean {
    if (this.productionOverride !== undefined) return this.productionOverride;
    return process.env.NODE_ENV === 'production';
  }

  public getConfiguredPasscode(): string | null {
    const raw =
      this.passcodeOverride !== undefined
        ? this.passcodeOverride
        : process.env.COMMERCIAL_ADMIN_PASSCODE ?? '';
    const trimmed = raw.trim();
    return trimmed.length >= 6 ? trimmed : null;
  }

  public isLocalBootstrapAllowed(): boolean {
    if (this.isProductionMode()) return false;
    if (this.allowLocalBootstrapOverride !== undefined) {
      return this.allowLocalBootstrapOverride;
    }
    const raw = (process.env.COMMERCIAL_ADMIN_ALLOW_LOCAL_BOOTSTRAP ?? 'true')
      .trim()
      .toLowerCase();
    return raw !== 'false' && raw !== '0';
  }

  public getClientKey(req: Request): string {
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  public extractBearerToken(req: Request): string | null {
    const header = req.headers.authorization;
    if (!header || typeof header !== 'string') return null;
    if (!header.startsWith('Bearer ')) return null;
    const token = header.slice(7).trim();
    return token.length >= 16 ? token : null;
  }

  public validateRequest(req: Request): CommercialSession | null {
    this.pruneExpired();
    const token = this.extractBearerToken(req);
    if (!token) return null;
    const hash = sha256Hex(token);
    const session = this.sessions.get(hash);
    if (!session || session.expiresAtMs <= Date.now()) {
      this.sessions.delete(hash);
      return null;
    }
    return session;
  }

  public getStatus(req: Request): CommercialAdminAuthStatus {
    const session = this.validateRequest(req);
    const productionMode = this.isProductionMode();
    const passcodeConfigured = Boolean(this.getConfiguredPasscode());
    const bootstrapAvailable = !productionMode && !passcodeConfigured && this.isLocalBootstrapAllowed();

    let message = 'Sign in with COMMERCIAL_ADMIN_PASSCODE to access RPSN Commercial Manager.';
    if (session) {
      message = `Authenticated as ${session.actor}.`;
    } else if (productionMode && !passcodeConfigured) {
      message =
        'Commercial Manager is locked in production until COMMERCIAL_ADMIN_PASSCODE is configured on the server.';
    } else if (bootstrapAvailable) {
      message =
        'Local development mode: click Claim Local Operator Session or configure COMMERCIAL_ADMIN_PASSCODE.';
    }

    return {
      authenticated: Boolean(session),
      productionMode,
      passcodeConfigured,
      bootstrapAvailable,
      actor: session?.actor ?? null,
      message,
    };
  }

  public loginWithPasscode(
    req: Request,
    passcode: string,
    actorName = 'commercial-operator',
  ): { ok: true; token: string; actor: string; expiresAt: string } | { ok: false; status: number; message: string } {
    const key = this.getClientKey(req);
    const now = Date.now();
    const bucket = this.loginBuckets.get(key);
    if (bucket && bucket.blockedUntilMs > now) {
      return {
        ok: false,
        status: 429,
        message: 'Too many failed Commercial Manager login attempts. Try again later.',
      };
    }

    const expected = this.getConfiguredPasscode();
    if (!expected) {
      return {
        ok: false,
        status: 403,
        message: this.isProductionMode()
          ? 'COMMERCIAL_ADMIN_PASSCODE is not configured in production.'
          : 'No passcode configured. Use local operator bootstrap or set COMMERCIAL_ADMIN_PASSCODE.',
      };
    }

    if (!passcode || !timingSafeEqualStrings(passcode.trim(), expected)) {
      const nextBucket: LoginRateBucket =
        !bucket || now - bucket.windowStartMs > RATE_WINDOW_MS
          ? { attempts: 1, windowStartMs: now, blockedUntilMs: 0 }
          : {
              attempts: bucket.attempts + 1,
              windowStartMs: bucket.windowStartMs,
              blockedUntilMs:
                bucket.attempts + 1 >= RATE_MAX_ATTEMPTS ? now + RATE_BLOCK_MS : 0,
            };
      this.loginBuckets.set(key, nextBucket);
      return {
        ok: false,
        status: 401,
        message: 'Invalid Commercial Manager passcode.',
      };
    }

    this.loginBuckets.delete(key);
    return this.issueSession(actorName);
  }

  public claimLocalBootstrap(
    actorName = 'local-commercial-operator',
  ): { ok: true; token: string; actor: string; expiresAt: string } | { ok: false; status: number; message: string } {
    if (this.isProductionMode()) {
      return {
        ok: false,
        status: 403,
        message: 'Local bootstrap is permanently disabled in production.',
      };
    }
    if (this.getConfiguredPasscode()) {
      return {
        ok: false,
        status: 403,
        message: 'COMMERCIAL_ADMIN_PASSCODE is set; passcode login is required.',
      };
    }
    if (!this.isLocalBootstrapAllowed()) {
      return {
        ok: false,
        status: 403,
        message: 'Local bootstrap is disabled by configuration.',
      };
    }
    return this.issueSession(actorName);
  }

  public revokeRequest(req: Request): void {
    const token = this.extractBearerToken(req);
    if (!token) return;
    this.sessions.delete(sha256Hex(token));
  }

  private issueSession(actorName: string): {
    ok: true;
    token: string;
    actor: string;
    expiresAt: string;
  } {
    const cleanActor = actorName.trim().slice(0, 48) || 'commercial-operator';
    const token = `rpsn_cm_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAtMs = Date.now() + SESSION_TTL_MS;
    this.sessions.set(sha256Hex(token), {
      tokenHash: sha256Hex(token),
      actor: cleanActor,
      expiresAtMs,
    });
    return {
      ok: true,
      token,
      actor: cleanActor,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [hash, session] of this.sessions.entries()) {
      if (session.expiresAtMs <= now) {
        this.sessions.delete(hash);
      }
    }
  }
}
