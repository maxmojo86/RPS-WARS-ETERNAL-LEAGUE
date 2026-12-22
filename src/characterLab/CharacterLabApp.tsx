import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cpu,
  DollarSign,
  Eye,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  Wrench,
} from 'lucide-react';
import {
  RPSN_ANIMATION_STATES,
  type CommentatorAnimationCapabilities,
  type RpsnAnimationState,
} from '../engine/three/characterAnimationDirector';
import {
  isQualityCompatibleWithTier,
  LIVE_BOOTH_COMMENTATOR_IDS,
  MESHY_PILOT_DEFAULTS,
  MESHY_RIGGING_ENDPOINT,
  RODIN_PILOT_DEFAULTS,
  RODIN_V25_ENDPOINT,
  type CharacterLabConfigResponse,
  type CharacterLabJobRecord,
  type CommentatorAssetManifest,
  type GlbInspectionReport,
  type MeshySkeletonTemplate,
  type PipelineAssetStage,
  type PublicBroadcastCommentatorAssetsResponse,
  type RodinMaterial,
  type RodinQualityMeshOption,
  type RodinTier,
  type ServerApprovalRecord,
  type UploadedReferenceImage,
} from '../shared/characterLabTypes';
import type { BroadcastSpeakerId } from '../types/league';
import {
  characterLabApi,
  CharacterLabApiError,
  type AuthStatusResponse,
  type OperatorDiagnosticsResponse,
} from './apiClient';
import {
  CharacterLabViewer3D,
  type StudioLightingPreset,
} from './CharacterLabViewer3D';

type LabSectionId =
  | 'reference_studio'
  | 'mesh_generation'
  | 'mesh_inspection'
  | 'skeletal_rigging'
  | 'animation_preview'
  | 'asset_versions'
  | 'broadcast_preview'
  | 'cost_controls'
  | 'job_recovery'
  | 'operator_diagnostics';

const SECTIONS: Array<{
  id: LabSectionId;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'reference_studio', label: '1. Reference Studio', icon: ImageIcon },
  { id: 'mesh_generation', label: '2. Mesh Generation', icon: Sparkles },
  { id: 'mesh_inspection', label: '3. Mesh Inspection', icon: Eye },
  { id: 'skeletal_rigging', label: '4. Skeletal Rigging', icon: Cpu },
  { id: 'animation_preview', label: '5. Animation Preview', icon: Film },
  { id: 'asset_versions', label: '6. Asset Versions', icon: Archive },
  { id: 'broadcast_preview', label: '7. Broadcast Preview', icon: Radio },
  { id: 'cost_controls', label: '8. Cost Controls', icon: DollarSign },
  { id: 'job_recovery', label: '9. Job Recovery', icon: RefreshCw },
  { id: 'operator_diagnostics', label: '10. Operator Diagnostics', icon: Activity },
];

const STAGE_LABELS: Record<PipelineAssetStage, { text: string; cls: string }> = {
  STATIC_MESH: {
    text: 'Static mesh',
    cls: 'bg-amber-950 text-amber-300 border-amber-700/60',
  },
  RIG_CANDIDATE: {
    text: 'Rig candidate',
    cls: 'bg-indigo-950 text-indigo-300 border-indigo-700/60',
  },
  VERIFIED_RIGGED_MODEL: {
    text: 'Verified rigged model',
    cls: 'bg-sky-950 text-sky-300 border-sky-700/60',
  },
  ANIMATION_READY_MODEL: {
    text: 'Animation-ready model',
    cls: 'bg-teal-950 text-teal-300 border-teal-700/60',
  },
  APPROVED_ASSET: {
    text: 'Approved asset',
    cls: 'bg-emerald-950 text-emerald-300 border-emerald-700/60',
  },
  ACTIVE_BROADCAST_ASSET: {
    text: 'Active broadcast asset',
    cls: 'bg-emerald-600 text-white border-emerald-400',
  },
};

function computeJobStage(
  job: CharacterLabJobRecord,
  config: CharacterLabConfigResponse | null,
): PipelineAssetStage {
  const pointer = config?.activePointers?.[job.commentatorId];
  if (
    job.approvedAssetVersion !== null &&
    pointer &&
    pointer.activeVersion === job.approvedAssetVersion
  ) {
    return 'ACTIVE_BROADCAST_ASSET';
  }
  if (job.approvedAssetVersion !== null) {
    return 'APPROVED_ASSET';
  }
  const glbCache = job.cachedArtifacts.find(
    (a) =>
      a.kind === 'animation_glb' ||
      a.kind === 'rigged_glb' ||
      a.kind === 'model_glb',
  );
  if (glbCache?.inspection) {
    if (glbCache.inspection.hasSkeletalAnimation) {
      return 'ANIMATION_READY_MODEL';
    }
    if (
      glbCache.inspection.hasSkeleton &&
      glbCache.inspection.hasValidSkinWeights
    ) {
      return 'VERIFIED_RIGGED_MODEL';
    }
  }
  if (job.endpoint === MESHY_RIGGING_ENDPOINT) {
    return 'RIG_CANDIDATE';
  }
  return 'STATIC_MESH';
}

