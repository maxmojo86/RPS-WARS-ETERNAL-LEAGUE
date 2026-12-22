import type { BroadcastSpeakerId, CommentatorId } from '../types/league.ts';

export const RODIN_V25_ENDPOINT = 'fal-ai/hyper3d/rodin/v2.5' as const;
export const MESHY_RIGGING_ENDPOINT = 'fal-ai/meshy/rigging' as const;

export type CharacterLabEndpoint =
  | typeof RODIN_V25_ENDPOINT
  | typeof MESHY_RIGGING_ENDPOINT;

/** @deprecated Alias preserved for backwards compatibility with V1 imports. */
export const FAL_RIGGING_CANDIDATE_ENDPOINT = MESHY_RIGGING_ENDPOINT;

export const CHARACTER_LAB_APPROVAL_TOKEN =
  'APPROVE_PAID_RODIN_GENERATION' as const;

export function isPrivateCharacterLabRoute(
  pathname: string,
  search: string,
): boolean {
  const params = new URLSearchParams(search);
  if (params.get('broadcast') === 'true' || params.get('broadcast') === '1') {
    return false;
  }
  if (
    pathname === '/character-lab' ||
    pathname.startsWith('/character-lab/')
  ) {
    return true;
  }
  const labParam = params.get('lab') ?? params.get('characterLab');
  return labParam === '1' || labParam === 'true';
}

export const JOB_STATES = [
  'DRAFT',
  'UPLOADING',
  'READY',
  'SUBMITTING',
  'IN_QUEUE',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'SUBMISSION_UNKNOWN',
] as const;

export type CharacterLabJobState = (typeof JOB_STATES)[number];

export const RODIN_TIERS = [
  'Gen-2.5-Minimum',
  'Gen-2.5-Extreme-Low',
  'Gen-2.5-Low',
  'Gen-2.5-Medium',
  'Gen-2.5-High',
  'Gen-2.5-Extreme-High',
] as const;

export type RodinTier = (typeof RODIN_TIERS)[number];

export const RODIN_MATERIALS = ['PBR', 'Shaded', 'All', 'None'] as const;

export type RodinMaterial = (typeof RODIN_MATERIALS)[number];

export const RODIN_QUALITY_MESH_OPTIONS = [
  'Auto',
  '4K Quad',
  '8K Quad',
  '18K Quad',
  '50K Quad',
  '100K Quad',
  '200K Quad',
  '2K Triangle',
  '20K Triangle',
  '50K Triangle',
  '150K Triangle',
  '500K Triangle',
  '1M Triangle',
  '2M Triangle',
] as const;

export type RodinQualityMeshOption = (typeof RODIN_QUALITY_MESH_OPTIONS)[number];

export const MESHY_SKELETON_TEMPLATES = [
  'meshyrig',
  'mixamo',
  'ue5_mannequin',
  'unity_humanoid',
  'maya_human_ik',
  'blender_rigify_basic_human',
  'max_biped',
  'cc5_hd_neutral_base',
  'daz_genesis9',
] as const;

export type MeshySkeletonTemplate = (typeof MESHY_SKELETON_TEMPLATES)[number];

export const RODIN_PILOT_DEFAULTS = {
  tier: 'Gen-2.5-High' as RodinTier,
  quality_mesh_option: '20K Triangle' as RodinQualityMeshOption,
  geometry_file_format: 'glb' as const,
  material: 'PBR' as RodinMaterial,
  TAPose: true,
  texture_delight: true,
  preview_render: true,
  hd_texture: false,
  enable_creative_mode: false,
  enable_safety_checker: true,
} as const;

export const MESHY_PILOT_DEFAULTS = {
  height_meters: 1.7,
  skeleton_template: null as MeshySkeletonTemplate | null,
  include_fingers: false,
  enable_animation: true,
  animation_action_id: 0,
  enable_safety_checker: true,
} as const;

