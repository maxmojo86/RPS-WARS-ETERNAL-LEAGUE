import type {
  ActiveCommentatorPointer,
  CharacterLabConfigResponse,
  CharacterLabEndpoint,
  CharacterLabJobError,
  CharacterLabJobRecord,
  CommentatorAssetManifest,
  GlbInspectionReport,
  LocalCachedArtifact,
  PublicBroadcastCommentatorAssetsResponse,
  ServerApprovalRecord,
  UploadedReferenceImage,
} from '../shared/characterLabTypes';
import type { BroadcastSpeakerId } from '../types/league';

export interface AuthStatusResponse {
  authenticated: boolean;
  operatorId: string | null;
  authMode: 'env_passcode' | 'local_bootstrap' | null;
  expiresAt: number | null;
  environmentMode: 'production' | 'development';
  locked: boolean;
  lockReason: string | null;
  envPasscodeConfigured: boolean;
  requiresBootstrapClaim: boolean;
  canBootstrapClaim: boolean;
}

export interface OperatorDiagnosticsResponse {
  environmentMode: 'production' | 'development';
  nodeVersion: string;
  storageBackend: string;
  storageDurable: boolean;
  storeHealthy: boolean;
  storeError: string | null;
  activeSessionCount: number;
  falKeyConfigured: boolean;
  webhookConfigured: boolean;
  envRodinEnabled: boolean;
  envRiggingEnabled: boolean;
  uiDisarmed: boolean;
  liveImportedCommentatorsEnabled: boolean;
  dailySpending: {
    dayKey: string;
    rodinCountToday: number;
    riggingCountToday: number;
    totalReservedSpendUsd: number;
    activeUnresolvedCount: number;
  };
  limits: {
    rodinDailyLimit: number;
    riggingDailyLimit: number;
    dailyBudgetUsd: number;
    maxGlbBytes: number;
  };
  sdkRetryPolicyNote: string;
  recentAuditEvents: Array<{
    jobId: string;
    endpoint: string;
    commentatorId: string;
    timestamp: number;
    operatorId: string;
    action: string;
    detail: string;
  }>;
}

export class CharacterLabApiError extends Error {
  public readonly status: number;
  public readonly details?: CharacterLabJobError;
  public readonly existingJob?: CharacterLabJobRecord;

  constructor(
    status: number,
    message: string,
    details?: CharacterLabJobError,
    existingJob?: CharacterLabJobRecord,
  ) {
    super(message);
    this.name = 'CharacterLabApiError';
    this.status = status;
    this.details = details;
    this.existingJob = existingJob;
  }
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as {
    error?: CharacterLabJobError;
    existingJob?: CharacterLabJobRecord;
  } & T;
  if (!res.ok) {
    throw new CharacterLabApiError(
      res.status,
      data.error?.message ?? `Request failed with HTTP ${res.status}`,
      data.error,
      data.existingJob,
    );
  }
  return data;
}

function authHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export const characterLabApi = {
  async getAuthStatus(token: string | null): Promise<AuthStatusResponse> {
    const res = await fetch('/api/character-lab/auth/status', {
      headers: authHeaders(token),
    });
    return parseJsonResponse<AuthStatusResponse>(res);
  },

  async claimBootstrap(
    operatorId: string,
    passcode: string,
  ): Promise<{ token: string; operatorId: string; expiresAt: number }> {
    const res = await fetch('/api/character-lab/auth/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operatorId, passcode }),
    });
    return parseJsonResponse(res);
  },

  async login(
    passcode: string,
  ): Promise<{
    token: string;
    operatorId: string;
    authMode: string;
    expiresAt: number;
  }> {
    const res = await fetch('/api/character-lab/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    return parseJsonResponse(res);
  },

  async logout(token: string | null): Promise<void> {
    await fetch('/api/character-lab/auth/logout', {
      method: 'POST',
      headers: authHeaders(token),
    }).catch(() => undefined);
  },

  async revokeAllSessions(token: string): Promise<{ revokedCount: number }> {
    const res = await fetch('/api/character-lab/auth/revoke-all', {
      method: 'POST',
      headers: authHeaders(token),
    });
    return parseJsonResponse(res);
  },

  async getConfig(token: string): Promise<CharacterLabConfigResponse> {
    const res = await fetch('/api/character-lab/config', {
      headers: authHeaders(token),
    });
    return parseJsonResponse(res);
  },

  async setUiDisarmed(
    token: string,
    uiDisarmed: boolean,
  ): Promise<{
    ok: boolean;
    uiDisarmed: boolean;
    envRodinEnabled: boolean;
    envRiggingEnabled: boolean;
  }> {
    const res = await fetch('/api/character-lab/config/cost-controls', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(token),
      },
      body: JSON.stringify({ uiDisarmed }),
    });
    return parseJsonResponse(res);
  },

  async uploadReferenceImage(
    token: string,
    commentatorId: BroadcastSpeakerId,
    file: File,
  ): Promise<{ upload: UploadedReferenceImage }> {
    const form = new FormData();
    form.append('commentatorId', commentatorId);
    form.append('file', file, file.name);
    const res = await fetch('/api/character-lab/upload', {
      method: 'POST',
      headers: authHeaders(token),
      body: form,
    });
    return parseJsonResponse(res);
  },

  async issueApproval(
    token: string,
    payload: {
      endpoint: CharacterLabEndpoint;
      commentatorId: BroadcastSpeakerId;
      uploadIds?: string[];
      sourceAssetVersion?: number;
      settings: Record<string, unknown>;
    },
  ): Promise<{
    approval: ServerApprovalRecord;
    quotedCostUsd: number;
  }> {
    const res = await fetch('/api/character-lab/approvals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(token),
      },
      body: JSON.stringify(payload),
    });
    return parseJsonResponse(res);
  },

  async submitRodinGeneration(
    token: string,
    payload: {
      approvalId: string;
      commentatorId: BroadcastSpeakerId;
      uploadIds: string[];
      settings: Record<string, unknown>;
    },
  ): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch('/api/character-lab/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(token),
      },
      body: JSON.stringify(payload),
    });
    return parseJsonResponse(res);
  },

  async submitMeshyRigging(
    token: string,
    payload: {
      approvalId: string;
      commentatorId: BroadcastSpeakerId;
      sourceAssetVersion: number;
      settings: Record<string, unknown>;
    },
  ): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch('/api/character-lab/rig', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(token),
      },
      body: JSON.stringify(payload),
    });
    return parseJsonResponse(res);
  },

  async listJobs(token: string): Promise<{ jobs: CharacterLabJobRecord[] }> {
    const res = await fetch('/api/character-lab/jobs', {
      headers: authHeaders(token),
    });
    return parseJsonResponse(res);
  },

  async getJob(
    token: string,
    jobId: string,
    poll = true,
  ): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}${poll ? '?poll=1' : ''}`,
      { headers: authHeaders(token) },
    );
    return parseJsonResponse(res);
  },

  async reconcileJob(
    token: string,
    jobId: string,
    payload: {
      action: 'attach_request_id' | 'confirm_not_enqueued';
      requestId?: string;
      reason?: string;
    },
  ): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}/reconcile`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
        body: JSON.stringify(payload),
      },
    );
    return parseJsonResponse(res);
  },

  async fetchPrivateJobArtifact(
    token: string,
    jobId: string,
    kind?: LocalCachedArtifact['kind'],
  ): Promise<ArrayBuffer> {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}/artifact${query}`,
      { headers: authHeaders(token) },
    );
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as {
        error?: CharacterLabJobError;
      };
      throw new CharacterLabApiError(
        res.status,
        errData.error?.message ?? `Artifact fetch failed (HTTP ${res.status})`,
        errData.error,
      );
    }
    return res.arrayBuffer();
  },

  async fetchPublicVersionGlb(modelPath: string): Promise<ArrayBuffer> {
    const res = await fetch(modelPath, { method: 'GET' });
    if (!res.ok) {
      throw new Error(`Could not load immutable asset (${res.status}).`);
    }
    return res.arrayBuffer();
  },

  async approveJobAsset(
    token: string,
    jobId: string,
    options: {
      artifactKind?: LocalCachedArtifact['kind'];
      activateImmediately?: boolean;
    } = {},
  ): Promise<{
    manifest: CommentatorAssetManifest;
    pointer: ActiveCommentatorPointer | null;
    inspection: GlbInspectionReport;
    job: CharacterLabJobRecord;
  }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}/approve-asset`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
        body: JSON.stringify(options),
      },
    );
    return parseJsonResponse(res);
  },

  async activateVersion(
    token: string,
    commentatorId: BroadcastSpeakerId,
    version: number,
  ): Promise<{ pointer: ActiveCommentatorPointer }> {
    const res = await fetch(
      `/api/character-lab/assets/${encodeURIComponent(commentatorId)}/activate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
        body: JSON.stringify({ version }),
      },
    );
    return parseJsonResponse(res);
  },

  async rollbackVersion(
    token: string,
    commentatorId: BroadcastSpeakerId,
    targetVersion?: number,
  ): Promise<{ pointer: ActiveCommentatorPointer }> {
    const res = await fetch(
      `/api/character-lab/assets/${encodeURIComponent(commentatorId)}/rollback`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
        body: JSON.stringify(
          targetVersion !== undefined ? { targetVersion } : {},
        ),
      },
    );
    return parseJsonResponse(res);
  },

  async getDiagnostics(token: string): Promise<OperatorDiagnosticsResponse> {
    const res = await fetch('/api/character-lab/diagnostics', {
      headers: authHeaders(token),
    });
    return parseJsonResponse(res);
  },

  async getPublicBroadcastAssets(): Promise<PublicBroadcastCommentatorAssetsResponse> {
    const res = await fetch('/api/broadcast/commentator-assets');
    return parseJsonResponse(res);
  },
};
