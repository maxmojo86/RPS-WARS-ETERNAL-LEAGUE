import {
  FAL_RIGGING_CANDIDATE_ENDPOINT,
  type CharacterAssetClassification,
} from '../../shared/characterLabTypes.ts';

export interface SkeletalRiggingInput {
  characterId: string;
  sourceGlbPath: string;
  sourceAssetVersion: number;
  targetPose: 'T-Pose' | 'A-Pose';
  includeStandardBroadcastIdleClips: boolean;
}

export interface SkeletalRiggingResult {
  endpoint: typeof FAL_RIGGING_CANDIDATE_ENDPOINT;
  requestId: string;
  riggedGlbUrl: string;
  boneCount: number;
  animationClips: string[];
  classification: Extract<
    CharacterAssetClassification,
    'RIGGED CHARACTER' | 'ANIMATED CHARACTER'
  >;
}

/**
 * Separate Skeletal Rigging Service Interface.
 *
 * Rodin v2.5 generates static unrigged 3D character meshes ("UNRIGGED MESH").
 * A future rigging stage (candidate endpoint: fal-ai/meshy/rigging) can implement
 * this interface to rig approved T/A-pose commentator meshes without altering the
 * Rodin v2.5 generation service, GLB viewer, or versioned manifest loader.
 */
export interface ISkeletalRiggingService {
  readonly candidateEndpoint: typeof FAL_RIGGING_CANDIDATE_ENDPOINT;
  readonly isEnabled: boolean;
  submitRiggingJob(input: SkeletalRiggingInput): Promise<SkeletalRiggingResult>;
}

export class UnconfiguredRiggingService implements ISkeletalRiggingService {
  public readonly candidateEndpoint = FAL_RIGGING_CANDIDATE_ENDPOINT;
  public readonly isEnabled = false;

  public async submitRiggingJob(
    _input: SkeletalRiggingInput,
  ): Promise<SkeletalRiggingResult> {
    throw new Error(
      `Skeletal rigging pipeline (${this.candidateEndpoint}) is an unconfigured future stage and is intentionally disabled in Character Lab v1.`,
    );
  }
}