export interface CanonicalCommentatorEntry {
  id: BroadcastSpeakerId;
  name: string;
  shortName: string;
  role: string;
  category: 'booth_commentator' | 'correspondent' | 'aftershow_pundit';
  accentHex: string;
  supportsLiveBooth: boolean;
  defaultPromptHint: string;
}

export const LIVE_BOOTH_COMMENTATOR_IDS: readonly CommentatorId[] = [
  'vance',
  'mara',
  'brix',
] as const;

export const CANONICAL_COMMENTATORS: readonly CanonicalCommentatorEntry[] = [
  {
    id: 'vance',
    name: 'Vance Sterling',
    shortName: 'Vance',
    role: 'Play-by-Play Commentator',
    category: 'booth_commentator',
    accentHex: '#38BDF8',
    supportsLiveBooth: true,
    defaultPromptHint:
      'Stylized futuristic sports broadcast play-by-play commentator wearing tailored navy broadcast blazer and headset microphone, clean humanoid silhouette, full body T/A pose.',
  },
  {
    id: 'mara',
    name: 'Dr. Mara Chen',
    shortName: 'Dr. Chen',
    role: 'Tactical Analyst',
    category: 'booth_commentator',
    accentHex: '#A78BFA',
    supportsLiveBooth: true,
    defaultPromptHint:
      'Stylized futuristic tactical sports analyst wearing sleek violet-trimmed studio jacket and glasses, clean humanoid silhouette, full body T/A pose.',
  },
  {
    id: 'brix',
    name: 'Brix Kowalski',
    shortName: 'Brix',
    role: 'Color Analyst',
    category: 'booth_commentator',
    accentHex: '#F59E0B',
    supportsLiveBooth: true,
    defaultPromptHint:
      'Stylized former championship athlete turned broadcast color analyst in amber-accented studio attire, athletic build, full body T/A pose.',
  },
  {
    id: 'mike',
    name: 'Mike Check',
    shortName: 'Mike Check',
    role: 'Stadium Correspondent',
    category: 'correspondent',
    accentHex: '#2563EB',
    supportsLiveBooth: false,
    defaultPromptHint:
      'Stylized anthropomorphic broadcast microphone correspondent character in royal blue wool blazer weave, expressive studio reporter, full body.',
  },
  {
    id: 'gideon',
    name: 'Gideon Slate',
    shortName: 'Gideon',
    role: 'Rock Pundit · The Final Cut',
    category: 'aftershow_pundit',
    accentHex: '#F97316',
    supportsLiveBooth: false,
    defaultPromptHint:
      'Stylized veteran sports pundit with chiseled granite aesthetic and copper-accented studio coat, full body.',
  },
  {
    id: 'celeste',
    name: 'Celeste Moreau',
    shortName: 'Celeste',
    role: 'Paper Pundit · The Final Cut',
    category: 'aftershow_pundit',
    accentHex: '#38BDF8',
    supportsLiveBooth: false,
    defaultPromptHint:
      'Stylized poised game-theory sports pundit in crisp origami-structured architectural studio attire, full body.',
  },
  {
    id: 'tomas',
    name: 'Tomas Lindqvist',
    shortName: 'Tomas',
    role: 'Scissors Pundit · The Final Cut',
    category: 'aftershow_pundit',
    accentHex: '#EF4444',
    supportsLiveBooth: false,
    defaultPromptHint:
      'Stylized sharp high-tempo sports pundit in crimson-accented tailored broadcast suit, full body.',
  },
] as const;

export const CANONICAL_COMMENTATOR_IDS = new Set<string>(
  CANONICAL_COMMENTATORS.map((c) => c.id),
);

export function getCanonicalCommentator(
  id: string,
): CanonicalCommentatorEntry | undefined {
  return CANONICAL_COMMENTATORS.find((c) => c.id === id);
}

