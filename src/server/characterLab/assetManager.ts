import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_RUNTIME_GLB_BUDGET,
  getCanonicalCommentator,
  LIVE_BOOTH_COMMENTATOR_IDS,
  MESHY_RIGGING_ENDPOINT,
  type ActiveCommentatorPointer,
  type CharacterLabJobRecord,
  type CommentatorAssetManifest,
  type GlbInspectionReport,
  type GlbPerformanceBudget,
  type LocalCachedArtifact,
  type PipelineAssetStage,
  type PublicBroadcastCommentatorAssetsResponse,
} from '../../shared/characterLabTypes.ts';
import type { BroadcastSpeakerId, CommentatorId } from '../../types/league.ts';
import { validateGlbServer } from './glbServerValidator.ts';
import {
  ConcurrencySemaphore,
  streamValidatedArtifact,
} from './security.ts';

export const MAX_GLB_ARTIFACT_BYTES = 25 * 1024 * 1024; // 25 MB hard cap for runtime GLBs
export const MAX_AUX_ARTIFACT_BYTES = 40 * 1024 * 1024; // 40 MB cap for optional FBX/textures

export interface AssetManagerOptions {
  /** Public approved broadcast assets root, e.g. <root>/public/assets/characters */
  publicAssetsDir: string;
  /** Private durable candidate cache root, e.g. <dataDir>/private-assets */
  privateAssetsDir: string;
  extraAllowedArtifactHosts?: string[];
  allowHttpForAllowedHosts?: boolean;
  fetchImpl?: typeof fetch;
  performanceBudget?: GlbPerformanceBudget;
  maxConcurrentDownloads?: number;
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
}

function safeSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Invalid path segment.');
  }
  return cleaned;
}

export class CharacterLabAssetManager {
  private readonly publicAssetsDir: string;
  private readonly privateAssetsDir: string;
  private readonly extraAllowedArtifactHosts: string[];
  private readonly allowHttpForAllowedHosts: boolean;
  private readonly fetchImpl?: typeof fetch;
  private readonly performanceBudget: GlbPerformanceBudget;
  private readonly semaphore: ConcurrencySemaphore;

  constructor(options: AssetManagerOptions) {
    this.publicAssetsDir = path.resolve(options.publicAssetsDir);
    this.privateAssetsDir = path.resolve(options.privateAssetsDir);
    this.extraAllowedArtifactHosts = options.extraAllowedArtifactHosts ?? [];
    this.allowHttpForAllowedHosts = Boolean(options.allowHttpForAllowedHosts);
    this.fetchImpl = options.fetchImpl;
    this.performanceBudget =
      options.performanceBudget ?? DEFAULT_RUNTIME_GLB_BUDGET;
    this.semaphore = new ConcurrencySemaphore(
      options.maxConcurrentDownloads ?? 4,
    );
    fs.mkdirSync(this.publicAssetsDir, { recursive: true });
    fs.mkdirSync(this.privateAssetsDir, { recursive: true });
  }

  public getPerformanceBudget(): GlbPerformanceBudget {
    return this.performanceBudget;
  }

  public getPublicAssetsDir(): string {
    return this.publicAssetsDir;
  }

  public getPrivateAssetsDir(): string {
    return this.privateAssetsDir;
  }

  private getCommentatorPublicDir(commentatorId: BroadcastSpeakerId): string {
    return path.join(this.publicAssetsDir, safeSegment(commentatorId));
  }

  private getVersionDir(
    commentatorId: BroadcastSpeakerId,
    version: number,
  ): string {
    return path.join(
      this.getCommentatorPublicDir(commentatorId),
      'versions',
      `v${version}`,
    );
  }

  private getPrivateJobDir(jobId: string): string {
    return path.join(this.privateAssetsDir, safeSegment(jobId));
  }

