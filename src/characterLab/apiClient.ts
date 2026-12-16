import {
  CHARACTER_LAB_APPROVAL_TOKEN,
  type CharacterLabConfigResponse,
  type CharacterLabJobError,
  type CharacterLabJobRecord,
  type CommentatorAssetManifest,
  type GlbInspectionReport,
  type RodinV25Input,
  type UploadedReferenceImage,
} from '../shared/characterLabTypes';
import type { BroadcastSpeakerId } from '../types/league';

export class CharacterLabApiError extends Error {
  public readonly code: string;
  public readonly remedy: string;
  public readonly httpStatus: number;
  public readonly job?: CharacterLabJobRecord;

  constructor(params: {
    code: string;
    message: string;
    remedy: string;
    httpStatus: number;
    job?: CharacterLabJobRecord;
  }) {
    super(params.message);
    this.name = 'CharacterLabApiError';
    this.code = params.code;
    this.remedy = params.remedy;
    this.httpStatus = params.httpStatus;
    this.job = params.job;
  }
}

export interface AuthStatusResponse {
  authenticated: boolean;
  operatorId: string | null;
  expiresAt: number | null;
  requiresBootstrapClaim: boolean;
  envPasscodeConfigured: boolean;
}

async function parseApiJson<T>(res: Response): Promise<T> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // Non-JSON error response
  }

  if (!res.ok) {
    const obj = (payload ?? {}) as {
      error?: CharacterLabJobError;
      job?: CharacterLabJobRecord;
    };
    throw new CharacterLabApiError({
      code: obj.error?.code ?? `HTTP_${res.status}`,
      message:
        obj.error?.message ?? `Request failed with HTTP ${res.status}.`,
      remedy:
        obj.error?.remedy ??
        'Verify your operator session and server configuration.',
      httpStatus: res.status,
      job: obj.job,
    });
  }

  return payload as T;
}

function authHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export const characterLabApi = {
  async getAuthStatus(token: string | null): Promise<AuthStatusResponse> {
    const res = await fetch('/api/character-lab/auth/status', {
      headers: authHeaders(token),
    });
    return parseApiJson<AuthStatusResponse>(res);
  },

  async claimOperator(
    operatorId: string,
    passcode: string,
  ): Promise<{ token: string; operatorId: string; expiresAt: number }> {
    const res = await fetch('/api/character-lab/auth/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operatorId, passcode }),
    });
    return parseApiJson(res);
  },

  async login(
    operatorId: string,
    passcode: string,
  ): Promise<{ token: string; operatorId: string; expiresAt: number }> {
    const res = await fetch('/api/character-lab/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operatorId, passcode }),
    });
    return parseApiJson(res);
  },

  async logout(token: string | null): Promise<void> {
    await fetch('/api/character-lab/auth/logout', {
      method: 'POST',
      headers: authHeaders(token),
    });
  },

  async getConfig(token: string): Promise<CharacterLabConfigResponse> {
    const res = await fetch('/api/character-lab/config', {
      headers: authHeaders(token),
    });
    return parseApiJson<CharacterLabConfigResponse>(res);
  },

  async setCostControlMasterSwitch(
    token: string,
    generationMasterEnabled: boolean,
  ): Promise<{ generationMasterEnabled: boolean }> {
    const res = await fetch('/api/character-lab/config/cost-controls', {
      method: 'POST',
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generationMasterEnabled }),
    });
    return parseApiJson(res);
  },

  uploadReferenceImage(params: {
    token: string;
    commentatorId: BroadcastSpeakerId;
    file: File;
    onProgress?: (percent: number) => void;
  }): Promise<{ upload: UploadedReferenceImage }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/character-lab/upload', true);
      xhr.setRequestHeader('Authorization', `Bearer ${params.token}`);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && params.onProgress) {
          const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
          params.onProgress(pct);
        }
      };

      xhr.onload = () => {
        let parsed: {
          upload?: UploadedReferenceImage;
          error?: CharacterLabJobError;
        } = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          // ignore parse error
        }

        if (xhr.status >= 200 && xhr.status < 300 && parsed.upload) {
          params.onProgress?.(100);
          resolve({ upload: parsed.upload });
          return;
        }

        reject(
          new CharacterLabApiError({
            code: parsed.error?.code ?? `HTTP_${xhr.status}`,
            message:
              parsed.error?.message ??
              `Reference image upload failed (HTTP ${xhr.status}).`,
            remedy:
              parsed.error?.remedy ??
              'Check image format (PNG, JPEG, WebP) and size (<= 12 MB).',
            httpStatus: xhr.status,
          }),
        );
      };

      xhr.onerror = () => {
        reject(
          new CharacterLabApiError({
            code: 'INTERNAL_ERROR',
            message: 'Network interruption while uploading reference image.',
            remedy: 'Check local server connectivity and retry uploading the file.',
            httpStatus: 0,
          }),
        );
      };

      const form = new FormData();
      form.append('commentatorId', params.commentatorId);
      form.append('file', params.file, params.file.name);
      xhr.send(form);
    });
  },

  async submitGeneration(params: {
    token: string;
    commentatorId: BroadcastSpeakerId;
    input: RodinV25Input;
    operatorApprovedPaidGeneration: boolean;
  }): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch('/api/character-lab/generate', {
      method: 'POST',
      headers: {
        ...authHeaders(params.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: params.commentatorId,
        input: params.input,
        operatorApprovedPaidGeneration: params.operatorApprovedPaidGeneration,
        approvalToken: params.operatorApprovedPaidGeneration
          ? CHARACTER_LAB_APPROVAL_TOKEN
          : '',
      }),
    });
    return parseApiJson(res);
  },

  async listJobs(token: string): Promise<{ jobs: CharacterLabJobRecord[] }> {
    const res = await fetch('/api/character-lab/jobs', {
      headers: authHeaders(token),
    });
    return parseApiJson(res);
  },

  async getJob(
    token: string,
    jobId: string,
  ): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}`,
      {
        headers: authHeaders(token),
      },
    );
    return parseApiJson(res);
  },

  async getJobResult(
    token: string,
    jobId: string,
  ): Promise<{
    job: CharacterLabJobRecord;
    result: NonNullable<CharacterLabJobRecord['result']>;
  }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(jobId)}/result`,
      {
        headers: authHeaders(token),
      },
    );
    return parseApiJson(res);
  },

  async reconcileUnknownJob(params: {
    token: string;
    jobId: string;
    action: 'attach_request_id' | 'confirm_not_enqueued';
    requestId?: string;
  }): Promise<{ job: CharacterLabJobRecord }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(params.jobId)}/reconcile`,
      {
        method: 'POST',
        headers: {
          ...authHeaders(params.token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: params.action,
          requestId: params.requestId,
        }),
      },
    );
    return parseApiJson(res);
  },

  async fetchJobArtifactBytes(params: {
    token: string;
    jobId: string;
    kind: 'glb' | 'texture';
    textureIndex?: number;
  }): Promise<ArrayBuffer> {
    const query =
      params.kind === 'texture'
        ? `?kind=texture&index=${params.textureIndex ?? 0}`
        : '?kind=glb';
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(params.jobId)}/artifact${query}`,
      {
        headers: authHeaders(params.token),
      },
    );
    if (!res.ok) {
      await parseApiJson(res);
    }
    return res.arrayBuffer();
  },

  async approveAndSaveAsset(params: {
    token: string;
    jobId: string;
  }): Promise<{
    job: CharacterLabJobRecord;
    manifest: CommentatorAssetManifest;
    inspection: GlbInspectionReport;
  }> {
    const res = await fetch(
      `/api/character-lab/jobs/${encodeURIComponent(params.jobId)}/approve-asset`,
      {
        method: 'POST',
        headers: {
          ...authHeaders(params.token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approved: true }),
      },
    );
    return parseApiJson(res);
  },
};