export function isQualityCompatibleWithTier(
  tier: RodinTier,
  quality: RodinQualityMeshOption,
): { compatible: boolean; reason?: string } {
  if (quality === 'Auto') {
    return { compatible: true };
  }
  if (tier === 'Gen-2.5-Minimum') {
    if (quality !== '50K Triangle') {
      return {
        compatible: false,
        reason:
          'Gen-2.5-Minimum automatically locks output to 50K Triangle. Select "Auto" or "50K Triangle", or choose a higher tier.',
      };
    }
    return { compatible: true };
  }
  if (
    quality === '2M Triangle' &&
    tier !== 'Gen-2.5-High' &&
    tier !== 'Gen-2.5-Extreme-High'
  ) {
    return {
      compatible: false,
      reason:
        '"2M Triangle" is only supported on Gen-2.5-High and Gen-2.5-Extreme-High tiers.',
    };
  }
  if (
    quality === '2K Triangle' &&
    (tier === 'Gen-2.5-High' || tier === 'Gen-2.5-Extreme-High')
  ) {
    return {
      compatible: false,
      reason:
        'Gen-2.5-High and Gen-2.5-Extreme-High require at least "20K Triangle" for triangle meshes (2K Triangle is not supported on High tiers).',
    };
  }
  return { compatible: true };
}

export interface RodinV25Input {
  image_urls: string[];
  prompt?: string;
  tier: RodinTier;
  geometry_file_format: 'glb';
  material: RodinMaterial;
  quality_mesh_option: RodinQualityMeshOption;
  TAPose: boolean;
  texture_delight: boolean;
  enable_creative_mode: boolean;
  hd_texture: boolean;
  preview_render: boolean;
  enable_safety_checker: boolean;
  use_original_alpha?: boolean;
  seed?: number;
}

export interface MeshyRiggingInput {
  model_url: string;
  height_meters: number;
  skeleton_template?: MeshySkeletonTemplate | null;
  include_fingers: boolean;
  enable_animation: boolean;
  animation_action_id?: number;
  enable_safety_checker: boolean;
}

export interface FalFileArtifact {
  url: string;
  file_name?: string;
  file_size?: number;
  content_type?: string;
}

export interface FalTextureArtifact extends FalFileArtifact {
  width?: number | null;
  height?: number | null;
}

export interface RodinV25Output {
  model_mesh: FalFileArtifact;
  textures: FalTextureArtifact[];
  model_meshes?: FalFileArtifact[];
  seed?: number;
}

export interface MeshyBasicAnimations {
  walking_glb?: FalFileArtifact | null;
  walking_fbx?: FalFileArtifact | null;
  walking_armature_glb?: FalFileArtifact | null;
  running_glb?: FalFileArtifact | null;
  running_fbx?: FalFileArtifact | null;
  running_armature_glb?: FalFileArtifact | null;
}

export interface MeshyRiggingOutput {
  rigged_character_glb?: FalFileArtifact | null;
  rigged_character_fbx?: FalFileArtifact | null;
  basic_animations?: MeshyBasicAnimations | null;
  animation_glb?: FalFileArtifact | null;
  animation_fbx?: FalFileArtifact | null;
  rig_task_id?: string | null;
}

export interface UploadedReferenceImage {
  uploadId: string;
  commentatorId: BroadcastSpeakerId;
  fileName: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  sizeBytes: number;
  width: number;
  height: number;
  sha256: string;
  falUrl: string;
  uploadedAt: number;
  warnings: string[];
}

export type CharacterAssetClassification =
  | 'UNRIGGED MESH'
  | 'RIGGED CHARACTER'
  | 'ANIMATED CHARACTER';

export type PipelineAssetStage =
  | 'STATIC_MESH'
  | 'RIG_CANDIDATE'
  | 'VERIFIED_RIGGED_MODEL'
  | 'ANIMATION_READY_MODEL'
  | 'APPROVED_ASSET'
  | 'ACTIVE_BROADCAST_ASSET';

