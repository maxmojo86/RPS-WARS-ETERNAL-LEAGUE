import type { BroadcastSpeakerId } from '../types/league.ts';

export const RODIN_V25_ENDPOINT = 'fal-ai/hyper3d/rodin/v2.5' as const;

/**
 * Candidate rigging endpoint documented for a future skeletal rigging pipeline.
 * Must NOT be invoked by the Rodin v2.5 mesh generation service.
 */
export const FAL_RIGGING_CANDIDATE_ENDPOINT = 'fal-ai/meshy/rigging' as const;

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

export interface CanonicalCommentatorEntry {
  id: BroadcastSpeakerId;
  name: string;
  shortName: string;
  role: string;
  category: 'booth_commentator' | 'correspondent' | 'aftershow_pundit';
  accentHex: string;
  defaultPromptHint: string;
}

/**
 * Canonical RPSN Commentator & Broadcast Talent Registry.
 * Strictly preserves existing canonical IDs from src/types/league.ts,
 * src/engine/commentary/types.ts, and src/engine/broadcast/punditEngine.ts.
 */
export const CANONICAL_COMMENTATORS: readonly CanonicalCommentatorEntry[] = [
  {
    id: 'vance',
    name: 'Vance Sterling',
    shortName: 'Vance',
    role: 'Play-by-Play Commentator',
    category: 'booth_commentator',
    accentHex: '#38BDF8',
    defaultPromptHint:
      'Stylized futuristic sports broadcast play-by-play commentator wearing tailored navy broadcast blazer and headset microphone, clean silhouette, full body.',
  },
  {
    id: 'mara',
    name: 'Dr. Mara Chen',
    shortName: 'Dr. Chen',
    role: 'Tactical Analyst',
    category: 'booth_commentator',
    accentHex: '#A78BFA',
    defaultPromptHint:
      'Stylized futuristic tactical sports analyst wearing sleek violet-trimmed studio jacket and holographic earpiece, full body.',
  },
  {
    id: 'brix',
    name: 'Brix Kowalski',
    shortName: 'Brix',
    role: 'Color Analyst',
    category: 'booth_commentator',
    accentHex: '#F59E0B',
    defaultPromptHint:
      'Stylized former championship athlete turned broadcast color analyst in amber-accented studio attire, athletic build, full body.',
  },
  {
    id: 'mike',
    name: 'Mike Check',
    shortName: 'Mike Check',
    role: 'Stadium Correspondent',
    category: 'correspondent',
    accentHex: '#2563EB',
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

/**
 * Tier-to-quality compatibility check matching official Rodin v2.5 documentation:
 * - Gen-2.5-Minimum forces 50K Triangle override (compatible with Auto or 50K Triangle).
 * - Gen-2.5-Extreme-Low, Gen-2.5-Low, Gen-2.5-Medium support up to 1M Triangle (not 2M Triangle).
 * - Gen-2.5-High, Gen-2.5-Extreme-High support 20K..2M Triangle (not 2K Triangle) plus Quad modes.
 */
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
  hasPbrMaterials: boolean;
  hasSkeleton: boolean;
  boneCount: number;
  animationClipCount: number;
  animationClipNames: string[];
  hasMorphTargets: boolean;
  morphTargetCount: number;
  boundingBox: {
    width: number;
    height: number;
    depth: number;
  } | null;
  classification: CharacterAssetClassification;
  warnings: string[];
}

export interface CharacterLabQueueLog {
  timestamp: number;
  message: string;
}

export type CharacterLabErrorCode =
  | 'MISSING_FAL_KEY'
  | 'GENERATION_DISABLED'
  | 'APPROVAL_REQUIRED'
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
  | 'RATE_LIMITED'
  | 'FAL_AUTH_FAILED'
  | 'FAL_BILLING_OR_LOCKED'
  | 'FAL_RATE_LIMITED'
  | 'FAL_QUEUE_TIMEOUT'
  | 'FAL_GENERATION_FAILED'
  | 'SUBMISSION_AMBIGUOUS'
  | 'EXPIRED_RESULT_URL'
  | 'INVALID_GLB_FILE'
  | 'JOB_NOT_FOUND'
  | 'ASSET_SAVE_FAILED'
  | 'INTERNAL_ERROR';

export interface CharacterLabJobError {
  code: CharacterLabErrorCode;
  message: string;
  remedy: string;
  httpStatus?: number;
  retryable: boolean;
}

export interface CharacterLabJobRecord {
  id: string;
  ownerId: string;
  commentatorId: BroadcastSpeakerId;
  commentatorName: string;
  endpoint: typeof RODIN_V25_ENDPOINT;
  state: CharacterLabJobState;
  requestId: string | null;
  inputFingerprint: string;
  input: RodinV25Input;
  referenceUploads: Array<{
    uploadId: string;
    fileName: string;
    mimeType: string;
    width: number;
    height: number;
    sizeBytes: number;
    falUrl: string;
  }>;
  estimatedCostUsd: number;
  pricingVerified: boolean;
  operatorApprovedAt: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  queuePosition: number | null;
  logs: CharacterLabQueueLog[];
  result: {
    modelMesh: FalFileArtifact;
    textures: FalTextureArtifact[];
    modelMeshes?: FalFileArtifact[];
    seed: number | null;
    fetchedAt: number;
  } | null;
  approvedAssetVersion: number | null;
  error: CharacterLabJobError | null;
}

export interface CommentatorAssetManifest {
  schemaVersion: '1.0';
  characterId: BroadcastSpeakerId;
  characterName: string;
  characterRole: string;
  modelEndpoint: typeof RODIN_V25_ENDPOINT;
  jobId: string;
  requestId: string;
  generationSettings: Omit<RodinV25Input, 'image_urls'> & {
    referenceImageCount: number;
  };
  seed: number | null;
  assetVersion: number;
  activeModelPath: string;
  versionedModelPath: string;
  fileSizeBytes: number;
  sha256: string;
  triangleCount: number;
  materialCount: number;
  textureCount: number;
  riggingStatus: 'unrigged' | 'rigged';
  boneCount: number;
  animationStatus: 'none' | 'animated';
  animationClips: string[];
  hasMorphTargets: boolean;
  classification: CharacterAssetClassification;
  approvalStatus: 'approved';
  approvedBy: string;
  approvedAt: string;
}

export interface CharacterLabPricingInfo {
  endpoint: typeof RODIN_V25_ENDPOINT;
  verified: boolean;
  baseCostUsd: number | null;
  highPackAddonUsd: number | null;
  currency: 'USD';
  sourceNote: string;
  pricingUrl: string;
  creditsUrl: string;
}

export interface CharacterLabConfigResponse {
  endpoint: typeof RODIN_V25_ENDPOINT;
  riggingCandidateEndpoint: typeof FAL_RIGGING_CANDIDATE_ENDPOINT;
  falKeyConfigured: boolean;
  generationMasterEnabled: boolean;
  canGenerate: boolean;
  disabledReason: string | null;
  dailyLimit: number;
  dailyUsedToday: number;
  dailyRemaining: number;
  pricing: CharacterLabPricingInfo;
  commentators: CanonicalCommentatorEntry[];
  tiers: readonly RodinTier[];
  materials: readonly RodinMaterial[];
  qualityMeshOptions: readonly RodinQualityMeshOption[];
  existingManifests: Partial<Record<BroadcastSpeakerId, CommentatorAssetManifest>>;
}