  /**
   * Streams & validates a remote fal artifact URL with redirect-hop SSRF validation
   * and bounded byte allocation before buffering.
   */
  public async downloadValidatedArtifact(
    url: string,
    maxBytes = MAX_GLB_ARTIFACT_BYTES,
  ): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
    const res = await streamValidatedArtifact(url, {
      maxBytes,
      maxRedirects: 3,
      extraAllowedHosts: this.extraAllowedArtifactHosts,
      allowHttpForAllowedHosts: this.allowHttpForAllowedHosts,
      fetchImpl: this.fetchImpl,
      semaphore: this.semaphore,
    });
    return {
      buffer: res.buffer,
      contentType: res.contentType,
      finalUrl: res.finalUrl,
    };
  }

  /**
   * Immediately downloads completed Rodin or Meshy artifacts into durable PRIVATE
   * candidate storage (never public until operator approves) and independently
   * validates every GLB artifact with structural inspection + Khronos gltf-validator.
   */
  public async cacheCompletedJobArtifacts(
    job: CharacterLabJobRecord,
  ): Promise<LocalCachedArtifact[]> {
    if (!job.result) return [];

    const targets: Array<{
      kind: LocalCachedArtifact['kind'];
      label: string;
      url: string;
      fileName: string;
      isGlb: boolean;
    }> = [];

    if (job.result.modelMesh?.url) {
      targets.push({
        kind: 'model_glb',
        label: 'Rodin Static Mesh (GLB)',
        url: job.result.modelMesh.url,
        fileName: 'rodin_model.glb',
        isGlb: true,
      });
    }
    if (job.result.riggedCharacterGlb?.url) {
      targets.push({
        kind: 'rigged_glb',
        label: 'Meshy Rigged Character (GLB)',
        url: job.result.riggedCharacterGlb.url,
        fileName: 'rigged_character.glb',
        isGlb: true,
      });
    }
    if (job.result.animationGlb?.url) {
      targets.push({
        kind: 'animation_glb',
        label: 'Meshy Animated Character (GLB)',
        url: job.result.animationGlb.url,
        fileName: 'animation.glb',
        isGlb: true,
      });
    }
    if (job.result.basicAnimations?.walking_glb?.url) {
      targets.push({
        kind: 'walking_glb',
        label: 'Meshy Basic Walking (GLB)',
        url: job.result.basicAnimations.walking_glb.url,
        fileName: 'walking.glb',
        isGlb: true,
      });
    }
    if (job.result.basicAnimations?.running_glb?.url) {
      targets.push({
        kind: 'running_glb',
        label: 'Meshy Basic Running (GLB)',
        url: job.result.basicAnimations.running_glb.url,
        fileName: 'running.glb',
        isGlb: true,
      });
    }
    if (job.result.riggedCharacterFbx?.url) {
      targets.push({
        kind: 'rigged_fbx',
        label: 'Meshy Rigged Character (FBX)',
        url: job.result.riggedCharacterFbx.url,
        fileName: 'rigged_character.fbx',
        isGlb: false,
      });
    }
    if (job.result.animationFbx?.url) {
      targets.push({
        kind: 'animation_fbx',
        label: 'Meshy Animated Character (FBX)',
        url: job.result.animationFbx.url,
        fileName: 'animation.fbx',
        isGlb: false,
      });
    }

    const jobDir = this.getPrivateJobDir(job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    const cached: LocalCachedArtifact[] = [];

    for (const target of targets) {
      // Reuse already-cached artifact if present on disk
      const diskPath = path.join(jobDir, safeSegment(target.fileName));
      const existing = job.cachedArtifacts.find(
        (a) => a.kind === target.kind && a.fileName === target.fileName,
      );
      if (existing && fs.existsSync(diskPath)) {
        cached.push(existing);
        continue;
      }

      const downloaded = await this.downloadValidatedArtifact(
        target.url,
        target.isGlb ? MAX_GLB_ARTIFACT_BYTES : MAX_AUX_ARTIFACT_BYTES,
      );

      let inspection: GlbInspectionReport | undefined;
      if (target.isGlb) {
        inspection = await validateGlbServer(
          downloaded.buffer,
          this.performanceBudget,
        );
      }

      atomicWriteFile(diskPath, downloaded.buffer);
      const sha256 = crypto
        .createHash('sha256')
        .update(downloaded.buffer)
        .digest('hex');

      cached.push({
        kind: target.kind,
        label: target.label,
        relativePath: `${safeSegment(job.id)}/${safeSegment(target.fileName)}`,
        fileName: target.fileName,
        contentType: target.isGlb
          ? 'model/gltf-binary'
          : downloaded.contentType,
        sizeBytes: downloaded.buffer.length,
        sha256,
        sourceUrl: target.url,
        ...(inspection ? { inspection } : {}),
        cachedAt: Date.now(),
      });
    }

    return cached;
  }

  public readPrivateCachedArtifact(
    jobId: string,
    fileName: string,
  ): { buffer: Buffer; filePath: string } | null {
    const filePath = path.join(
      this.getPrivateJobDir(jobId),
      safeSegment(fileName),
    );
    if (!fs.existsSync(filePath)) return null;
    return { buffer: fs.readFileSync(filePath), filePath };
  }

  /**
   * Resolves an explicitly approved immutable GLB version on disk for rigging input.
   * Ensures Meshy rigging NEVER reads arbitrary browser paths or unapproved files.
   */
  public readApprovedVersionGlb(
    commentatorId: BroadcastSpeakerId,
    version: number,
  ): { buffer: Buffer; manifest: CommentatorAssetManifest; filePath: string } {
    const manifest = this.readVersionManifest(commentatorId, version);
    if (!manifest) {
      throw new Error(
        `Approved asset version v${version} for "${commentatorId}" does not exist.`,
      );
    }
    const filePath = path.join(
      this.getVersionDir(commentatorId, version),
      'model.glb',
    );
    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Immutable GLB binary missing for ${commentatorId} v${version}.`,
      );
    }
    const buffer = fs.readFileSync(filePath);
    const actualHash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualHash !== manifest.sha256) {
      throw new Error(
        `Integrity hash mismatch for ${commentatorId} v${version}; refusing to use modified file.`,
      );
    }
    return { buffer, manifest, filePath };
  }

  public readVersionManifest(
    commentatorId: BroadcastSpeakerId,
    version: number,
  ): CommentatorAssetManifest | null {
    const manifestPath = path.join(
      this.getVersionDir(commentatorId, version),
      'manifest.json',
    );
    if (!fs.existsSync(manifestPath)) return null;
    try {
      return JSON.parse(
        fs.readFileSync(manifestPath, 'utf8'),
      ) as CommentatorAssetManifest;
    } catch {
      return null;
    }
  }

  public getVersionHistory(
    commentatorId: BroadcastSpeakerId,
  ): CommentatorAssetManifest[] {
    const versionsRoot = path.join(
      this.getCommentatorPublicDir(commentatorId),
      'versions',
    );
    if (!fs.existsSync(versionsRoot)) return [];

    const entries = fs.readdirSync(versionsRoot, { withFileTypes: true });
    const manifests: CommentatorAssetManifest[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = entry.name.match(/^v(\d+)$/);
      if (!match) continue;
      const version = Number(match[1]);
      const manifest = this.readVersionManifest(commentatorId, version);
      if (manifest) manifests.push(manifest);
    }
    manifests.sort((a, b) => b.assetVersion - a.assetVersion);
    return manifests;
  }

  public getActivePointer(
    commentatorId: BroadcastSpeakerId,
  ): ActiveCommentatorPointer | null {
    const pointerPath = path.join(
      this.getCommentatorPublicDir(commentatorId),
      'active.json',
    );
    if (!fs.existsSync(pointerPath)) return null;
    try {
      return JSON.parse(
        fs.readFileSync(pointerPath, 'utf8'),
      ) as ActiveCommentatorPointer;
    } catch {
      return null;
    }
  }

  public getActiveManifest(
    commentatorId: BroadcastSpeakerId,
  ): CommentatorAssetManifest | null {
    const pointer = this.getActivePointer(commentatorId);
    if (pointer) {
      const versioned = this.readVersionManifest(
        commentatorId,
        pointer.activeVersion,
      );
      if (versioned) return versioned;
    }
    const history = this.getVersionHistory(commentatorId);
    return history[0] ?? null;
  }

  public getAllManifestsAndPointers(): {
    existingManifests: Partial<Record<BroadcastSpeakerId, CommentatorAssetManifest>>;
    activePointers: Partial<Record<BroadcastSpeakerId, ActiveCommentatorPointer>>;
    assetVersionHistory: Partial<
      Record<BroadcastSpeakerId, CommentatorAssetManifest[]>
    >;
  } {
    const existingManifests: Partial<
      Record<BroadcastSpeakerId, CommentatorAssetManifest>
    > = {};
    const activePointers: Partial<
      Record<BroadcastSpeakerId, ActiveCommentatorPointer>
    > = {};
    const assetVersionHistory: Partial<
      Record<BroadcastSpeakerId, CommentatorAssetManifest[]>
    > = {};

    if (!fs.existsSync(this.publicAssetsDir)) {
      return { existingManifests, activePointers, assetVersionHistory };
    }

    const dirs = fs.readdirSync(this.publicAssetsDir, { withFileTypes: true });
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const canonical = getCanonicalCommentator(dir.name);
      if (!canonical) continue;
      const history = this.getVersionHistory(canonical.id);
      if (history.length > 0) {
        assetVersionHistory[canonical.id] = history;
      }
      const pointer = this.getActivePointer(canonical.id);
      if (pointer) {
        activePointers[canonical.id] = pointer;
      }
      const activeManifest = this.getActiveManifest(canonical.id);
      if (activeManifest) {
        existingManifests[canonical.id] = activeManifest;
      }
    }

    return { existingManifests, activePointers, assetVersionHistory };
  }

  /**
   * Public read-only broadcast asset feed for live booth commentators ONLY
   * (`vance`, `mara`, `brix`). Contains zero fal credentials or Character Lab routes.
   */
  public getPublicBroadcastCommentatorAssets(
    liveImportedCommentatorsEnabled: boolean,
  ): PublicBroadcastCommentatorAssetsResponse {
    const commentators: PublicBroadcastCommentatorAssetsResponse['commentators'] =
      {};

    if (liveImportedCommentatorsEnabled) {
      for (const id of LIVE_BOOTH_COMMENTATOR_IDS) {
        const pointer = this.getActivePointer(id);
        if (!pointer) continue;
        const manifest = this.readVersionManifest(id, pointer.activeVersion);
        if (!manifest) continue;
        const glbPath = path.join(
          this.getVersionDir(id, pointer.activeVersion),
          'model.glb',
        );
        if (!fs.existsSync(glbPath)) continue;
        commentators[id as CommentatorId] = { pointer, manifest };
      }
    }

    return {
      liveImportedCommentatorsEnabled,
      commentators,
    };
  }

  private getNextVersionNumber(commentatorId: BroadcastSpeakerId): number {
    const history = this.getVersionHistory(commentatorId);
    const maxVersion = history.reduce(
      (max, m) => Math.max(max, m.assetVersion),
      0,
    );
    return maxVersion + 1;
  }

  /**
   * Approves a validated candidate GLB from a completed Rodin or Meshy job into a NEW
   * immutable versioned directory `versions/v<N>/model.glb` + `manifest.json`.
   * Prior approved versions are NEVER overwritten or mutated.
   * Optionally activates the new version atomically via `active.json`.
   */
  public async approveJobArtifactAsImmutableVersion(params: {
    job: CharacterLabJobRecord;
    artifactKind?: LocalCachedArtifact['kind'];
    approvedBy: string;
    activateImmediately?: boolean;
  }): Promise<{
    manifest: CommentatorAssetManifest;
    pointer: ActiveCommentatorPointer | null;
    inspection: GlbInspectionReport;
  }> {
    const { job, approvedBy } = params;
    const commentator = getCanonicalCommentator(job.commentatorId);
    if (!commentator) {
      throw new Error(`Unknown canonical commentator "${job.commentatorId}".`);
    }

    // Determine which GLB artifact to approve
    const preferredOrder: LocalCachedArtifact['kind'][] = params.artifactKind
      ? [params.artifactKind]
      : job.endpoint === MESHY_RIGGING_ENDPOINT
        ? ['animation_glb', 'rigged_glb', 'walking_glb', 'running_glb']
        : ['model_glb'];

    let glbBuffer: Buffer | null = null;
    let chosenKind: LocalCachedArtifact['kind'] | null = null;

    // 1. Prefer durable private cache first
    for (const kind of preferredOrder) {
      const cached = job.cachedArtifacts.find((a) => a.kind === kind);
      if (cached) {
        const fromDisk = this.readPrivateCachedArtifact(job.id, cached.fileName);
        if (fromDisk) {
          glbBuffer = fromDisk.buffer;
          chosenKind = kind;
          break;
        }
      }
    }

    // 2. Fallback to validated download from fal result URL if not yet cached
    if (!glbBuffer && job.result) {
      const urlMap: Partial<Record<LocalCachedArtifact['kind'], string | undefined>> = {
        model_glb: job.result.modelMesh?.url,
        rigged_glb: job.result.riggedCharacterGlb?.url,
        animation_glb: job.result.animationGlb?.url,
        walking_glb: job.result.basicAnimations?.walking_glb?.url,
        running_glb: job.result.basicAnimations?.running_glb?.url,
      };
      for (const kind of preferredOrder) {
        const url = urlMap[kind];
        if (url) {
          const downloaded = await this.downloadValidatedArtifact(
            url,
            MAX_GLB_ARTIFACT_BYTES,
          );
          glbBuffer = downloaded.buffer;
          chosenKind = kind;
          break;
        }
      }
    }

    if (!glbBuffer || !chosenKind) {
      throw new Error(
        'No downloadable or cached GLB artifact found for this job.',
      );
    }

    const inspection = await validateGlbServer(glbBuffer, this.performanceBudget);
    if (!inspection.validGlb) {
      throw new Error(
        `GLB validation failed: ${inspection.validatorErrors.join(' | ') || 'invalid binary GLB'}.`,
      );
    }
    if (!inspection.budgetPassed) {
      throw new Error(
        `GLB exceeds runtime performance budget: ${inspection.budgetViolations.join(' | ')}.`,
      );
    }

    // Rigging jobs MUST actually produce a valid skeleton & skin weights to be approved as rigged
    if (
      job.endpoint === MESHY_RIGGING_ENDPOINT &&
      (!inspection.hasSkeleton || !inspection.hasValidSkinWeights)
    ) {
      throw new Error(
        'Rigging candidate GLB failed skeletal verification (missing skins/joints or JOINTS_0/WEIGHTS_0). Source Rodin mesh remains untouched.',
      );
    }

    const version = this.getNextVersionNumber(commentator.id);
    const versionDir = this.getVersionDir(commentator.id, version);
    if (fs.existsSync(versionDir)) {
      throw new Error(`Immutable version directory v${version} already exists.`);
    }
    fs.mkdirSync(versionDir, { recursive: true });

    const immutableModelDiskPath = path.join(versionDir, 'model.glb');
    const immutableManifestDiskPath = path.join(versionDir, 'manifest.json');

    atomicWriteFile(immutableModelDiskPath, glbBuffer);

    const sha256 = crypto.createHash('sha256').update(glbBuffer).digest('hex');
    const immutableModelPath = `/assets/characters/${commentator.id}/versions/v${version}/model.glb`;
    const immutableManifestPath = `/assets/characters/${commentator.id}/versions/v${version}/manifest.json`;

    const isRigged =
      inspection.hasSkeleton &&
      inspection.hasValidSkinWeights &&
      inspection.boneCount > 0;
    const animationStatus: CommentatorAssetManifest['animationStatus'] =
      inspection.hasSkeletalAnimation
        ? 'skeletal'
        : inspection.hasTransformAnimation
          ? 'transform'
          : 'none';

    const pipelineStage: PipelineAssetStage = params.activateImmediately
      ? 'ACTIVE_BROADCAST_ASSET'
      : 'APPROVED_ASSET';

    const meshyInput =
      job.endpoint === MESHY_RIGGING_ENDPOINT
        ? (job.input as {
            skeleton_template?: string | null;
            include_fingers?: boolean;
            enable_animation?: boolean;
            animation_action_id?: number;
          })
        : null;

    const manifest: CommentatorAssetManifest = {
      schemaVersion: '2.0',
      characterId: commentator.id,
      characterName: commentator.name,
      characterRole: commentator.role,
      modelEndpoint: job.endpoint,
      pipelineStage,
      jobId: job.id,
      requestId: job.requestId ?? 'unknown',
      parentJobId: job.parentJobId,
      sourceAssetVersion: job.sourceAssetVersion,
      sourceAssetHash: job.sourceAssetHash || sha256,
      riggingProvenance: {
        rigged: isRigged,
        endpoint:
          job.endpoint === MESHY_RIGGING_ENDPOINT
            ? MESHY_RIGGING_ENDPOINT
            : null,
        rigJobId: job.endpoint === MESHY_RIGGING_ENDPOINT ? job.id : null,
        rigRequestId:
          job.endpoint === MESHY_RIGGING_ENDPOINT ? job.requestId : null,
        rigTaskId:
          job.endpoint === MESHY_RIGGING_ENDPOINT
            ? (job.result?.rigTaskId ?? null)
            : null,
        skeletonTemplate: meshyInput?.skeleton_template ?? null,
        includeFingers: Boolean(meshyInput?.include_fingers ?? false),
        enableAnimation: Boolean(meshyInput?.enable_animation ?? false),
        animationActionId:
          typeof meshyInput?.animation_action_id === 'number'
            ? meshyInput.animation_action_id
            : null,
      },
      generationSettings: { ...(job.input as unknown as Record<string, unknown>) },
      seed: job.result?.seed ?? null,
      assetVersion: version,
      immutableModelPath,
      immutableManifestPath,
      activeModelPath: immutableModelPath,
      versionedModelPath: immutableModelPath,
      fileSizeBytes: glbBuffer.length,
      sha256,
      triangleCount: inspection.triangleCount,
      vertexCount: inspection.vertexCount,
      materialCount: inspection.materialCount,
      textureCount: inspection.textureCount,
      estimatedTextureMemoryMB: inspection.estimatedTextureMemoryMB,
      riggingStatus: isRigged ? 'rigged' : 'unrigged',
      hasValidSkinWeights: inspection.hasValidSkinWeights,
      boneCount: inspection.boneCount,
      animationStatus,
      animationClips: inspection.animationClipNames,
      hasMorphTargets: inspection.hasMorphTargets,
      boundingBox: inspection.boundingBox,
      budgetPassed: inspection.budgetPassed,
      classification: inspection.classification,
      approvalStatus: 'approved',
      approvedBy,
      approvedAt: new Date().toISOString(),
    };

    atomicWriteFile(
      immutableManifestDiskPath,
      JSON.stringify(manifest, null, 2),
    );

    let pointer: ActiveCommentatorPointer | null = this.getActivePointer(
      commentator.id,
    );
    if (params.activateImmediately) {
      pointer = this.activateVersion(commentator.id, version, approvedBy);
    }

    return { manifest, pointer, inspection };
  }

  /**
   * Atomically switches the active broadcast pointer (`active.json`) for a commentator
   * to any previously approved immutable version `v<N>`. Supports instant rollback.
   */
  public activateVersion(
    commentatorId: BroadcastSpeakerId,
    version: number,
    activatedBy: string,
  ): ActiveCommentatorPointer {
    const manifest = this.readVersionManifest(commentatorId, version);
    if (!manifest) {
      throw new Error(
        `Cannot activate version v${version} for ${commentatorId}: version manifest does not exist.`,
      );
    }
    const modelFile = path.join(
      this.getVersionDir(commentatorId, version),
      'model.glb',
    );
    if (!fs.existsSync(modelFile)) {
      throw new Error(
        `Cannot activate version v${version} for ${commentatorId}: immutable model.glb is missing.`,
      );
    }

    const previous = this.getActivePointer(commentatorId);
    const pointer: ActiveCommentatorPointer = {
      schemaVersion: '2.0',
      characterId: commentatorId,
      activeVersion: version,
      manifestPath: manifest.immutableManifestPath,
      modelPath: manifest.immutableModelPath,
      sha256: manifest.sha256,
      classification: manifest.classification,
      activatedBy,
      activatedAt: new Date().toISOString(),
      previousVersion:
        previous && previous.activeVersion !== version
          ? previous.activeVersion
          : (previous?.previousVersion ?? null),
    };

    const pointerPath = path.join(
      this.getCommentatorPublicDir(commentatorId),
      'active.json',
    );
    atomicWriteFile(pointerPath, JSON.stringify(pointer, null, 2));

    return pointer;
  }
}