export interface GlbPerformanceBudget {
  maxTriangles: number;
  maxFileSizeBytes: number;
  maxTextureCount: number;
  maxTextureDimension: number;
  maxEstimatedTextureMemoryMB: number;
  maxBones: number;
}

export const DEFAULT_RUNTIME_GLB_BUDGET: GlbPerformanceBudget = {
  maxTriangles: 85_000,
  maxFileSizeBytes: 25 * 1024 * 1024,
  maxTextureCount: 12,
  maxTextureDimension: 4096,
  maxEstimatedTextureMemoryMB: 64,
  maxBones: 180,
};

export interface GlbTextureDimensionInfo {
  index: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  estimatedMemoryBytes: number;
}

export interface GlbAnimationClipInfo {
  name: string;
  durationSeconds: number;
  channelCount: number;
  skeletalChannelCount: number;
  transformChannelCount: number;
  morphChannelCount: number;
}

export interface GlbInspectionReport {
  validGlb: boolean;
  glbVersion: number;
  byteLength: number;
  triangleCount: number;
  vertexCount: number;
  meshCount: number;
  materialCount: number;
  materialNames: string[];
  textureCount: number;
  textureDimensions: GlbTextureDimensionInfo[];
  estimatedTextureMemoryMB: number;
  hasPbrMaterials: boolean;
  hasSkeleton: boolean;
  hasValidSkinWeights: boolean;
  boneCount: number;
  boneNames: string[];
  animationClipCount: number;
  animationClipNames: string[];
  animationClips: GlbAnimationClipInfo[];
  hasTransformAnimation: boolean;
  hasSkeletalAnimation: boolean;
  hasMorphTargets: boolean;
  morphTargetCount: number;
  extensionsRequired: string[];
  extensionsUsed: string[];
  hasExternalReferences: boolean;
  hasNonFiniteTransforms: boolean;
  boundingBox: {
    width: number;
    height: number;
    depth: number;
  } | null;
  classification: CharacterAssetClassification;
  budgetPassed: boolean;
  budgetViolations: string[];
  validatorErrors: string[];
  warnings: string[];
}

export interface CharacterLabQueueLog {
  timestamp: number;
  message: string;
}

export interface CharacterLabAuditEntry {
  timestamp: number;
  operatorId: string;
  action: string;
  detail: string;
}

export type CharacterLabErrorCode =
  | 'MISSING_FAL_KEY'
  | 'CHARACTER_LAB_LOCKED'
  | 'GENERATION_DISABLED'
  | 'RIGGING_DISABLED'
  | 'EPHEMERAL_STORAGE_BLOCKED'
  | 'PERSISTENCE_UNAVAILABLE'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_INVALID_OR_EXPIRED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INVALID_COMMENTATOR_ID'
  | 'INVALID_IMAGE_FILE'
  | 'IMAGE_TOO_LARGE'
  | 'INVALID_IMAGE_DIMENSIONS'
  | 'MULTI_CHARACTER_COLLAGE_SUSPECTED'
  | 'INVALID_INPUT_SCHEMA'
  | 'DUPLICATE_OR_UNRESOLVED_SUBMISSION'
  | 'DAILY_LIMIT_REACHED'
  | 'DAILY_BUDGET_EXCEEDED'
  | 'RATE_LIMITED'
  | 'FAL_AUTH_FAILED'
  | 'FAL_BILLING_OR_LOCKED'
  | 'FAL_RATE_LIMITED'
  | 'FAL_QUEUE_TIMEOUT'
  | 'FAL_GENERATION_FAILED'
  | 'SUBMISSION_AMBIGUOUS'
  | 'EXPIRED_RESULT_URL'
  | 'INVALID_GLB_FILE'
  | 'UNSAFE_URL_OR_REDIRECT'
  | 'TRANSFER_LIMIT_EXCEEDED'
  | 'JOB_NOT_FOUND'
  | 'ASSET_SAVE_FAILED'
  | 'WEBHOOK_VERIFICATION_FAILED'
  | 'INTERNAL_ERROR';

