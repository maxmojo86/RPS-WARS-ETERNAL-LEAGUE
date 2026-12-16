import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Download,
  FileJson,
  FolderUp,
  ImagePlus,
  Lock,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CANONICAL_COMMENTATORS,
  isQualityCompatibleWithTier,
  RODIN_MATERIALS,
  RODIN_QUALITY_MESH_OPTIONS,
  RODIN_TIERS,
  RODIN_V25_ENDPOINT,
  type CharacterLabConfigResponse,
  type CharacterLabJobRecord,
  type CharacterLabJobState,
  type CommentatorAssetManifest,
  type RodinMaterial,
  type RodinQualityMeshOption,
  type RodinTier,
  type RodinV25Input,
  type UploadedReferenceImage,
} from '../shared/characterLabTypes';
import type { BroadcastSpeakerId } from '../types/league';
import {
  CharacterLabApiError,
  characterLabApi,
  type AuthStatusResponse,
} from './apiClient';
import {
  CharacterLabViewer3D,
  type LiveSceneInspection,
} from './CharacterLabViewer3D';

interface PendingLocalUpload {
  tempId: string;
  fileName: string;
  progressPct: number;
  previewUrl: string;
  uploaded: UploadedReferenceImage | null;
  error: string | null;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function CharacterLabApp() {
  // Bearer token held EXCLUSIVELY in React memory (never localStorage or sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [operatorIdInput, setOperatorIdInput] = useState('operator_primary');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [config, setConfig] = useState<CharacterLabConfigResponse | null>(null);
  const [jobs, setJobs] = useState<CharacterLabJobRecord[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  // Selected Canonical Commentator
  const [selectedCommentatorId, setSelectedCommentatorId] =
    useState<BroadcastSpeakerId>('vance');

  // Reference Image Uploads (1..5 per generation)
  const [uploads, setUploads] = useState<PendingLocalUpload[]>([]);
  const [dragActive, setDragActive] = useState(false);

  // Rodin v2.5 Generation Settings
  const [prompt, setPrompt] = useState('');
  const [tier, setTier] = useState<RodinTier>('Gen-2.5-High');
  const [qualityMesh, setQualityMesh] =
    useState<RodinQualityMeshOption>('Auto');
  const [material, setMaterial] = useState<RodinMaterial>('PBR');
  const [taPose, setTaPose] = useState(true);
  const [textureDelight, setTextureDelight] = useState(false);
  const [hdTexture, setHdTexture] = useState(false);
  const [creativeMode, setCreativeMode] = useState(false);
  const [useOriginalAlpha, setUseOriginalAlpha] = useState(false);
  const [previewRender, setPreviewRender] = useState(false);
  const [safetyChecker, setSafetyChecker] = useState(true);
  const [seedText, setSeedText] = useState('');

  // Cost Controls & Explicit Paid Approval
  const [explicitPaidApproval, setExplicitPaidApproval] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bannerError, setBannerError] = useState<{
    title: string;
    detail: string;
    remedy: string;
  } | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Reconciliation input for SUBMISSION_UNKNOWN
  const [reconcileRequestId, setReconcileRequestId] = useState('');

  // 3D Viewer State
  const [viewerBuffer, setViewerBuffer] = useState<ArrayBuffer | null>(null);
  const [viewerLabel, setViewerLabel] = useState<string | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);
  const [liveInspection, setLiveInspection] =
    useState<LiveSceneInspection | null>(null);
  const [confirmAssetReplace, setConfirmAssetReplace] = useState(false);
  const [approvingAsset, setApprovingAsset] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importGlbInputRef = useRef<HTMLInputElement | null>(null);
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      for (const item of uploadsRef.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  // Bootstrap auth status check
  useEffect(() => {
    let active = true;
    characterLabApi
      .getAuthStatus(null)
      .then((status) => {
        if (active) {
          setAuthStatus(status);
          setAuthLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setAuthError(
            err instanceof Error
              ? err.message
              : 'Failed to reach Character Lab backend.',
          );
          setAuthLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshLabState = useCallback(async (token: string) => {
    try {
      const [cfg, jobsRes] = await Promise.all([
        characterLabApi.getConfig(token),
        characterLabApi.listJobs(token),
      ]);
      setConfig(cfg);
      setJobs(jobsRes.jobs);
      setSelectedJobId((prev) => prev ?? jobsRes.jobs[0]?.id ?? null);
    } catch (err) {
      if (err instanceof CharacterLabApiError && err.httpStatus === 401) {
        setAuthToken(null);
        setAuthError('Session expired. Sign in again.');
        return;
      }
      setBannerError({
        title: 'Failed to load Character Lab state',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Verify the Express backend is running on port 3000.',
      });
    }
  }, []);

  useEffect(() => {
    if (authToken) {
      refreshLabState(authToken);
    }
  }, [authToken, refreshLabState]);

  // Poll active queue jobs every 3 seconds (NEVER auto-retries failed jobs)
  useEffect(() => {
    if (!authToken) return;
    const activeJobs = jobs.filter(
      (j) => j.state === 'IN_QUEUE' || j.state === 'IN_PROGRESS',
    );
    if (activeJobs.length === 0) return;

    const timer = setInterval(async () => {
      for (const activeJob of activeJobs) {
        try {
          const { job: refreshed } = await characterLabApi.getJob(
            authToken,
            activeJob.id,
          );
          setJobs((prev) =>
            prev.map((item) => (item.id === refreshed.id ? refreshed : item)),
          );
          if (refreshed.state === 'COMPLETED') {
            const cfg = await characterLabApi.getConfig(authToken);
            setConfig(cfg);
          }
        } catch {
          // Transient poll hiccups leave job intact without failing or resubmitting
        }
      }
    }, 3000);

    return () => clearInterval(timer);
  }, [authToken, jobs]);

  // Reset explicit paid approval whenever key settings change
  useEffect(() => {
    setExplicitPaidApproval(false);
  }, [
    selectedCommentatorId,
    tier,
    qualityMesh,
    material,
    taPose,
    hdTexture,
    uploads.length,
  ]);

  // Ensure qualityMesh stays compatible when tier changes
  useEffect(() => {
    const compat = isQualityCompatibleWithTier(tier, qualityMesh);
    if (!compat.compatible) {
      setQualityMesh('Auto');
    }
  }, [tier, qualityMesh]);

  const commentators = config?.commentators ?? [...CANONICAL_COMMENTATORS];
  const selectedCommentator = useMemo(
    () =>
      commentators.find((c) => c.id === selectedCommentatorId) ??
      commentators[0],
    [commentators, selectedCommentatorId],
  );

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId],
  );

  const completedUploads = useMemo(
    () =>
      uploads
        .map((u) => u.uploaded)
        .filter((u): u is UploadedReferenceImage => Boolean(u)),
    [uploads],
  );

  const anyUploading = uploads.some((u) => !u.uploaded && !u.error);

  const draftWorkflowState: CharacterLabJobState = submitting
    ? 'SUBMITTING'
    : anyUploading
      ? 'UPLOADING'
      : completedUploads.length >= 1 && completedUploads.length <= 5
        ? 'READY'
        : 'DRAFT';

  const unresolvedUnknownJob = useMemo(
    () => jobs.find((j) => j.state === 'SUBMISSION_UNKNOWN') ?? null,
    [jobs],
  );

  // ---------------------------------------------------------------------------
  // AUTH HANDLERS
  // ---------------------------------------------------------------------------
  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const action = authStatus?.requiresBootstrapClaim
        ? characterLabApi.claimOperator
        : characterLabApi.login;
      const res = await action(operatorIdInput.trim(), passcodeInput);
      setAuthToken(res.token);
      setPasscodeInput('');
      const nextStatus = await characterLabApi.getAuthStatus(res.token);
      setAuthStatus(nextStatus);
    } catch (err) {
      setAuthError(
        err instanceof CharacterLabApiError
          ? `${err.message} ${err.remedy}`
          : err instanceof Error
            ? err.message
            : 'Authentication failed.',
      );
    }
  };

  const handleLogout = async () => {
    await characterLabApi.logout(authToken);
    setAuthToken(null);
    setConfig(null);
    setJobs([]);
    setViewerBuffer(null);
  };

  // ---------------------------------------------------------------------------
  // UPLOAD HANDLERS
  // ---------------------------------------------------------------------------
  const handleFilesSelected = async (fileList: FileList | File[]) => {
    if (!authToken) return;
    setBannerError(null);

    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const currentCount = uploads.filter((u) => !u.error).length;
    if (currentCount + incoming.length > 5) {
      setBannerError({
        title: 'Reference image limit exceeded (Max 5)',
        detail: `Rodin v2.5 supports 1 to 5 individual views of the same character. You selected ${currentCount + incoming.length} total files.`,
        remedy: 'Remove existing views or select up to 5 single-character reference images.',
      });
      return;
    }

    for (const file of incoming) {
      const allowedTypes = ['image/png', 'image/jpeg', 'image/webp'];
      if (!allowedTypes.includes(file.type)) {
        setBannerError({
          title: `Unsupported file format: ${file.name}`,
          detail: `Only PNG, JPEG, and WebP images are permitted (received "${file.type || 'unknown'}").`,
          remedy: 'Export each character reference view as PNG, JPEG, or WebP.',
        });
        continue;
      }
      if (file.size > 12 * 1024 * 1024) {
        setBannerError({
          title: `Image exceeds 12 MB limit: ${file.name}`,
          detail: `File size is ${formatBytes(file.size)}.`,
          remedy: 'Compress or resize the reference image under 12 MB.',
        });
        continue;
      }

      const tempId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const previewUrl = URL.createObjectURL(file);

      setUploads((prev) => [
        ...prev,
        {
          tempId,
          fileName: file.name,
          progressPct: 2,
          previewUrl,
          uploaded: null,
          error: null,
        },
      ]);

      try {
        const { upload } = await characterLabApi.uploadReferenceImage({
          token: authToken,
          commentatorId: selectedCommentatorId,
          file,
          onProgress: (pct) => {
            setUploads((prev) =>
              prev.map((item) =>
                item.tempId === tempId ? { ...item, progressPct: pct } : item,
              ),
            );
          },
        });

        setUploads((prev) =>
          prev.map((item) =>
            item.tempId === tempId
              ? { ...item, progressPct: 100, uploaded: upload }
              : item,
          ),
        );
      } catch (err) {
        const msg =
          err instanceof CharacterLabApiError
            ? `${err.message} (${err.remedy})`
            : err instanceof Error
              ? err.message
              : 'Upload failed.';
        setUploads((prev) =>
          prev.map((item) =>
            item.tempId === tempId ? { ...item, error: msg } : item,
          ),
        );
        setBannerError({
          title: `Upload failed for ${file.name}`,
          detail: err instanceof Error ? err.message : 'Upload rejected.',
          remedy:
            err instanceof CharacterLabApiError
              ? err.remedy
              : 'Check server FAL_KEY and image integrity.',
        });
      }
    }
  };

  const removeUploadItem = (tempId: string) => {
    setUploads((prev) => {
      const target = prev.find((u) => u.tempId === tempId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((u) => u.tempId !== tempId);
    });
  };

  // ---------------------------------------------------------------------------
  // COST CONTROLS & PAID GENERATION SUBMISSION
  // ---------------------------------------------------------------------------
  const handleToggleMasterSwitch = async (nextEnabled: boolean) => {
    if (!authToken) return;
    setBannerError(null);
    try {
      await characterLabApi.setCostControlMasterSwitch(authToken, nextEnabled);
      if (!nextEnabled) {
        setExplicitPaidApproval(false);
      }
      await refreshLabState(authToken);
    } catch (err) {
      setBannerError({
        title: 'Failed to update Cost Control switch',
        detail: err instanceof Error ? err.message : String(err),
        remedy: 'Check your operator authentication session.',
      });
    }
  };

  const handleGenerate = async () => {
    if (!authToken || !config) return;
    setBannerError(null);
    setBannerSuccess(null);

    if (completedUploads.length < 1 || completedUploads.length > 5) {
      setBannerError({
        title: 'Reference images required',
        detail: 'Upload between 1 and 5 valid reference views of the character before generating.',
        remedy: 'Add at least 1 PNG, JPEG, or WebP reference image.',
      });
      return;
    }

    let parsedSeed: number | undefined;
    if (seedText.trim() !== '') {
      const num = Number(seedText.trim());
      if (!Number.isInteger(num) || num < 0 || num > 65535) {
        setBannerError({
          title: 'Invalid Seed Value',
          detail: 'Seed must be an integer between 0 and 65535.',
          remedy: 'Enter an integer from 0 to 65535 or leave blank.',
        });
        return;
      }
      parsedSeed = num;
    }

    const input: RodinV25Input = {
      image_urls: completedUploads.map((u) => u.falUrl),
      ...(prompt.trim().length > 0 ? { prompt: prompt.trim() } : {}),
      tier,
      geometry_file_format: 'glb',
      material,
      quality_mesh_option: qualityMesh,
      TAPose: taPose,
      texture_delight: textureDelight,
      enable_creative_mode: creativeMode,
      hd_texture: hdTexture,
      preview_render: previewRender,
      enable_safety_checker: safetyChecker,
      use_original_alpha: useOriginalAlpha,
      ...(parsedSeed !== undefined ? { seed: parsedSeed } : {}),
    };

    setSubmitting(true);
    try {
      const { job } = await characterLabApi.submitGeneration({
        token: authToken,
        commentatorId: selectedCommentatorId,
        input,
        operatorApprovedPaidGeneration: explicitPaidApproval,
      });

      setExplicitPaidApproval(false);
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      setSelectedJobId(job.id);
      const nextCfg = await characterLabApi.getConfig(authToken);
      setConfig(nextCfg);
      setBannerSuccess(
        `Submitted job ${job.id} (${job.requestId ? `request_id: ${job.requestId}` : job.state}). Queue monitoring active.`,
      );
    } catch (err) {
      setExplicitPaidApproval(false);
      if (err instanceof CharacterLabApiError) {
        if (err.job) {
          const failedJob = err.job;
          setJobs((prev) => [
            failedJob,
            ...prev.filter((j) => j.id !== failedJob.id),
          ]);
          setSelectedJobId(failedJob.id);
        }
        setBannerError({
          title: `Generation rejected (${err.code})`,
          detail: err.message,
          remedy: err.remedy,
        });
      } else {
        setBannerError({
          title: 'Generation request failed',
          detail: err instanceof Error ? err.message : String(err),
          remedy: 'Do not re-submit before checking queue state.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 3D VIEWER, RECONCILIATION, DOWNLOAD & ASSET APPROVAL HANDLERS
  // ---------------------------------------------------------------------------
  const handleLoadJobInViewer = async (job: CharacterLabJobRecord) => {
    if (!authToken) return;
    setBannerError(null);
    setViewerLoading(true);
    setConfirmAssetReplace(false);
    try {
      if (!job.result && job.requestId) {
        const { job: updated } = await characterLabApi.getJobResult(
          authToken,
          job.id,
        );
        setJobs((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
      }
      const bytes = await characterLabApi.fetchJobArtifactBytes({
        token: authToken,
        jobId: job.id,
        kind: 'glb',
      });
      setViewerBuffer(bytes);
      setViewerLabel(`${job.commentatorName} (${job.id})`);
      setSelectedJobId(job.id);
    } catch (err) {
      setBannerError({
        title: 'Failed to load job GLB into 3D viewer',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Check whether the temporary fal CDN URL has expired.',
      });
    } finally {
      setViewerLoading(false);
    }
  };

  const handleLoadApprovedLocalAsset = async (
    manifest: CommentatorAssetManifest,
  ) => {
    setBannerError(null);
    setViewerLoading(true);
    setConfirmAssetReplace(false);
    try {
      const res = await fetch(`${manifest.activeModelPath}?v=${manifest.assetVersion}`);
      if (!res.ok) {
        throw new Error(
          `Could not fetch ${manifest.activeModelPath} (HTTP ${res.status}).`,
        );
      }
      const bytes = await res.arrayBuffer();
      setViewerBuffer(bytes);
      setViewerLabel(
        `${manifest.characterName} · Approved v${manifest.assetVersion}`,
      );
    } catch (err) {
      setBannerError({
        title: 'Failed to load local commentator GLB',
        detail: err instanceof Error ? err.message : String(err),
        remedy: 'Import a local .glb file from disk using Import Local GLB.',
      });
    } finally {
      setViewerLoading(false);
    }
  };

  const handleImportLocalGlb = async (file: File | undefined) => {
    if (!file) return;
    setBannerError(null);
    setViewerLoading(true);
    setConfirmAssetReplace(false);
    try {
      const ab = await file.arrayBuffer();
      setViewerBuffer(ab);
      setViewerLabel(`Imported File: ${file.name}`);
    } catch (err) {
      setBannerError({
        title: 'Failed to read imported GLB file',
        detail: err instanceof Error ? err.message : String(err),
        remedy: 'Choose a valid binary .glb 3D model file.',
      });
    } finally {
      setViewerLoading(false);
    }
  };

  const handleDownloadJobGlb = async (job: CharacterLabJobRecord) => {
    if (!authToken) return;
    setBannerError(null);
    try {
      const bytes = await characterLabApi.fetchJobArtifactBytes({
        token: authToken,
        jobId: job.id,
        kind: 'glb',
      });
      triggerBlobDownload(
        new Blob([bytes], { type: 'model/gltf-binary' }),
        `${job.commentatorId}_${job.id}.glb`,
      );
    } catch (err) {
      setBannerError({
        title: 'GLB download failed',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Verify the job result URL has not expired.',
      });
    }
  };

  const handleDownloadJobTexture = async (
    job: CharacterLabJobRecord,
    idx: number,
  ) => {
    if (!authToken) return;
    setBannerError(null);
    try {
      const bytes = await characterLabApi.fetchJobArtifactBytes({
        token: authToken,
        jobId: job.id,
        kind: 'texture',
        textureIndex: idx,
      });
      const texMeta = job.result?.textures[idx];
      const extName =
        texMeta?.file_name || `${job.commentatorId}_texture_${idx + 1}.png`;
      triggerBlobDownload(
        new Blob([bytes], { type: texMeta?.content_type || 'image/png' }),
        extName,
      );
    } catch (err) {
      setBannerError({
        title: 'Texture download failed',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Verify the texture URL is still active.',
      });
    }
  };

  const handleExportManifestJson = (job: CharacterLabJobRecord) => {
    const existingVersion =
      config?.existingManifests[job.commentatorId]?.assetVersion ?? 0;
    const { image_urls, ...restSettings } = job.input;
    const draftManifest = {
      schemaVersion: '1.0',
      characterId: job.commentatorId,
      characterName: job.commentatorName,
      modelEndpoint: RODIN_V25_ENDPOINT,
      jobId: job.id,
      requestId: job.requestId,
      generationSettings: {
        ...restSettings,
        referenceImageCount: image_urls.length,
      },
      seed: job.result?.seed ?? job.input.seed ?? null,
      assetVersion: job.approvedAssetVersion ?? existingVersion + 1,
      triangleCount: liveInspection?.triangleCount ?? 0,
      riggingStatus: liveInspection?.hasSkeleton ? 'rigged' : 'unrigged',
      boneCount: liveInspection?.boneCount ?? 0,
      animationStatus:
        (liveInspection?.animationClipCount ?? 0) > 0 ? 'animated' : 'none',
      classification: liveInspection?.classification ?? 'UNRIGGED MESH',
      approvalStatus: job.approvedAssetVersion ? 'approved' : 'exported_draft',
      exportedAt: new Date().toISOString(),
    };
    triggerBlobDownload(
      new Blob([JSON.stringify(draftManifest, null, 2)], {
        type: 'application/json',
      }),
      `manifest.${job.commentatorId}.json`,
    );
  };

  const handleApproveAndSaveAsset = async (job: CharacterLabJobRecord) => {
    if (!authToken) return;
    setApprovingAsset(true);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const { job: updated, manifest } =
        await characterLabApi.approveAndSaveAsset({
          token: authToken,
          jobId: job.id,
        });
      setJobs((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setConfirmAssetReplace(false);
      await refreshLabState(authToken);
      setBannerSuccess(
        `Approved and saved ${manifest.activeModelPath} + manifest.json (Version v${manifest.assetVersion} · ${manifest.classification} · ${manifest.triangleCount.toLocaleString()} triangles).`,
      );
    } catch (err) {
      setBannerError({
        title: 'Asset approval save failed',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Use Download GLB + Export Manifest JSON if running on an ephemeral container.',
      });
    } finally {
      setApprovingAsset(false);
    }
  };

  const handleReconcileUnknown = async (
    job: CharacterLabJobRecord,
    action: 'attach_request_id' | 'confirm_not_enqueued',
  ) => {
    if (!authToken) return;
    setBannerError(null);
    try {
      const { job: updated } = await characterLabApi.reconcileUnknownJob({
        token: authToken,
        jobId: job.id,
        action,
        requestId: reconcileRequestId.trim(),
      });
      setReconcileRequestId('');
      setJobs((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setBannerSuccess(`Reconciled job ${updated.id} -> ${updated.state}.`);
    } catch (err) {
      setBannerError({
        title: 'Reconciliation failed',
        detail: err instanceof Error ? err.message : String(err),
        remedy:
          err instanceof CharacterLabApiError
            ? err.remedy
            : 'Check the request_id string from your fal.ai dashboard.',
      });
    }
  };

  // ---------------------------------------------------------------------------
  // RENDER: LOADING OR OPERATOR AUTHENTICATION GATE
  // ---------------------------------------------------------------------------
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#090d16] text-slate-100 flex items-center justify-center p-6">
        <div className="px-5 py-4 rounded border border-slate-800 bg-[#0e1524] text-xs font-mono text-slate-300">
          Initializing RPSN Character Lab security gate...
        </div>
      </div>
    );
  }

  if (!authToken) {
    const isClaim = Boolean(authStatus?.requiresBootstrapClaim);
    return (
      <div className="min-h-screen bg-[#090d16] text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#0e1524] border border-slate-800 rounded-md p-6">
          <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-800">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-widest text-sky-400">
                Private Developer Utility
              </div>
              <h1 className="text-lg font-bold text-white mt-0.5">
                RPSN CHARACTER LAB
              </h1>
            </div>
            <Lock className="w-5 h-5 text-slate-400 shrink-0" />
          </div>

          <p className="text-xs text-slate-300 leading-relaxed mb-4">
            {isClaim
              ? 'First-run setup: CHARACTER_LAB_PASSCODE is not set in server environment variables. Claim the one-time operator credential below to lock private Character Lab API routes.'
              : 'Enter your operator passcode to access the server-authenticated Rodin v2.5 3D character production pipeline.'}
          </p>

          {authError && (
            <div className="mb-4 p-3 rounded bg-red-950/80 border border-red-500/60 text-xs text-red-200">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-3.5">
            <div>
              <label
                htmlFor="lab-operator-id"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Operator ID
              </label>
              <input
                id="lab-operator-id"
                type="text"
                value={operatorIdInput}
                onChange={(e) => setOperatorIdInput(e.target.value)}
                required
                minLength={3}
                maxLength={40}
                className="w-full px-3 py-2 rounded bg-[#090d16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-sky-500"
              />
            </div>

            <div>
              <label
                htmlFor="lab-passcode"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                {isClaim ? 'Create Operator Passcode (min 8 chars)' : 'Operator Passcode'}
              </label>
              <input
                id="lab-passcode"
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                required
                minLength={isClaim ? 8 : 1}
                autoComplete={isClaim ? 'new-password' : 'current-password'}
                className="w-full px-3 py-2 rounded bg-[#090d16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-sky-500"
              />
            </div>

            <div className="pt-2 flex items-center justify-between gap-3">
              <a
                href="/"
                className="text-xs text-slate-400 hover:text-slate-200 transition-colors"
              >
                Return to RPSN Broadcast
              </a>
              <button
                type="submit"
                className="px-4 py-2 rounded bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                {isClaim ? 'Claim & Lock Operator Access' : 'Sign In to Character Lab'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // RENDER: AUTHENTICATED CHARACTER LAB WORKSPACE
  // ---------------------------------------------------------------------------
  const activeExistingManifest =
    config?.existingManifests[selectedCommentatorId];
  const canSubmitGeneration =
    Boolean(config?.canGenerate) &&
    completedUploads.length >= 1 &&
    completedUploads.length <= 5 &&
    !anyUploading &&
    !submitting &&
    !unresolvedUnknownJob &&
    explicitPaidApproval;

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[#090d16] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#0e1524] border-b border-slate-800">
        <div className="flex items-center gap-3">
          <Box className="w-4 h-4 text-sky-400 shrink-0" />
          <div className="flex items-center gap-2 text-xs">
            <a
              href="/"
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              RPSN Eternal League
            </a>
            <span className="text-slate-600">/</span>
            <span className="font-bold tracking-wide text-white">
              RPSN CHARACTER LAB
            </span>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-400">
              ({RODIN_V25_ENDPOINT})
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="font-mono tabular-nums text-[11px] px-2.5 py-1 rounded bg-[#090d16] border border-slate-800">
            FAL_KEY:{' '}
            <span
              className={
                config?.falKeyConfigured
                  ? 'text-emerald-400 font-semibold'
                  : 'text-red-400 font-semibold'
              }
            >
              {config?.falKeyConfigured ? 'SERVER READY' : 'MISSING (DISABLED)'}
            </span>
          </div>

          <div className="font-mono tabular-nums text-[11px] px-2.5 py-1 rounded bg-[#090d16] border border-slate-800">
            Daily Quota:{' '}
            <span className="text-slate-200 font-semibold">
              {config?.dailyUsedToday ?? 0} / {config?.dailyLimit ?? 0}
            </span>
          </div>

          <button
            type="button"
            onClick={() => authToken && refreshLabState(authToken)}
            title="Refresh queue & config"
            className="p-1.5 rounded bg-[#131c2e] border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#131c2e] border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock Session</span>
          </button>
        </div>
      </header>

      {/* Actionable Error / Success Banners */}
      {bannerError && (
        <div className="shrink-0 mx-4 mt-3 px-3.5 py-2.5 rounded bg-red-950/90 border border-red-500/70 flex items-start justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-red-200">{bannerError.title}</div>
              <div className="text-red-100 mt-0.5">{bannerError.detail}</div>
              <div className="text-red-300/95 mt-0.5">
                Remedy: {bannerError.remedy}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="text-red-300 hover:text-white text-xs font-mono px-1.5 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {bannerSuccess && (
        <div className="shrink-0 mx-4 mt-3 px-3.5 py-2 rounded bg-emerald-950/85 border border-emerald-500/60 flex items-center justify-between gap-3 text-xs text-emerald-100">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{bannerSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerSuccess(null)}
            className="text-emerald-300 hover:text-white text-xs font-mono px-1.5 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 3-Column Production Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 lg:overflow-hidden">
        {/* LEFT COLUMN (4 cols): Canonical Commentator + Reference Uploads + Rodin v2.5 Form + Cost Approval */}
        <section className="lg:col-span-4 flex flex-col gap-3 lg:overflow-y-auto pr-0.5">
          {/* 1. Canonical Commentator Selector */}
          <div className="bg-[#0e1524] border border-slate-800 rounded-md p-3">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                1. Target Commentator (Canonical ID)
              </h2>
              <span className="font-mono text-[11px] text-sky-400">
                id: {selectedCommentator.id}
              </span>
            </div>

            <select
              value={selectedCommentatorId}
              onChange={(e) => {
                setSelectedCommentatorId(e.target.value as BroadcastSpeakerId);
                setConfirmAssetReplace(false);
              }}
              aria-label="Select Canonical Commentator"
              className="w-full px-2.5 py-2 rounded bg-[#090d16] border border-slate-700 text-xs text-white focus:outline-none focus:border-sky-500"
            >
              {commentators.map((c) => {
                const man = config?.existingManifests[c.id];
                return (
                  <option key={c.id} value={c.id}>
                    [{c.id}] {c.name} — {c.role}{' '}
                    {man ? `(Approved v${man.assetVersion})` : '(Procedural Default)'}
                  </option>
                );
              })}
            </select>

            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="truncate font-mono">
                /assets/characters/commentators/{selectedCommentator.id}/model.glb
              </span>
              {activeExistingManifest && (
                <button
                  type="button"
                  onClick={() =>
                    handleLoadApprovedLocalAsset(activeExistingManifest)
                  }
                  className="px-2 py-0.5 rounded bg-[#131c2e] border border-slate-700 text-sky-300 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Inspect v{activeExistingManifest.assetVersion}
                </button>
              )}
            </div>
          </div>

          {/* 2. Reference Image Uploader (1 to 5 Single-Character Views) */}
          <div className="bg-[#0e1524] border border-slate-800 rounded-md p-3">
            <div className="flex items-center justify-between mb-1.5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                2. Reference Views ({completedUploads.length} / 5)
              </h2>
              <span className="font-mono text-[11px] text-slate-400">
                State: {draftWorkflowState}
              </span>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed mb-2.5">
              Upload 1 to 5 individual views of the <strong className="text-slate-200">same character</strong>{' '}
              (Front, Side, Rear, 3/4). Do <strong className="text-amber-300">not</strong> upload
              multi-character collages, turnaround strips, or UV texture atlases.
            </p>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (e.dataTransfer.files?.length) {
                  handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={`border border-dashed rounded p-3 text-center transition-colors ${
                dragActive
                  ? 'border-sky-400 bg-sky-950/30'
                  : 'border-slate-700 bg-[#090d16]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                onChange={(e) => {
                  if (e.target.files) {
                    handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={!config?.falKeyConfigured || uploads.length >= 5}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#131c2e] border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5 text-sky-400" />
                <span>Select PNG / JPEG / WebP Views</span>
              </button>
              <div className="text-[11px] text-slate-500 mt-1">
                or drag and drop up to 5 files (max 12 MB each · uploaded via server{' '}
                <code className="font-mono">fal.storage.upload</code>)
              </div>
            </div>

            {uploads.length > 0 && (
              <div className="mt-2.5 space-y-2">
                {uploads.map((item) => (
                  <div
                    key={item.tempId}
                    className="flex items-center gap-2.5 p-2 rounded bg-[#090d16] border border-slate-800"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      className="w-11 h-11 rounded object-cover bg-slate-900 border border-slate-700 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-slate-200 truncate">
                        {item.fileName}
                      </div>
                      {item.uploaded ? (
                        <div className="text-[11px] font-mono tabular-nums text-emerald-400">
                          fal CDN ready · {item.uploaded.width}×{item.uploaded.height}px ·{' '}
                          {formatBytes(item.uploaded.sizeBytes)}
                        </div>
                      ) : item.error ? (
                        <div className="text-[11px] text-red-400 line-clamp-2">
                          {item.error}
                        </div>
                      ) : (
                        <div className="mt-1">
                          <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
                            <div
                              className="h-full bg-sky-500 transition-all"
                              style={{ width: `${item.progressPct}%` }}
                            />
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-sky-300 mt-0.5">
                            Uploading to fal storage... {item.progressPct}%
                          </div>
                        </div>
                      )}
                      {item.uploaded?.warnings.map((w) => (
                        <div
                          key={w}
                          className="text-[10px] text-amber-300 mt-0.5 leading-snug"
                        >
                          {w}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeUploadItem(item.tempId)}
                      title="Remove reference image"
                      className="p-1.5 text-slate-400 hover:text-red-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Rodin v2.5 Generation Settings */}
          <div className="bg-[#0e1524] border border-slate-800 rounded-md p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                3. Rodin v2.5 Parameters
              </h2>
              <button
                type="button"
                onClick={() =>
                  setPrompt(selectedCommentator.defaultPromptHint)
                }
                className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                Load Character Prompt Hint
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                <label htmlFor="rodin-prompt">Character Prompt (Optional)</label>
                <span className="font-mono tabular-nums">
                  {prompt.length} / 1024
                </span>
              </div>
              <textarea
                id="rodin-prompt"
                rows={2}
                maxLength={1024}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Optional style/material prompt (leave blank to auto-derive from reference views)..."
                className="w-full px-2.5 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="rodin-tier"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Generation Tier
                </label>
                <select
                  id="rodin-tier"
                  value={tier}
                  onChange={(e) => setTier(e.target.value as RodinTier)}
                  className="w-full px-2 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs text-white"
                >
                  {RODIN_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rodin-quality"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Mesh Quality
                </label>
                <select
                  id="rodin-quality"
                  value={qualityMesh}
                  onChange={(e) =>
                    setQualityMesh(e.target.value as RodinQualityMeshOption)
                  }
                  className="w-full px-2 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs text-white"
                >
                  {RODIN_QUALITY_MESH_OPTIONS.map((q) => {
                    const compat = isQualityCompatibleWithTier(tier, q);
                    return (
                      <option
                        key={q}
                        value={q}
                        disabled={!compat.compatible}
                      >
                        {q} {!compat.compatible ? '(Incompatible)' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="rodin-material"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Material Output
                </label>
                <select
                  id="rodin-material"
                  value={material}
                  onChange={(e) =>
                    setMaterial(e.target.value as RodinMaterial)
                  }
                  className="w-full px-2 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs text-white"
                >
                  {RODIN_MATERIALS.map((m) => (
                    <option key={m} value={m}>
                      {m === 'PBR' ? 'PBR (Physically Based)' : m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rodin-seed"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Seed (0–65535, Optional)
                </label>
                <input
                  id="rodin-seed"
                  type="number"
                  min={0}
                  max={65535}
                  step={1}
                  value={seedText}
                  onChange={(e) => setSeedText(e.target.value)}
                  placeholder="Random"
                  className="w-full px-2 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 text-xs text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={taPose}
                  onChange={(e) => setTaPose(e.target.checked)}
                />
                <span>T/A Pose (Rig-Ready)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={textureDelight}
                  onChange={(e) => setTextureDelight(e.target.checked)}
                />
                <span>Texture Delight</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hdTexture}
                  onChange={(e) => setHdTexture(e.target.checked)}
                />
                <span>HD Texture Post</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={creativeMode}
                  onChange={(e) => setCreativeMode(e.target.checked)}
                />
                <span>Creative Mode</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useOriginalAlpha}
                  onChange={(e) => setUseOriginalAlpha(e.target.checked)}
                />
                <span>Preserve Alpha</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={safetyChecker}
                  onChange={(e) => setSafetyChecker(e.target.checked)}
                />
                <span>Safety Checker</span>
              </label>
            </div>
          </div>

          {/* 4. Cost Controls & Explicit Paid Approval Gate */}
          <div className="bg-[#0e1524] border border-amber-500/40 rounded-md p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-amber-200">
                  4. Cost Controls & Paid Approval
                </h2>
              </div>
              <span className="font-mono tabular-nums text-xs font-bold text-amber-300">
                {config?.pricing.verified && config.pricing.baseCostUsd !== null
                  ? `~$${config.pricing.baseCostUsd.toFixed(2)} USD / job`
                  : 'Pricing Unverified'}
              </span>
            </div>

            <div className="text-[11px] text-slate-300 leading-relaxed bg-[#090d16] border border-slate-800 rounded p-2">
              {config?.pricing.verified ? (
                <>
                  <div>{config.pricing.sourceNote}</div>
                  <div className="mt-1 text-slate-400">
                    Output: <strong className="text-slate-200">Static Unrigged GLB Mesh</strong>.
                    Automatic retries and background livestream generations are permanently disabled.
                  </div>
                </>
              ) : (
                <div>
                  Pricing has not been verified dynamically. Check fal.ai pricing and credits before approving.
                </div>
              )}
            </div>

            {/* Master Arm Switch (Disabled by Default) */}
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded bg-[#090d16] border border-slate-800 text-xs">
              <div>
                <div className="font-semibold text-slate-200">
                  Paid Generation Master Switch
                </div>
                <div className="text-[11px] text-slate-400">
                  Disabled by default to prevent accidental fal charges
                </div>
              </div>
              <button
                type="button"
                disabled={!config?.falKeyConfigured}
                onClick={() =>
                  handleToggleMasterSwitch(!config?.generationMasterEnabled)
                }
                className={`px-2.5 py-1 rounded text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  config?.generationMasterEnabled
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {config?.generationMasterEnabled ? 'ARMED' : 'DISABLED'}
              </button>
            </div>

            {config?.disabledReason && (
              <div className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded px-2.5 py-1.5">
                {config.disabledReason}
              </div>
            )}

            {unresolvedUnknownJob && (
              <div className="text-[11px] text-red-200 bg-red-950/60 border border-red-500/50 rounded px-2.5 py-1.5">
                New paid submissions are blocked until ambiguous job{' '}
                <strong className="font-mono">{unresolvedUnknownJob.id}</strong> (
                <code>SUBMISSION_UNKNOWN</code>) is reconciled in the Queue panel.
              </div>
            )}

            <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={explicitPaidApproval}
                disabled={!config?.canGenerate || completedUploads.length < 1}
                onChange={(e) => setExplicitPaidApproval(e.target.checked)}
                className="mt-0.5"
              />
              <span className="leading-snug">
                I confirm 1–5 single-character views and settings for{' '}
                <strong className="text-white">{selectedCommentator.name}</strong> (
                <code className="font-mono text-sky-300">{selectedCommentator.id}</code>)
                and explicitly authorize 1 paid <code className="font-mono">fal-ai/hyper3d/rodin/v2.5</code>{' '}
                generation.
              </span>
            </label>

            <button
              type="button"
              disabled={!canSubmitGeneration}
              onClick={handleGenerate}
              className="w-full py-2 px-3 rounded bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 text-xs font-bold text-white transition-colors cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'Submitting to fal Queue...'
                  : 'Approve & Submit Paid Generation'}
              </span>
            </button>
          </div>
        </section>

        {/* CENTER COLUMN (5 cols): Three.js 3D Inspection Studio + Offline GLB Import */}
        <section className="lg:col-span-5 flex flex-col gap-3 min-h-[480px] lg:min-h-0">
          <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[#0e1524] border border-slate-800 rounded-md">
            <div className="text-xs text-slate-300">
              <span className="font-semibold text-white">Offline GLB Import:</span>{' '}
              Inspect any previously downloaded <code className="font-mono text-sky-300">.glb</code> at zero API cost
            </div>
            <div>
              <input
                ref={importGlbInputRef}
                type="file"
                accept=".glb,model/gltf-binary"
                onChange={(e) => {
                  handleImportLocalGlb(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => importGlbInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#131c2e] border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                <FolderUp className="w-3.5 h-3.5 text-sky-400" />
                <span>Import Local GLB</span>
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0">
            <CharacterLabViewer3D
              glbBuffer={viewerBuffer}
              sourceLabel={viewerLabel}
              loading={viewerLoading}
              onInspectionReady={setLiveInspection}
            />
          </div>
        </section>

        {/* RIGHT COLUMN (3 cols): Persistent Queue Jobs, Logs, Reconciliation & Explicit Asset Approval */}
        <section className="lg:col-span-3 flex flex-col gap-3 lg:overflow-hidden">
          {/* Job Queue List */}
          <div className="bg-[#0e1524] border border-slate-800 rounded-md p-3 flex flex-col max-h-[260px]">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Async Job Queue ({jobs.length})
              </h2>
              <span className="text-[11px] font-mono text-slate-400">
                Reload-Safe
              </span>
            </div>

            {jobs.length === 0 ? (
              <div className="text-xs text-slate-400 py-4 text-center">
                No Rodin v2.5 jobs submitted yet. You can inspect offline{' '}
                <code className="font-mono">.glb</code> files in the 3D viewer at any time.
              </div>
            ) : (
              <div className="overflow-y-auto space-y-1.5 pr-0.5">
                {jobs.map((job) => {
                  const isSelected = job.id === selectedJob?.id;
                  const stateTone =
                    job.state === 'COMPLETED'
                      ? 'text-emerald-400'
                      : job.state === 'FAILED' || job.state === 'SUBMISSION_UNKNOWN'
                        ? 'text-red-400'
                        : job.state === 'IN_PROGRESS' || job.state === 'IN_QUEUE'
                          ? 'text-sky-400'
                          : 'text-slate-400';

                  return (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => {
                        setSelectedJobId(job.id);
                        setConfirmAssetReplace(false);
                      }}
                      className={`w-full text-left p-2 rounded border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#131c2e] border-sky-500/70'
                          : 'bg-[#090d16] border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          [{job.commentatorId}] {job.commentatorName}
                        </span>
                        <span
                          className={`text-[10px] font-mono font-bold ${stateTone}`}
                        >
                          {job.state}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 mt-1">
                        <span className="truncate">
                          {job.requestId ? `req: ${job.requestId}` : job.id}
                        </span>
                        <span>
                          {job.approvedAssetVersion
                            ? `v${job.approvedAssetVersion}`
                            : job.input.tier.replace('Gen-2.5-', '')}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Selected Job Inspector, Logs, Reconciliation & Explicit Asset Export */}
          <div className="flex-1 min-h-0 bg-[#0e1524] border border-slate-800 rounded-md p-3 flex flex-col overflow-y-auto">
            {!selectedJob ? (
              <div className="text-xs text-slate-400 my-auto text-center py-6">
                Select a queue job to view logs, reconcile status, download GLB/textures, or approve commentator assets.
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="pb-2 border-b border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">
                      {selectedJob.commentatorName} ({selectedJob.commentatorId})
                    </span>
                    <span className="font-mono text-[11px] text-sky-300">
                      {selectedJob.state}
                    </span>
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[11px] text-slate-400">
                    <div>Job ID: {selectedJob.id}</div>
                    <div>
                      Request ID: {selectedJob.requestId ?? 'Not assigned'}
                    </div>
                    <div>
                      Settings: {selectedJob.input.tier} ·{' '}
                      {selectedJob.input.quality_mesh_option} ·{' '}
                      {selectedJob.input.material} ·{' '}
                      {selectedJob.input.TAPose ? 'T/A Pose' : 'Free Pose'}
                    </div>
                    {selectedJob.result?.seed !== null &&
                      selectedJob.result?.seed !== undefined && (
                        <div>Seed: {selectedJob.result.seed}</div>
                      )}
                  </div>
                </div>

                {/* Ambiguous Submission Reconciliation Panel */}
                {selectedJob.state === 'SUBMISSION_UNKNOWN' && (
                  <div className="p-2.5 rounded bg-red-950/75 border border-red-500/60 space-y-2">
                    <div className="font-bold text-red-200">
                      Reconcile Ambiguous Submission (No Auto-Retry)
                    </div>
                    <p className="text-[11px] text-red-100 leading-relaxed">
                      Connection dropped before fal confirmed <code className="font-mono">request_id</code>.
                      Check your fal.ai dashboard requests: paste the{' '}
                      <code className="font-mono">request_id</code> below if it was created, or confirm it was not enqueued.
                    </p>
                    <input
                      type="text"
                      value={reconcileRequestId}
                      onChange={(e) => setReconcileRequestId(e.target.value)}
                      placeholder="Paste fal request_id..."
                      className="w-full px-2 py-1.5 rounded bg-[#090d16] border border-slate-700 text-xs font-mono text-white"
                    />
                    <div className="flex flex-col gap-1.5">
                      <button
                        type="button"
                        disabled={reconcileRequestId.trim().length < 6}
                        onClick={() =>
                          handleReconcileUnknown(
                            selectedJob,
                            'attach_request_id',
                          )
                        }
                        className="w-full py-1.5 px-2.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
                      >
                        Attach Request ID & Resume Polling
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleReconcileUnknown(
                            selectedJob,
                            'confirm_not_enqueued',
                          )
                        }
                        className="w-full py-1.5 px-2.5 rounded bg-[#131c2e] border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                      >
                        Confirm Not Enqueued (Mark Cancelled)
                      </button>
                    </div>
                  </div>
                )}

                {/* Job Error Details */}
                {selectedJob.error && (
                  <div className="p-2.5 rounded bg-red-950/60 border border-red-500/50 text-[11px] space-y-1">
                    <div className="font-mono font-bold text-red-300">
                      {selectedJob.error.code}
                    </div>
                    <div className="text-red-100">{selectedJob.error.message}</div>
                    <div className="text-red-300">
                      Remedy: {selectedJob.error.remedy}
                    </div>
                  </div>
                )}

                {/* Completed Job Artifact Actions */}
                {selectedJob.state === 'COMPLETED' && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleLoadJobInViewer(selectedJob)}
                        className="col-span-2 py-1.5 px-2.5 rounded bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer"
                      >
                        Load GLB in 3D Viewer
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadJobGlb(selectedJob)}
                        className="inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#131c2e] border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download GLB</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportManifestJson(selectedJob)}
                        className="inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#131c2e] border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        <FileJson className="w-3.5 h-3.5" />
                        <span>Manifest JSON</span>
                      </button>
                    </div>

                    {selectedJob.result &&
                      selectedJob.result.textures.length > 0 && (
                        <div className="p-2 rounded bg-[#090d16] border border-slate-800">
                          <div className="text-[11px] font-semibold text-slate-300 mb-1">
                            PBR / Texture Maps ({selectedJob.result.textures.length})
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {selectedJob.result.textures.map((tex, idx) => (
                              <button
                                key={`${tex.url}_${idx}`}
                                type="button"
                                onClick={() =>
                                  handleDownloadJobTexture(selectedJob, idx)
                                }
                                className="px-2 py-0.5 rounded bg-[#131c2e] border border-slate-700 text-[11px] font-mono text-sky-300 hover:bg-slate-800 cursor-pointer"
                              >
                                Tex #{idx + 1}
                                {tex.width && tex.height
                                  ? ` (${tex.width}×${tex.height})`
                                  : ''}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                    {/* Explicit Operator Approval Gate for Commentator Asset Promotion */}
                    <div className="p-2.5 rounded bg-[#090d16] border border-emerald-500/40 space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                        Versioned Asset Promotion
                      </div>
                      <p className="text-[11px] text-slate-300 leading-snug">
                        Saves validated <code className="font-mono">model.glb</code> and{' '}
                        <code className="font-mono">manifest.json</code> to{' '}
                        <code className="font-mono text-slate-200">
                          public/assets/characters/commentators/{selectedJob.commentatorId}/
                        </code>{' '}
                        without relying on expiring fal CDN URLs.
                      </p>

                      {!confirmAssetReplace ? (
                        <button
                          type="button"
                          onClick={() => setConfirmAssetReplace(true)}
                          className="w-full py-1.5 px-2.5 rounded bg-emerald-700 hover:bg-emerald-600 text-xs font-semibold text-white cursor-pointer"
                        >
                          {selectedJob.approvedAssetVersion
                            ? `Approved (v${selectedJob.approvedAssetVersion}) — Promote New Version`
                            : 'Review & Approve Commentator Asset'}
                        </button>
                      ) : (
                        <div className="space-y-1.5 pt-1 border-t border-slate-800">
                          <div className="text-[11px] text-amber-300">
                            Confirm promoting this GLB to canonical commentator{' '}
                            <strong className="font-mono">
                              {selectedJob.commentatorId}
                            </strong>
                            ?
                          </div>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              disabled={approvingAsset}
                              onClick={() =>
                                handleApproveAndSaveAsset(selectedJob)
                              }
                              className="flex-1 py-1.5 px-2 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer disabled:opacity-40"
                            >
                              {approvingAsset ? 'Saving...' : 'Confirm Approve'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAssetReplace(false)}
                              className="py-1.5 px-2.5 rounded bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Queue Progress Logs */}
                <div>
                  <div className="text-[11px] font-semibold text-slate-300 mb-1">
                    Queue & Lifecycle Log
                  </div>
                  <div className="p-2 rounded bg-[#090d16] border border-slate-800 max-h-48 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-300">
                    {selectedJob.logs.map((entry, i) => (
                      <div key={`${entry.timestamp}_${i}`} className="leading-snug">
                        <span className="text-slate-500 tabular-nums">
                          [{new Date(entry.timestamp).toISOString().slice(11, 19)}]
                        </span>{' '}
                        <span>{entry.message}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