export const CharacterLabApp: React.FC = () => {
  // Security rule: operator session token lives strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [bootstrapOpInput, setBootstrapOpInput] = useState('operator_local');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [activeSection, setActiveSection] =
    useState<LabSectionId>('reference_studio');
  const [config, setConfig] = useState<CharacterLabConfigResponse | null>(null);
  const [jobs, setJobs] = useState<CharacterLabJobRecord[]>([]);
  const [diagnostics, setDiagnostics] =
    useState<OperatorDiagnosticsResponse | null>(null);
  const [publicBroadcastAssets, setPublicBroadcastAssets] =
    useState<PublicBroadcastCommentatorAssetsResponse | null>(null);

  const [selectedCommentator, setSelectedCommentator] =
    useState<BroadcastSpeakerId>('vance');
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  // 1. Reference Studio state
  const [uploadsByCommentator, setUploadsByCommentator] = useState<
    Partial<Record<BroadcastSpeakerId, UploadedReferenceImage[]>>
  >({});
  const [uploading, setUploading] = useState(false);

  // 2. Rodin v2.5 Mesh Generation state (pilot defaults)
  const [rodinPrompt, setRodinPrompt] = useState('');
  const [rodinTier, setRodinTier] = useState<RodinTier>(RODIN_PILOT_DEFAULTS.tier);
  const [rodinQuality, setRodinQuality] = useState<RodinQualityMeshOption>(
    RODIN_PILOT_DEFAULTS.quality_mesh_option,
  );
  const [rodinMaterial, setRodinMaterial] = useState<RodinMaterial>(
    RODIN_PILOT_DEFAULTS.material,
  );
  const [rodinTAPose, setRodinTAPose] = useState<boolean>(
    RODIN_PILOT_DEFAULTS.TAPose,
  );
  const [rodinDelight, setRodinDelight] = useState<boolean>(
    RODIN_PILOT_DEFAULTS.texture_delight,
  );
  const [rodinPreviewRender, setRodinPreviewRender] = useState<boolean>(
    RODIN_PILOT_DEFAULTS.preview_render,
  );
  const [rodinHdTexture, setRodinHdTexture] = useState<boolean>(
    RODIN_PILOT_DEFAULTS.hd_texture,
  );
  const [rodinSeed, setRodinSeed] = useState<string>('');
  const [rodinApproval, setRodinApproval] =
    useState<ServerApprovalRecord | null>(null);
  const [rodinBusy, setRodinBusy] = useState(false);

  // 3. Inspection & Comparison state
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [primaryGlb, setPrimaryGlb] = useState<ArrayBuffer | null>(null);
  const [primaryLabel, setPrimaryLabel] = useState('Active GLB');
  const [compareMode, setCompareMode] = useState(false);
  const [sourceGlb, setSourceGlb] = useState<ArrayBuffer | null>(null);
  const [sourceLabel, setSourceLabel] = useState('Source Rodin Mesh');
  const [lighting, setLighting] = useState<StudioLightingPreset>('studio');
  const [viewerReport, setViewerReport] = useState<GlbInspectionReport | null>(
    null,
  );
  const [viewerCaps, setViewerCaps] =
    useState<CommentatorAnimationCapabilities | null>(null);

  // 4. Meshy Skeletal Rigging state (strictly separate tab)
  const [rigSourceVersion, setRigSourceVersion] = useState<number | ''>('');
  const [rigHeight, setRigHeight] = useState<number>(
    MESHY_PILOT_DEFAULTS.height_meters,
  );
  const [rigTemplate, setRigTemplate] = useState<MeshySkeletonTemplate | ''>('');
  const [rigIncludeFingers, setRigIncludeFingers] = useState<boolean>(
    MESHY_PILOT_DEFAULTS.include_fingers,
  );
  const [rigEnableAnimation, setRigEnableAnimation] = useState<boolean>(
    MESHY_PILOT_DEFAULTS.enable_animation,
  );
  const [rigActionId, setRigActionId] = useState<number>(
    MESHY_PILOT_DEFAULTS.animation_action_id,
  );
  const [humanoidChecklistConfirmed, setHumanoidChecklistConfirmed] =
    useState(false);
  const [rigApproval, setRigApproval] = useState<ServerApprovalRecord | null>(
    null,
  );
  const [rigBusy, setRigBusy] = useState(false);

  // 5. Animation Preview state
  const [previewAnimState, setPreviewAnimState] =
    useState<RpsnAnimationState>('SeatedIdle');
  const [previewClipName, setPreviewClipName] = useState<string | null>(null);
  const [previewReducedMotion, setPreviewReducedMotion] = useState(false);
  const [previewVoiceMuted, setPreviewVoiceMuted] = useState(false);

  // 9. Job Recovery reconciliation inputs
  const [reconcileReqId, setReconcileReqId] = useState('');
  const [reconcileReason, setReconcileReason] = useState('');

  const refreshAuthStatus = useCallback(async (tok: string | null) => {
    try {
      const st = await characterLabApi.getAuthStatus(tok);
      setAuthStatus(st);
      if (!st.authenticated && tok) {
        setToken(null);
      }
    } catch {
      setAuthStatus(null);
    }
  }, []);

  const refreshWorkspace = useCallback(
    async (tok: string) => {
      try {
        const [cfg, jobsRes, pubRes] = await Promise.all([
          characterLabApi.getConfig(tok),
          characterLabApi.listJobs(tok),
          characterLabApi.getPublicBroadcastAssets(),
        ]);
        setConfig(cfg);
        setJobs(jobsRes.jobs);
        setPublicBroadcastAssets(pubRes);
      } catch (err) {
        if (err instanceof CharacterLabApiError && err.status === 401) {
          setToken(null);
          await refreshAuthStatus(null);
        }
      }
    },
    [refreshAuthStatus],
  );

  const refreshDiagnostics = useCallback(async (tok: string) => {
    try {
      const diag = await characterLabApi.getDiagnostics(tok);
      setDiagnostics(diag);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus(token);
  }, [token, refreshAuthStatus]);

  useEffect(() => {
    if (!token) return;
    void refreshWorkspace(token);
    void refreshDiagnostics(token);
  }, [token, refreshWorkspace, refreshDiagnostics]);

  // Sync default prompt hint on commentator switch
  useEffect(() => {
    const entry = config?.commentators.find((c) => c.id === selectedCommentator);
    if (entry && !rodinPrompt) {
      setRodinPrompt(entry.defaultPromptHint);
    }
    const versions = config?.assetVersionHistory?.[selectedCommentator] ?? [];
    if (versions.length > 0 && rigSourceVersion === '') {
      setRigSourceVersion(versions[0].assetVersion);
    }
  }, [selectedCommentator, config, rodinPrompt, rigSourceVersion]);

  // Bounded polling for active jobs (never spams fal; respects server backoff)
  useEffect(() => {
    if (!token) return;
    const activeJobs = jobs.filter(
      (j) => j.state === 'IN_QUEUE' || j.state === 'IN_PROGRESS',
    );
    if (activeJobs.length === 0) return;

    const timer = window.setInterval(async () => {
      for (const aj of activeJobs.slice(0, 3)) {
        try {
          const updated = await characterLabApi.getJob(token, aj.id, false);
          setJobs((prev) =>
            prev.map((p) => (p.id === updated.job.id ? updated.job : p)),
          );
          if (updated.job.state === 'COMPLETED' || updated.job.state === 'FAILED') {
            void refreshWorkspace(token);
          }
        } catch {
          // ignore transient poll failure
        }
      }
    }, 3500);

    return () => window.clearInterval(timer);
  }, [token, jobs, refreshWorkspace]);

  const currentUploads = uploadsByCommentator[selectedCommentator] ?? [];
  const currentVersions: CommentatorAssetManifest[] =
    config?.assetVersionHistory?.[selectedCommentator] ?? [];
  const currentActivePointer =
    config?.activePointers?.[selectedCommentator] ?? null;

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId],
  );

  const tierCompat = useMemo(
    () => isQualityCompatibleWithTier(rodinTier, rodinQuality),
    [rodinTier, rodinQuality],
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await characterLabApi.login(passcodeInput);
      setToken(res.token);
      setPasscodeInput('');
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Authentication failed.',
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleClaimBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await characterLabApi.claimBootstrap(
        bootstrapOpInput,
        passcodeInput,
      );
      setToken(res.token);
      setPasscodeInput('');
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Bootstrap claim failed.',
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await characterLabApi.logout(token);
    setToken(null);
    setConfig(null);
    setJobs([]);
    setPrimaryGlb(null);
    setSourceGlb(null);
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!token || !e.target.files || e.target.files.length === 0) return;
    const files = Array.from(e.target.files).slice(0, 5 - currentUploads.length);
    setUploading(true);
    setStatusBanner(null);
    try {
      for (const file of files) {
        const res = await characterLabApi.uploadReferenceImage(
          token,
          selectedCommentator,
          file,
        );
        setUploadsByCommentator((prev) => ({
          ...prev,
          [selectedCommentator]: [
            ...(prev[selectedCommentator] ?? []),
            res.upload,
          ],
        }));
      }
      setRodinApproval(null);
      setStatusBanner({
        kind: 'success',
        text: `Uploaded and pixel-validated ${files.length} reference image(s) to fal storage.`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Reference upload failed.',
      });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const buildRodinSettings = () => ({
    prompt: rodinPrompt.trim() || undefined,
    tier: rodinTier,
    quality_mesh_option: rodinQuality,
    geometry_file_format: 'glb',
    material: rodinMaterial,
    TAPose: rodinTAPose,
    texture_delight: rodinDelight,
    preview_render: rodinPreviewRender,
    hd_texture: rodinHdTexture,
    enable_creative_mode: false,
    enable_safety_checker: true,
    ...(rodinSeed.trim() !== '' ? { seed: Number(rodinSeed) } : {}),
  });

  const handleRequestRodinApproval = async () => {
    if (!token) return;
    setRodinBusy(true);
    setStatusBanner(null);
    try {
      const res = await characterLabApi.issueApproval(token, {
        endpoint: RODIN_V25_ENDPOINT,
        commentatorId: selectedCommentator,
        uploadIds: currentUploads.map((u) => u.uploadId),
        settings: buildRodinSettings(),
      });
      setRodinApproval(res.approval);
      setStatusBanner({
        kind: 'info',
        text: `Single-use approval ${res.approval.approvalId.slice(0, 14)}... issued ($${res.quotedCostUsd.toFixed(2)}). Click "Submit Paid Rodin Job" to execute.`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not issue approval.',
      });
    } finally {
      setRodinBusy(false);
    }
  };

  const handleSubmitRodin = async () => {
    if (!token || !rodinApproval) return;
    setRodinBusy(true);
    setStatusBanner(null);
    try {
      const res = await characterLabApi.submitRodinGeneration(token, {
        approvalId: rodinApproval.approvalId,
        commentatorId: selectedCommentator,
        uploadIds: currentUploads.map((u) => u.uploadId),
        settings: buildRodinSettings(),
      });
      setRodinApproval(null);
      setSelectedJobId(res.job.id);
      await refreshWorkspace(token);
      setStatusBanner({
        kind: 'success',
        text: `Rodin v2.5 job ${res.job.id} submitted (request_id: ${res.job.requestId ?? 'pending'}).`,
      });
      setActiveSection('job_recovery');
    } catch (err) {
      setRodinApproval(null);
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Rodin submission failed.',
      });
      await refreshWorkspace(token);
    } finally {
      setRodinBusy(false);
    }
  };

  const buildMeshySettings = () => ({
    height_meters: rigHeight,
    ...(rigTemplate ? { skeleton_template: rigTemplate } : {}),
    include_fingers: rigIncludeFingers,
    enable_animation: rigEnableAnimation,
    ...(rigEnableAnimation ? { animation_action_id: rigActionId } : {}),
    enable_safety_checker: true,
  });

  const handleRequestRigApproval = async () => {
    if (!token || typeof rigSourceVersion !== 'number') return;
    setRigBusy(true);
    setStatusBanner(null);
    try {
      const res = await characterLabApi.issueApproval(token, {
        endpoint: MESHY_RIGGING_ENDPOINT,
        commentatorId: selectedCommentator,
        sourceAssetVersion: rigSourceVersion,
        settings: buildMeshySettings(),
      });
      setRigApproval(res.approval);
      setStatusBanner({
        kind: 'info',
        text: `Single-use Meshy rigging approval issued ($${res.quotedCostUsd.toFixed(2)} for ${selectedCommentator} v${rigSourceVersion}).`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text:
          err instanceof Error ? err.message : 'Could not issue rigging approval.',
      });
    } finally {
      setRigBusy(false);
    }
  };

  const handleSubmitRig = async () => {
    if (!token || !rigApproval || typeof rigSourceVersion !== 'number') return;
    setRigBusy(true);
    setStatusBanner(null);
    try {
      const res = await characterLabApi.submitMeshyRigging(token, {
        approvalId: rigApproval.approvalId,
        commentatorId: selectedCommentator,
        sourceAssetVersion: rigSourceVersion,
        settings: buildMeshySettings(),
      });
      setRigApproval(null);
      setSelectedJobId(res.job.id);
      await refreshWorkspace(token);
      setStatusBanner({
        kind: 'success',
        text: `Meshy rigging job ${res.job.id} submitted from immutable v${rigSourceVersion}.`,
      });
      setActiveSection('job_recovery');
    } catch (err) {
      setRigApproval(null);
      setStatusBanner({
        kind: 'error',
        text:
          err instanceof Error ? err.message : 'Meshy rigging submission failed.',
      });
      await refreshWorkspace(token);
    } finally {
      setRigBusy(false);
    }
  };

  const handleInspectJobGlb = async (job: CharacterLabJobRecord) => {
    if (!token) return;
    setSelectedJobId(job.id);
    setStatusBanner(null);
    try {
      const buf = await characterLabApi.fetchPrivateJobArtifact(token, job.id);
      setPrimaryGlb(buf);
      setPrimaryLabel(
        `${job.commentatorName} · ${job.endpoint === MESHY_RIGGING_ENDPOINT ? 'Meshy Rig Candidate' : 'Rodin Static Candidate'} (${job.id.slice(0, 10)})`,
      );
      if (job.sourceAssetVersion) {
        const srcManifest = config?.assetVersionHistory?.[job.commentatorId]?.find(
          (m) => m.assetVersion === job.sourceAssetVersion,
        );
        if (srcManifest) {
          try {
            const srcBuf = await characterLabApi.fetchPublicVersionGlb(
              srcManifest.immutableModelPath,
            );
            setSourceGlb(srcBuf);
            setSourceLabel(
              `Source v${srcManifest.assetVersion} (${srcManifest.classification})`,
            );
            setCompareMode(true);
          } catch {
            setSourceGlb(null);
          }
        }
      }
      setActiveSection('mesh_inspection');
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text:
          err instanceof Error ? err.message : 'Could not load job GLB artifact.',
      });
    }
  };

  const handleInspectVersionGlb = async (manifest: CommentatorAssetManifest) => {
    setStatusBanner(null);
    try {
      const buf = await characterLabApi.fetchPublicVersionGlb(
        manifest.immutableModelPath,
      );
      setPrimaryGlb(buf);
      setPrimaryLabel(
        `${manifest.characterName} · Immutable v${manifest.assetVersion} (${manifest.classification})`,
      );
      setActiveSection('mesh_inspection');
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not load version GLB.',
      });
    }
  };

  const handleApproveJob = async (
    jobId: string,
    activateImmediately: boolean,
  ) => {
    if (!token) return;
    setStatusBanner(null);
    try {
      const res = await characterLabApi.approveJobAsset(token, jobId, {
        activateImmediately,
      });
      await refreshWorkspace(token);
      setStatusBanner({
        kind: 'success',
        text: `Approved immutable version v${res.manifest.assetVersion} (${res.manifest.classification})${activateImmediately ? ' and activated pointer.' : '.'}`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Approval failed.',
      });
    }
  };

  const handleActivateVersion = async (
    commentatorId: BroadcastSpeakerId,
    version: number,
  ) => {
    if (!token) return;
    try {
      await characterLabApi.activateVersion(token, commentatorId, version);
      await refreshWorkspace(token);
      setStatusBanner({
        kind: 'success',
        text: `Active broadcast pointer for ${commentatorId} switched to immutable v${version}.`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Activation failed.',
      });
    }
  };

  const handleRollbackVersion = async (
    commentatorId: BroadcastSpeakerId,
    targetVersion?: number,
  ) => {
    if (!token) return;
    try {
      const res = await characterLabApi.rollbackVersion(
        token,
        commentatorId,
        targetVersion,
      );
      await refreshWorkspace(token);
      setStatusBanner({
        kind: 'success',
        text: `Rolled back ${commentatorId} active pointer to immutable v${res.pointer.activeVersion}.`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // OPERATOR AUTHENTICATION GATE (Unauthenticated View)
  // ───────────────────────────────────────────────────────────────────────────
  if (!token) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md border border-slate-800 bg-slate-900 rounded-xl p-6 shadow-2xl">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-lg bg-slate-800 border border-slate-700 text-sky-400">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-wide uppercase text-white">
                RPSN Character Lab V2
              </h1>
              <p className="text-xs text-slate-400">
                Private Production 3D Asset Pipeline · Operator Gate
              </p>
            </div>
          </div>

          {authStatus?.locked ? (
            <div className="rounded-lg border border-rose-700/70 bg-rose-950/60 p-4 text-xs text-rose-200 space-y-2">
              <div className="font-semibold flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-rose-400" />
                Character Lab Locked ({authStatus.environmentMode.toUpperCase()})
              </div>
              <p>{authStatus.lockReason}</p>
              <p className="text-slate-400">
                Public broadcast routes and 30Hz matches remain 100% operational.
              </p>
            </div>
          ) : authStatus?.canBootstrapClaim ? (
            <form onSubmit={handleClaimBootstrap} className="space-y-4">
              <div className="rounded border border-amber-700/60 bg-amber-950/50 p-3 text-xs text-amber-200">
                Local development bootstrap is explicitly enabled (`CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP=true`). Claim your one-time local operator passcode.
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Local Operator ID
                </label>
                <input
                  type="text"
                  value={bootstrapOpInput}
                  onChange={(e) => setBootstrapOpInput(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  New Passcode (min 10 characters)
                </label>
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
                  required
                  minLength={10}
                />
              </div>
              {authError && (
                <div className="text-xs text-rose-400">{authError}</div>
              )}
              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm disabled:opacity-50"
              >
                {authBusy ? 'Claiming...' : 'Claim Local Operator Passcode'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4">
              <div className="text-xs text-slate-400">
                Sign in with the server-configured{' '}
                <code className="text-sky-300">CHARACTER_LAB_PASSCODE</code>.
                Session tokens remain in browser memory only and are never written
                to persistent storage.
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Server Operator Passcode
                </label>
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter CHARACTER_LAB_PASSCODE"
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                  required
                />
              </div>
              {authError && (
                <div className="rounded border border-rose-800 bg-rose-950/60 px-3 py-2 text-xs text-rose-300">
                  {authError}
                </div>
              )}
              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm disabled:opacity-50"
              >
                {authBusy ? 'Verifying...' : 'Unlock Character Lab V2'}
              </button>
            </form>
          )}

          <div className="mt-5 pt-4 border-t border-slate-800 flex items-center justify-between text-xs text-slate-500">
            <a href="/" className="text-sky-400 hover:underline">
              Return to RPSN Live Broadcast
            </a>
            <span>Zero fal calls on public routes</span>
          </div>
        </div>
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // AUTHENTICATED CHARACTER LAB V2 CONSOLE
  // ───────────────────────────────────────────────────────────────────────────
  const meshyQuotedUsd = rigEnableAnimation ? 0.32 : 0.2;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Operator Header */}
      <header className="border-b border-slate-800 bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-sky-400">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-wider uppercase text-white">
                RPSN Character Lab V2 — Production Asset Pipeline
              </h1>
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300 uppercase">
                {config?.environmentMode ?? 'dev'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Rodin v2.5 Static Mesh · Meshy Auto-Rigging · Khronos GLB Validation · Immutable Broadcast Versioning
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {config && (
            <div className="flex items-center gap-3 px-3 py-1.5 rounded bg-slate-950 border border-slate-800 font-mono">
              <span className="text-slate-400">
                Budget:{' '}
                <strong className="text-slate-100">
                  ${config.dailySpendReservedUsd.toFixed(2)} / $
                  {config.dailyBudgetUsd.toFixed(2)}
                </strong>
              </span>
              <span
                className={
                  config.envRodinEnabled && !config.uiDisarmed
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }
              >
                Rodin: {config.envRodinEnabled ? (config.uiDisarmed ? 'PAUSED' : 'ARMED') : 'ENV LOCKED'}
              </span>
              <span
                className={
                  config.envRiggingEnabled && !config.uiDisarmed
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }
              >
                Rigging: {config.envRiggingEnabled ? (config.uiDisarmed ? 'PAUSED' : 'ARMED') : 'ENV LOCKED'}
              </span>
            </div>
          )}

          <select
            aria-label="Target Commentator"
            value={selectedCommentator}
            onChange={(e) => {
              const next = e.target.value as BroadcastSpeakerId;
              setSelectedCommentator(next);
              const entry = config?.commentators.find((c) => c.id === next);
              if (entry) setRodinPrompt(entry.defaultPromptHint);
              setRodinApproval(null);
              setRigApproval(null);
              const vers = config?.assetVersionHistory?.[next] ?? [];
              setRigSourceVersion(vers[0]?.assetVersion ?? '');
            }}
            className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
          >
            {(config?.commentators ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.id}){c.supportsLiveBooth ? ' · Live Booth' : ''}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              void refreshWorkspace(token);
              void refreshDiagnostics(token);
            }}
            className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-rose-900/60 border border-slate-700 text-slate-200"
          >
            Sign Out ({authStatus?.operatorId ?? 'op'})
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        {/* Left Navigation Sidebar (10 Production Sections) */}
        <nav className="lg:w-60 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/60 p-2 flex lg:flex-col gap-1 overflow-x-auto">
          {SECTIONS.map((sec) => {
            const Icon = sec.icon;
            const active = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800/80'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{sec.label}</span>
              </button>
            );
          })}

          <div className="hidden lg:block mt-auto pt-4 px-2 border-t border-slate-800 text-[11px] text-slate-500 space-y-1">
            <div>Canonical Operator: {authStatus?.operatorId}</div>
            <div>
              Store:{' '}
              {config?.storeHealthy ? (
                <span className="text-emerald-400">SQLite WAL OK</span>
              ) : (
                <span className="text-rose-400">UNHEALTHY</span>
              )}
            </div>
            <a href="/" className="block text-sky-400 hover:underline pt-1">
              Open Public Broadcast &rarr;
            </a>
          </div>
        </nav>

        {/* Right Section Panel */}
        <main className="flex-1 p-5 overflow-y-auto space-y-5">
          {statusBanner && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs flex items-center justify-between gap-3 ${
                statusBanner.kind === 'error'
                  ? 'border-rose-700 bg-rose-950/70 text-rose-200'
                  : statusBanner.kind === 'success'
                    ? 'border-emerald-700 bg-emerald-950/70 text-emerald-200'
                    : 'border-sky-700 bg-sky-950/70 text-sky-200'
              }`}
            >
              <span>{statusBanner.text}</span>
              <button
                type="button"
                onClick={() => setStatusBanner(null)}
                className="text-slate-400 hover:text-white"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* 1. REFERENCE STUDIO */}
          {activeSection === 'reference_studio' && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white">
                    1. Reference Studio
                  </h2>
                  <p className="text-xs text-slate-400">
                    Upload 1 to 5 clean, single-view PNG/JPEG/WebP character images (128–8192 px, &le;12 MB). Streamed via Busboy, pixel-decoded server-side, and stored as server-owned uploadIds.
                  </p>
                </div>
                <label className="cursor-pointer inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white">
                  <Upload className="w-4 h-4" />
                  {uploading ? 'Validating & Uploading...' : 'Upload Reference Image'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    disabled={uploading || currentUploads.length >= 5}
                    onChange={handleUploadFile}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-200">
                    Rodin v2.5 Reference Guidelines
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-slate-400">
                    <li>Use 1–5 individual views of the SAME character (front, 3/4, side, rear).</li>
                    <li>Avoid multi-character collages or wide turnaround strips (rejected automatically).</li>
                    <li>Neutral lighting and unobstructed T/A pose silhouettes produce the cleanest rigs.</li>
                    <li>Browser-supplied external URLs are rejected — only server-owned uploadIds are accepted.</li>
                  </ul>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-200">
                    Uploaded References for {selectedCommentator} ({currentUploads.length}/5)
                  </div>
                  {currentUploads.length === 0 ? (
                    <div className="text-slate-500 py-4">
                      No references uploaded for this commentator yet.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {currentUploads.map((up) => (
                        <div
                          key={up.uploadId}
                          className="flex items-center justify-between gap-2 rounded bg-slate-950 border border-slate-800 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-slate-200 truncate">
                              {up.fileName}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono">
                              {up.width}x{up.height} · {(up.sizeBytes / 1024).toFixed(0)} KB · {up.uploadId.slice(0, 12)}
                            </div>
                            {up.warnings.map((w, idx) => (
                              <div key={idx} className="text-[11px] text-amber-400 mt-0.5">
                                {w}
                              </div>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setUploadsByCommentator((prev) => ({
                                ...prev,
                                [selectedCommentator]: (
                                  prev[selectedCommentator] ?? []
                                ).filter((x) => x.uploadId !== up.uploadId),
                              }));
                              setRodinApproval(null);
                            }}
                            className="text-rose-400 hover:text-rose-300 text-xs"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 2. MESH GENERATION (RODIN V2.5) */}
          {activeSection === 'mesh_generation' && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  2. Mesh Generation — Rodin v2.5 (`{RODIN_V25_ENDPOINT}`)
                </h2>
                <p className="text-xs text-slate-400">
                  Produces static PBR GLB meshes ($0.40 verified base). HighPack is intentionally disabled. Meshy skeletal rigging is a separate explicit step after inspection and approval.
                </p>
              </div>

              {config && !config.canGenerate && (
                <div className="rounded-lg border border-amber-700/70 bg-amber-950/60 p-3 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                  <div>
                    <div className="font-semibold">Rodin Generation Locked</div>
                    <div>{config.disabledReason}</div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-3 text-xs">
                  <div>
                    <label className="block text-slate-400 mb-1">
                      Character Prompt Hint (optional)
                    </label>
                    <textarea
                      rows={3}
                      value={rodinPrompt}
                      onChange={(e) => {
                        setRodinPrompt(e.target.value);
                        setRodinApproval(null);
                      }}
                      className="w-full rounded bg-slate-950 border border-slate-700 p-2 text-slate-100"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1">Tier</label>
                      <select
                        value={rodinTier}
                        onChange={(e) => {
                          setRodinTier(e.target.value as RodinTier);
                          setRodinApproval(null);
                        }}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      >
                        {(config?.tiers ?? []).map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">
                        Mesh Quality Option
                      </label>
                      <select
                        value={rodinQuality}
                        onChange={(e) => {
                          setRodinQuality(
                            e.target.value as RodinQualityMeshOption,
                          );
                          setRodinApproval(null);
                        }}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      >
                        {(config?.qualityMeshOptions ?? []).map((q) => (
                          <option key={q} value={q}>
                            {q}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {!tierCompat.compatible && (
                    <div className="text-rose-400 text-[11px]">
                      {tierCompat.reason}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1">Material</label>
                      <select
                        value={rodinMaterial}
                        onChange={(e) => {
                          setRodinMaterial(e.target.value as RodinMaterial);
                          setRodinApproval(null);
                        }}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      >
                        {(config?.materials ?? []).map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">
                        Seed (0–65535, optional)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={65535}
                        value={rodinSeed}
                        onChange={(e) => {
                          setRodinSeed(e.target.value);
                          setRodinApproval(null);
                        }}
                        placeholder="Auto"
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rodinTAPose}
                        onChange={(e) => {
                          setRodinTAPose(e.target.checked);
                          setRodinApproval(null);
                        }}
                      />
                      TAPose (recommended for rigging)
                    </label>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rodinDelight}
                        onChange={(e) => {
                          setRodinDelight(e.target.checked);
                          setRodinApproval(null);
                        }}
                      />
                      texture_delight
                    </label>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rodinPreviewRender}
                        onChange={(e) => {
                          setRodinPreviewRender(e.target.checked);
                          setRodinApproval(null);
                        }}
                      />
                      preview_render
                    </label>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rodinHdTexture}
                        onChange={(e) => {
                          setRodinHdTexture(e.target.checked);
                          setRodinApproval(null);
                        }}
                      />
                      hd_texture (off for pilot)
                    </label>
                  </div>
                </div>

                {/* Single-Use Server Approval Panel */}
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 flex flex-col justify-between space-y-4 text-xs">
                  <div className="space-y-2">
                    <div className="font-semibold text-white">
                      Explicit Two-Step Paid Approval
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-3 font-mono space-y-1">
                      <div>Endpoint: {RODIN_V25_ENDPOINT}</div>
                      <div>Commentator: {selectedCommentator}</div>
                      <div>Uploaded References: {currentUploads.length}</div>
                      <div>Format: GLB (PBR) · HighPack: DISABLED</div>
                      <div className="text-sky-300 font-semibold pt-1">
                        Verified Quoted Cost: $0.40 USD
                      </div>
                    </div>
                    {rodinApproval && (
                      <div className="rounded border border-emerald-700/70 bg-emerald-950/60 p-3 text-emerald-200 font-mono">
                        <div>Approval ID: {rodinApproval.approvalId}</div>
                        <div>
                          Expires:{' '}
                          {new Date(rodinApproval.expiresAt).toLocaleTimeString()}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={
                        rodinBusy ||
                        !config?.canGenerate ||
                        currentUploads.length === 0 ||
                        !tierCompat.compatible
                      }
                      onClick={handleRequestRodinApproval}
                      className="w-full py-2.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-semibold disabled:opacity-40"
                    >
                      Step 1: Request Single-Use Approval Quote ($0.40)
                    </button>
                    <button
                      type="button"
                      disabled={rodinBusy || !rodinApproval || !config?.canGenerate}
                      onClick={handleSubmitRodin}
                      className="w-full py-2.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold disabled:opacity-40"
                    >
                      Step 2: Submit Paid Rodin v2.5 Job
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 3. MESH INSPECTION (SINGLE + SIDE-BY-SIDE COMPARISON) */}
          {activeSection === 'mesh_inspection' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    3. Mesh Inspection & Side-by-Side Comparison
                  </h2>
                  <p className="text-xs text-slate-400">
                    Inspect Khronos GLB validation, triangle/VRAM budgets, skeletal weights, and compare Source Rodin Mesh vs Meshy Rigged GLB before promoting to an immutable version.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <select
                    value={lighting}
                    onChange={(e) =>
                      setLighting(e.target.value as StudioLightingPreset)
                    }
                    className="rounded bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-white"
                  >
                    <option value="studio">Studio Neutral</option>
                    <option value="broadcast">Broadcast Booth Warm</option>
                    <option value="tesseract">Tesseract Cyan Rim</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setCompareMode((v) => !v)}
                    className={`px-3 py-1.5 rounded border ${
                      compareMode
                        ? 'bg-sky-600 text-white border-sky-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                  >
                    {compareMode ? 'Side-by-Side ON' : 'Side-by-Side Compare'}
                  </button>
                </div>
              </div>

              <div
                className={`grid gap-4 ${
                  compareMode ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {compareMode && (
                  <CharacterLabViewer3D
                    glbBuffer={sourceGlb}
                    label={sourceLabel}
                    lighting={lighting}
                    heightClass="h-[420px]"
                  />
                )}
                <CharacterLabViewer3D
                  glbBuffer={primaryGlb}
                  label={primaryLabel}
                  lighting={lighting}
                  activeState={previewAnimState}
                  activeClipName={previewClipName}
                  reducedMotion={previewReducedMotion}
                  voiceMuted={previewVoiceMuted}
                  heightClass="h-[420px]"
                  onInspected={(rep, caps) => {
                    setViewerReport(rep);
                    setViewerCaps(caps);
                  }}
                />
              </div>

              {selectedJob && selectedJob.state === 'COMPLETED' && (
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-semibold text-white">
                      Promote Completed Job {selectedJob.id} to Immutable Version
                    </div>
                    <div className="text-slate-400">
                      Creates a new immutable <code>versions/v&lt;N&gt;/</code> directory after server-side Khronos <code>gltf-validator</code> and performance budget verification.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleApproveJob(selectedJob.id, false)}
                      className="px-3 py-2 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-semibold"
                    >
                      Approve Immutable Version
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveJob(selectedJob.id, true)}
                      className="px-3 py-2 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                    >
                      Approve &amp; Set Active Pointer
                    </button>
                  </div>
                </div>
              )}

              {viewerReport && viewerReport.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-800 bg-amber-950/40 p-3 text-xs text-amber-200 space-y-1">
                  <div className="font-semibold">Inspection Warnings</div>
                  {viewerReport.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 4. SKELETAL RIGGING (MESHY) */}
          {activeSection === 'skeletal_rigging' && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  4. Skeletal Rigging — Meshy (`{MESHY_RIGGING_ENDPOINT}`)
                </h2>
                <p className="text-xs text-slate-400">
                  Explicit manual rigging stage. Never auto-triggers after Rodin. Accepts ONLY an approved immutable local GLB version uploaded server-side to fal storage. Provides humanoid body rigging + optional animation clip (does NOT provide facial rigging or phoneme lip-sync).
                </p>
              </div>

              {config && !config.canRig && (
                <div className="rounded-lg border border-amber-700/70 bg-amber-950/60 p-3 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                  <div>
                    <div className="font-semibold">Meshy Rigging Locked</div>
                    <div>{config.riggingDisabledReason}</div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-3">
                  <div>
                    <label className="block text-slate-400 mb-1">
                      Approved Immutable Source Version ({selectedCommentator})
                    </label>
                    <select
                      value={rigSourceVersion}
                      onChange={(e) => {
                        setRigSourceVersion(
                          e.target.value ? Number(e.target.value) : '',
                        );
                        setRigApproval(null);
                      }}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-2 text-white"
                    >
                      <option value="">Select approved version...</option>
                      {currentVersions.map((v) => (
                        <option key={v.assetVersion} value={v.assetVersion}>
                          v{v.assetVersion} · {v.classification} ·{' '}
                          {v.triangleCount.toLocaleString()} tris · sha256:
                          {v.sha256.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1">
                        Height (meters)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min={0.5}
                        max={3.5}
                        value={rigHeight}
                        onChange={(e) => {
                          setRigHeight(Number(e.target.value));
                          setRigApproval(null);
                        }}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">
                        Skeleton Template
                      </label>
                      <select
                        value={rigTemplate}
                        onChange={(e) => {
                          setRigTemplate(
                            e.target.value as MeshySkeletonTemplate | '',
                          );
                          setRigApproval(null);
                        }}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                      >
                        <option value="">Standard Meshy Default</option>
                        {(config?.skeletonTemplates ?? []).map((tpl) => (
                          <option key={tpl} value={tpl}>
                            {tpl}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rigIncludeFingers}
                        onChange={(e) => {
                          setRigIncludeFingers(e.target.checked);
                          setRigApproval(null);
                        }}
                      />
                      include_fingers (default false for clean booth performance)
                    </label>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={rigEnableAnimation}
                        onChange={(e) => {
                          setRigEnableAnimation(e.target.checked);
                          setRigApproval(null);
                        }}
                      />
                      enable_animation (+$0.12 verified addon)
                    </label>
                    {rigEnableAnimation && (
                      <div>
                        <label className="block text-slate-400 mb-1">
                          animation_action_id (0 = Idle default, 0..696)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={696}
                          value={rigActionId}
                          onChange={(e) => {
                            setRigActionId(Number(e.target.value));
                            setRigApproval(null);
                          }}
                          className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"
                        />
                      </div>
                    )}
                  </div>

                  <div className="rounded border border-slate-700 bg-slate-950 p-3 space-y-1.5">
                    <div className="font-semibold text-slate-200">
                      Humanoid Silhouette Verification Checklist
                    </div>
                    <label className="flex items-start gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={humanoidChecklistConfirmed}
                        onChange={(e) =>
                          setHumanoidChecklistConfirmed(e.target.checked)
                        }
                        className="mt-0.5"
                      />
                      <span>
                        Confirmed the inspected source GLB is a clean humanoid T/A-pose figure with separated limbs and zero floating props. (Failure never modifies the approved source Rodin mesh.)
                      </span>
                    </label>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="font-semibold text-white">
                      Meshy Rigging Cost &amp; Single-Use Approval
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-3 font-mono space-y-1">
                      <div>Endpoint: {MESHY_RIGGING_ENDPOINT}</div>
                      <div>Base Rigging: $0.20 USD</div>
                      <div>
                        Animation Add-on:{' '}
                        {rigEnableAnimation ? '+$0.12 USD' : '$0.00 (disabled)'}
                      </div>
                      <div className="text-sky-300 font-semibold pt-1">
                        Total Verified Quote: ${meshyQuotedUsd.toFixed(2)} USD
                      </div>
                    </div>
                    {rigApproval && (
                      <div className="rounded border border-emerald-700/70 bg-emerald-950/60 p-3 text-emerald-200 font-mono">
                        <div>Approval ID: {rigApproval.approvalId}</div>
                        <div>
                          Expires:{' '}
                          {new Date(rigApproval.expiresAt).toLocaleTimeString()}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={
                        rigBusy ||
                        !config?.canRig ||
                        typeof rigSourceVersion !== 'number' ||
                        !humanoidChecklistConfirmed
                      }
                      onClick={handleRequestRigApproval}
                      className="w-full py-2.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-semibold disabled:opacity-40"
                    >
                      Step 1: Request Meshy Rigging Approval ($
                      {meshyQuotedUsd.toFixed(2)})
                    </button>
                    <button
                      type="button"
                      disabled={rigBusy || !rigApproval || !config?.canRig}
                      onClick={handleSubmitRig}
                      className="w-full py-2.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-40"
                    >
                      Step 2: Submit Paid Meshy Rigging Job
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 5. ANIMATION PREVIEW (12 RPSN STATES) */}
          {activeSection === 'animation_preview' && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  5. Animation Preview — RPSN 12-State Character Director
                </h2>
                <p className="text-xs text-slate-400">
                  Preview deterministic broadcast states driven by commentary/speech lifecycle. Unsupported capabilities (such as facial phoneme lip-sync on models without verified morph targets) are honestly disabled.
                </p>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <div className="xl:col-span-2">
                  <CharacterLabViewer3D
                    glbBuffer={primaryGlb}
                    label={`${primaryLabel} · State: ${previewAnimState}`}
                    lighting={lighting}
                    activeState={previewAnimState}
                    activeClipName={previewClipName}
                    reducedMotion={previewReducedMotion}
                    voiceMuted={previewVoiceMuted}
                    heightClass="h-[420px]"
                    onInspected={(rep, caps) => {
                      setViewerReport(rep);
                      setViewerCaps(caps);
                    }}
                  />
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-4 text-xs">
                  <div>
                    <div className="font-semibold text-white mb-2">
                      12 RPSN Broadcast States
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {RPSN_ANIMATION_STATES.map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setPreviewAnimState(st)}
                          className={`px-2 py-1.5 rounded text-left font-mono text-[11px] border ${
                            previewAnimState === st
                              ? 'bg-sky-600 text-white border-sky-500'
                              : 'bg-slate-950 text-slate-300 border-slate-800 hover:bg-slate-800'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    <div className="font-semibold text-white">
                      Imported GLB Clips
                    </div>
                    {viewerCaps && viewerCaps.importedClipNames.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {viewerCaps.importedClipNames.map((name) => (
                          <button
                            key={name}
                            type="button"
                            onClick={() => setPreviewClipName(name)}
                            className={`px-2 py-1 rounded font-mono text-[11px] border ${
                              previewClipName === name
                                ? 'bg-emerald-600 text-white border-emerald-500'
                                : 'bg-slate-950 text-slate-300 border-slate-800'
                            }`}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="text-slate-500">
                        No embedded skeletal clips detected in loaded GLB. Using procedural bone / broadcast motion layer.
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    <div className="font-semibold text-white">
                      Accessibility &amp; Capability Truth
                    </div>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={previewReducedMotion}
                        onChange={(e) =>
                          setPreviewReducedMotion(e.target.checked)
                        }
                      />
                      reducedMotion (dampens motion 80%)
                    </label>
                    <label className="flex items-center gap-2 text-slate-300">
                      <input
                        type="checkbox"
                        checked={previewVoiceMuted}
                        onChange={(e) => setPreviewVoiceMuted(e.target.checked)}
                      />
                      voiceMuted (softens speech cadence)
                    </label>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5 text-[11px]">
                      <div className="text-slate-400">
                        Facial Morph Lip-Sync:{' '}
                        <strong
                          className={
                            viewerCaps?.supportsFacialLipSync
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }
                        >
                          {viewerCaps?.supportsFacialLipSync
                            ? `Supported (${viewerCaps.morphTargetCount} morph targets)`
                            : 'Disabled — model has 0 mouth morph targets (Meshy provides body rigging only)'}
                        </strong>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 6. ASSET VERSIONS (IMMUTABLE + ROLLBACK) */}
          {activeSection === 'asset_versions' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    6. Immutable Asset Versions &amp; Rollback ({selectedCommentator})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Every approved version lives immutably under{' '}
                    <code>versions/v&lt;N&gt;/model.glb</code>. Activation &amp; rollback atomically swap <code>active.json</code> without mutating prior binaries.
                  </p>
                </div>
                {currentActivePointer?.previousVersion && (
                  <button
                    type="button"
                    onClick={() => handleRollbackVersion(selectedCommentator)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-700 hover:bg-amber-600 text-white text-xs font-semibold"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Quick Rollback to v{currentActivePointer.previousVersion}
                  </button>
                )}
              </div>

              {currentVersions.length === 0 ? (
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-6 text-xs text-slate-400">
                  No immutable approved versions exist yet for {selectedCommentator}. Procedural fallback remains active.
                </div>
              ) : (
                <div className="space-y-2">
                  {currentVersions.map((ver) => {
                    const isActive =
                      currentActivePointer?.activeVersion === ver.assetVersion;
                    return (
                      <div
                        key={ver.assetVersion}
                        className="rounded-lg border border-slate-800 bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-white text-sm">
                              v{ver.assetVersion}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                isActive
                                  ? STAGE_LABELS.ACTIVE_BROADCAST_ASSET.cls
                                  : STAGE_LABELS.APPROVED_ASSET.cls
                              }`}
                            >
                              {isActive
                                ? 'Active broadcast asset'
                                : 'Approved asset'}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
                              {ver.classification}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {ver.modelEndpoint} · {ver.triangleCount.toLocaleString()} tris ·{' '}
                            {ver.boneCount} bones · {ver.animationClips.length} clips ·{' '}
                            {ver.estimatedTextureMemoryMB.toFixed(1)} MB VRAM · sha256:{' '}
                            {ver.sha256.slice(0, 12)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Approved by {ver.approvedBy} on{' '}
                            {new Date(ver.approvedAt).toLocaleString()}
                            {ver.sourceAssetVersion
                              ? ` · Rigged from immutable v${ver.sourceAssetVersion}`
                              : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleInspectVersionGlb(ver)}
                            className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
                          >
                            Inspect 3D
                          </button>
                          {!isActive && (
                            <button
                              type="button"
                              onClick={() =>
                                handleActivateVersion(
                                  ver.characterId,
                                  ver.assetVersion,
                                )
                              }
                              className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                            >
                              Activate Pointer
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 7. BROADCAST PREVIEW */}
          {activeSection === 'broadcast_preview' && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  7. Broadcast Preview — Live Booth Integration Status
                </h2>
                <p className="text-xs text-slate-400">
                  Public broadcast reads strictly from read-only{' '}
                  <code>/api/broadcast/commentator-assets</code> with zero fal dependencies. Swaps activate only at safe phase boundaries (<code>pre_match</code> / <code>post_match</code>, never <code>live_match</code>).
                </p>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 text-xs flex items-center justify-between">
                <div>
                  <div className="font-semibold text-white">
                    Live Imported Commentators Feature Flag (
                    <code>CHARACTER_LAB_LIVE_IMPORTED_COMMENTATORS</code>)
                  </div>
                  <div className="text-slate-400">
                    Disabled by default so procedural booth rigs remain untouched until verified.
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded font-mono font-semibold ${
                    publicBroadcastAssets?.liveImportedCommentatorsEnabled
                      ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                      : 'bg-slate-800 text-slate-300 border border-slate-700'
                  }`}
                >
                  {publicBroadcastAssets?.liveImportedCommentatorsEnabled
                    ? 'ENABLED'
                    : 'DISABLED (PROCEDURAL FALLBACK)'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                {LIVE_BOOTH_COMMENTATOR_IDS.map((cid) => {
                  const feed = publicBroadcastAssets?.commentators?.[cid];
                  const seatX = cid === 'mara' ? '-2.15' : cid === 'vance' ? '0.00' : '+2.15';
                  return (
                    <div
                      key={cid}
                      className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-white uppercase">
                          {cid}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          Seat X: {seatX}
                        </span>
                      </div>
                      {feed ? (
                        <div className="space-y-1 text-emerald-300 font-mono text-[11px]">
                          <div>Active: v{feed.pointer.activeVersion}</div>
                          <div>Class: {feed.pointer.classification}</div>
                          <div>Path: {feed.pointer.modelPath}</div>
                        </div>
                      ) : (
                        <div className="text-slate-400 text-[11px]">
                          Using permanent procedural broadcast rig fallback.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 8. COST CONTROLS */}
          {activeSection === 'cost_controls' && config && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  8. Cost Controls &amp; Hard Billing Protection
                </h2>
                <p className="text-xs text-slate-400">
                  Environment gates (<code>CHARACTER_LAB_ENABLED</code>, <code>CHARACTER_LAB_RIGGING_ENABLED</code>) are non-overridable from the UI. Transactional SQLite WAL reservations count queued, processing, unresolved, and completed jobs.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-1">
                  <div className="text-slate-400 uppercase text-[10px]">
                    Daily USD Budget (Global)
                  </div>
                  <div className="text-xl font-mono font-bold text-white">
                    ${config.dailySpendReservedUsd.toFixed(2)} / $
                    {config.dailyBudgetUsd.toFixed(2)}
                  </div>
                  <div className="text-slate-400">
                    Remaining: ${config.dailyBudgetRemainingUsd.toFixed(2)} USD
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-1">
                  <div className="text-slate-400 uppercase text-[10px]">
                    Rodin v2.5 Daily Quota
                  </div>
                  <div className="text-xl font-mono font-bold text-white">
                    {config.dailyUsedToday} / {config.dailyLimit}
                  </div>
                  <div className="text-slate-400">
                    Env Gate: {config.envRodinEnabled ? 'TRUE' : 'FALSE (LOCKED)'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-1">
                  <div className="text-slate-400 uppercase text-[10px]">
                    Meshy Rigging Daily Quota
                  </div>
                  <div className="text-xl font-mono font-bold text-white">
                    {config.riggingDailyUsedToday} / {config.riggingDailyLimit}
                  </div>
                  <div className="text-slate-400">
                    Env Gate:{' '}
                    {config.envRiggingEnabled ? 'TRUE' : 'FALSE (LOCKED)'}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-white">
                    UI Emergency Safety Pause Switch
                  </div>
                  <div className="text-slate-400">
                    Can ONLY disarm/pause paid submissions. Cannot override server env <code>false</code>.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await characterLabApi.setUiDisarmed(
                        token,
                        !config.uiDisarmed,
                      );
                      await refreshWorkspace(token);
                    } catch (err) {
                      setStatusBanner({
                        kind: 'error',
                        text:
                          err instanceof Error ? err.message : 'Update failed.',
                      });
                    }
                  }}
                  className={`px-4 py-2 rounded font-semibold ${
                    config.uiDisarmed
                      ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                      : 'bg-rose-700 hover:bg-rose-600 text-white'
                  }`}
                >
                  {config.uiDisarmed
                    ? 'Resume UI Safety Gate'
                    : 'Emergency Disarm (Pause Paid Calls)'}
                </button>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 text-xs text-slate-300 space-y-1">
                <div className="font-semibold text-white">
                  SDK Single-Attempt Billing Protection
                </div>
                <p className="text-slate-400">{config.sdkRetryPolicyNote}</p>
              </div>
            </section>
          )}

          {/* 9. JOB RECOVERY */}
          {activeSection === 'job_recovery' && (
            <section className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-white">
                  9. Job Recovery &amp; Durable Queue Ledger
                </h2>
                <p className="text-xs text-slate-400">
                  Persisted in SQLite WAL. Ambiguous submissions (<code>SUBMISSION_UNKNOWN</code>) are never auto-retried; reconcile using a verified fal <code>request_id</code> or an audited not-enqueued confirmation.
                </p>
              </div>

              {jobs.length === 0 ? (
                <div className="rounded-lg border border-slate-800 bg-slate-900 p-6 text-xs text-slate-400">
                  No Character Lab jobs recorded yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {jobs.map((job) => {
                    const stage = computeJobStage(job, config);
                    const badge = STAGE_LABELS[stage];
                    return (
                      <div
                        key={job.id}
                        className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-white">
                              {job.id}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-sky-300">
                              {job.endpoint}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-200">
                              {job.state}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badge.cls}`}
                            >
                              {badge.text}
                            </span>
                            {job.staleDetectedAt && (
                              <span className="px-2 py-0.5 rounded bg-rose-950 border border-rose-700 text-rose-300 text-[10px]">
                                STALE (&gt;15m)
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-slate-400">
                            ${job.reservedCostUsd.toFixed(2)} ·{' '}
                            {job.commentatorName}
                            {job.requestId ? ` · req:${job.requestId}` : ''}
                          </div>
                        </div>

                        {job.error && (
                          <div className="rounded bg-rose-950/60 border border-rose-800 p-2.5 text-rose-200">
                            <strong>{job.error.code}:</strong> {job.error.message}{' '}
                            <span className="text-slate-300">
                              — {job.error.remedy}
                            </span>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          {(job.state === 'IN_QUEUE' ||
                            job.state === 'IN_PROGRESS') && (
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await characterLabApi.getJob(
                                  token,
                                  job.id,
                                  true,
                                );
                                setJobs((prev) =>
                                  prev.map((p) =>
                                    p.id === res.job.id ? res.job : p,
                                  ),
                                );
                              }}
                              className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
                            >
                              Poll fal Status
                            </button>
                          )}

                          {job.state === 'COMPLETED' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleInspectJobGlb(job)}
                                className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                              >
                                Inspect Candidate GLB
                              </button>
                              <button
                                type="button"
                                onClick={() => handleApproveJob(job.id, false)}
                                className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-semibold"
                              >
                                Approve Immutable Version
                              </button>
                            </>
                          )}
                        </div>

                        {job.state === 'SUBMISSION_UNKNOWN' && (
                          <div className="rounded border border-amber-800 bg-amber-950/40 p-3 space-y-2">
                            <div className="font-semibold text-amber-200">
                              Manual Reconciliation Required
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <input
                                type="text"
                                placeholder="Verified fal request_id"
                                value={reconcileReqId}
                                onChange={(e) =>
                                  setReconcileReqId(e.target.value)
                                }
                                className="flex-1 min-w-[200px] rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white font-mono"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await characterLabApi.reconcileJob(
                                      token,
                                      job.id,
                                      {
                                        action: 'attach_request_id',
                                        requestId: reconcileReqId,
                                      },
                                    );
                                    setReconcileReqId('');
                                    await refreshWorkspace(token);
                                  } catch (err) {
                                    setStatusBanner({
                                      kind: 'error',
                                      text:
                                        err instanceof Error
                                          ? err.message
                                          : 'Reconcile failed.',
                                    });
                                  }
                                }}
                                className="px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                              >
                                Verify &amp; Attach request_id
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <input
                                type="text"
                                placeholder="Audit note confirming fal dashboard shows no enqueued job..."
                                value={reconcileReason}
                                onChange={(e) =>
                                  setReconcileReason(e.target.value)
                                }
                                className="flex-1 min-w-[200px] rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await characterLabApi.reconcileJob(
                                      token,
                                      job.id,
                                      {
                                        action: 'confirm_not_enqueued',
                                        reason: reconcileReason,
                                      },
                                    );
                                    setReconcileReason('');
                                    await refreshWorkspace(token);
                                  } catch (err) {
                                    setStatusBanner({
                                      kind: 'error',
                                      text:
                                        err instanceof Error
                                          ? err.message
                                          : 'Cancel failed.',
                                    });
                                  }
                                }}
                                className="px-3 py-1.5 rounded bg-slate-800 hover:bg-rose-800 border border-slate-700 text-slate-200"
                              >
                                Confirm Not Enqueued (Audit)
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 10. OPERATOR DIAGNOSTICS */}
          {activeSection === 'operator_diagnostics' && diagnostics && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white">
                    10. Operator Diagnostics (Redacted — Zero Secrets)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Server health, SQLite WAL durability status, active session count, and recent immutable audit log.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await characterLabApi.revokeAllSessions(token);
                    setToken(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-rose-800 hover:bg-rose-700 text-white text-xs font-semibold"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  Revoke All Operator Sessions
                </button>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs font-mono">
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <div className="text-slate-500">Node.js</div>
                  <div className="text-white font-semibold">
                    {diagnostics.nodeVersion}
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <div className="text-slate-500">Storage Backend</div>
                  <div className="text-white font-semibold">
                    {diagnostics.storageBackend} (
                    {diagnostics.storageDurable ? 'DURABLE' : 'EPHEMERAL'})
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <div className="text-slate-500">Store Integrity</div>
                  <div
                    className={
                      diagnostics.storeHealthy
                        ? 'text-emerald-400 font-semibold flex items-center gap-1'
                        : 'text-rose-400 font-semibold'
                    }
                  >
                    {diagnostics.storeHealthy && (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {diagnostics.storeHealthy ? 'HEALTHY' : 'FAIL-CLOSED'}
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <div className="text-slate-500">Active Sessions</div>
                  <div className="text-white font-semibold">
                    {diagnostics.activeSessionCount} · Webhook:{' '}
                    {diagnostics.webhookConfigured ? 'ON' : 'POLL'}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900 p-4 space-y-2 text-xs">
                <div className="font-semibold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Recent Immutable Audit Events
                </div>
                {diagnostics.recentAuditEvents.length === 0 ? (
                  <div className="text-slate-500">No audit events recorded yet.</div>
                ) : (
                  <div className="max-h-72 overflow-y-auto space-y-1.5 font-mono text-[11px]">
                    {diagnostics.recentAuditEvents.map((ev, idx) => (
                      <div
                        key={idx}
                        className="rounded bg-slate-950 border border-slate-800 px-3 py-1.5 flex flex-wrap justify-between gap-2"
                      >
                        <span className="text-sky-300">
                          [{ev.action}] {ev.jobId.slice(0, 10)} · {ev.operatorId}
                        </span>
                        <span className="text-slate-300">{ev.detail}</span>
                        <span className="text-slate-500">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
};

export default CharacterLabApp;