export interface CharacterLabJobError {
  code: CharacterLabErrorCode;
  message: string;
  remedy: string;
  httpStatus?: number;
  retryable: boolean;
}

export interface LocalCachedArtifact {
  kind:
    | 'model_glb'
    | 'rigged_glb'
    | 'animation_glb'
    | 'walking_glb'
    | 'running_glb'
    | 'rigged_fbx'
    | 'animation_fbx'
    | 'texture';
  label: string;
  relativePath: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  sourceUrl: string;
  inspection?: GlbInspectionReport;
  cachedAt: number;
}

export interface ServerApprovalRecord {
  approvalId: string;
  operatorId: string;
  endpoint: CharacterLabEndpoint;
  commentatorId: BroadcastSpeakerId;
  inputFingerprint: string;
  sourceAssetHash: string;
  quotedCostUsd: number;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
  jobId: string | null;
}

export interface CharacterLabJobRecord {
  id: string;
  ownerId: string;
  commentatorId: BroadcastSpeakerId;
  commentatorName: string;
  endpoint: CharacterLabEndpoint;
  state: CharacterLabJobState;
  requestId: string | null;
  statusUrl: string | null;
  responseUrl: string | null;
  approvalId: string;
  parentJobId: string | null;
  sourceAssetVersion: number | null;
  sourceAssetHash: string;
  inputFingerprint: string;
  input: RodinV25Input | MeshyRiggingInput;
  referenceUploads: Array<{
    uploadId: string;
    fileName: string;
    mimeType: string;
    width: number;
    height: number;
    sizeBytes: number;
    sha256: string;
    falUrl: string;
  }>;
  quotedCostUsd: number;
  reservedCostUsd: number;
  estimatedCostUsd: number;
  pricingVerified: boolean;
  operatorApprovedAt: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  queuePosition: number | null;
  pollCount: number;
  nextPollAfter: number;
  staleDetectedAt: number | null;
  logs: CharacterLabQueueLog[];
  auditTrail: CharacterLabAuditEntry[];
  result: {
    modelMesh?: FalFileArtifact;
    textures: FalTextureArtifact[];
    modelMeshes?: FalFileArtifact[];
    seed: number | null;
    riggedCharacterGlb?: FalFileArtifact | null;
    riggedCharacterFbx?: FalFileArtifact | null;
    basicAnimations?: MeshyBasicAnimations | null;
    animationGlb?: FalFileArtifact | null;
    animationFbx?: FalFileArtifact | null;
    rigTaskId?: string | null;
    fetchedAt: number;
  } | null;
  cachedArtifacts: LocalCachedArtifact[];
  approvedAssetVersion: number | null;
  error: CharacterLabJobError | null;
}

export interface CommentatorAssetManifest {
  schemaVersion: '2.0';
  characterId: BroadcastSpeakerId;
  characterName: string;
  characterRole: string;
  modelEndpoint: CharacterLabEndpoint;
  pipelineStage: PipelineAssetStage;
  jobId: string;
  requestId: string;
  parentJobId: string | null;
  sourceAssetVersion: number | null;
  sourceAssetHash: string;
  riggingProvenance: {
    rigged: boolean;
    endpoint: typeof MESHY_RIGGING_ENDPOINT | null;
    rigJobId: string | null;
    rigRequestId: string | null;
    rigTaskId: string | null;
    skeletonTemplate: string | null;
    includeFingers: boolean;
    enableAnimation: boolean;
    animationActionId: number | null;
  };
  generationSettings: Record<string, unknown>;
  seed: number | null;
  assetVersion: number;
  immutableModelPath: string;
  immutableManifestPath: string;
  activeModelPath: string;
  versionedModelPath: string;
  fileSizeBytes: number;
  sha256: string;
  triangleCount: number;
  vertexCount: number;
  materialCount: number;
  textureCount: number;
  estimatedTextureMemoryMB: number;
  riggingStatus: 'unrigged' | 'rigged';
  hasValidSkinWeights: boolean;
  boneCount: number;
  animationStatus: 'none' | 'transform' | 'skeletal';
  animationClips: string[];
  hasMorphTargets: boolean;
  boundingBox: { width: number; height: number; depth: number } | null;
  budgetPassed: boolean;
  classification: CharacterAssetClassification;
  approvalStatus: 'approved';
  approvedBy: string;
  approvedAt: string;
}

export interface ActiveCommentatorPointer {
  schemaVersion: '2.0';
  characterId: BroadcastSpeakerId;
  activeVersion: number;
  manifestPath: string;
  modelPath: string;
  sha256: string;
  classification: CharacterAssetClassification;
  activatedBy: string;
  activatedAt: string;
  previousVersion: number | null;
}

export interface CharacterLabPricingInfo {
  endpoint: CharacterLabEndpoint;
  verified: boolean;
  baseCostUsd: number;
  animationAddonUsd?: number;
  highPackAddonUsd?: number;
  currency: 'USD';
  sourceNote: string;
  pricingUrl: string;
  creditsUrl: string;
}

export interface CharacterLabConfigResponse {
  endpoint: typeof RODIN_V25_ENDPOINT;
  riggingEndpoint: typeof MESHY_RIGGING_ENDPOINT;
  riggingCandidateEndpoint: typeof MESHY_RIGGING_ENDPOINT;
  environmentMode: 'production' | 'development';
  falKeyConfigured: boolean;
  storageDurable: boolean;
  storeHealthy: boolean;
  storeError: string | null;
  /** Non-overridable server environment gates */
  envRodinEnabled: boolean;
  envRiggingEnabled: boolean;
  /** UI safety pause switch (can ONLY disarm, never override env false) */
  uiDisarmed: boolean;
  generationMasterEnabled: boolean;
  canGenerate: boolean;
  canRig: boolean;
  disabledReason: string | null;
  riggingDisabledReason: string | null;
  dailyLimit: number;
  dailyUsedToday: number;
  dailyRemaining: number;
  riggingDailyLimit: number;
  riggingDailyUsedToday: number;
  riggingDailyRemaining: number;
  dailyBudgetUsd: number;
  dailySpendReservedUsd: number;
  dailyBudgetRemainingUsd: number;
  liveImportedCommentatorsEnabled: boolean;
  pricing: CharacterLabPricingInfo;
  riggingPricing: CharacterLabPricingInfo;
  rodinPilotDefaults: typeof RODIN_PILOT_DEFAULTS;
  meshyPilotDefaults: typeof MESHY_PILOT_DEFAULTS;
  commentators: CanonicalCommentatorEntry[];
  tiers: readonly RodinTier[];
  materials: readonly RodinMaterial[];
  qualityMeshOptions: readonly RodinQualityMeshOption[];
  skeletonTemplates: readonly MeshySkeletonTemplate[];
  performanceBudget: GlbPerformanceBudget;
  existingManifests: Partial<Record<BroadcastSpeakerId, CommentatorAssetManifest>>;
  activePointers: Partial<Record<BroadcastSpeakerId, ActiveCommentatorPointer>>;
  assetVersionHistory: Partial<
    Record<BroadcastSpeakerId, CommentatorAssetManifest[]>
  >;
  sdkRetryPolicyNote: string;
}

export interface PublicBroadcastCommentatorAssetsResponse {
  liveImportedCommentatorsEnabled: boolean;
  commentators: Partial<
    Record<
      CommentatorId,
      {
        pointer: ActiveCommentatorPointer;
        manifest: CommentatorAssetManifest;
      }
    >
  >;
}
