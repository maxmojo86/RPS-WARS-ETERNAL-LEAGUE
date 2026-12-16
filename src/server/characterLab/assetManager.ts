import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CANONICAL_COMMENTATOR_IDS,
  getCanonicalCommentator,
  RODIN_V25_ENDPOINT,
  type CharacterLabJobRecord,
  type CommentatorAssetManifest,
  type GlbInspectionReport,
} from '../../shared/characterLabTypes.ts';
import { inspectGlbBinary } from '../../shared/glbInspector.ts';
import type { BroadcastSpeakerId } from '../../types/league.ts';
import { assertSafeFalArtifactUrl, redactSecrets } from './security.ts';

export const MAX_GLB_DOWNLOAD_BYTES = 120 * 1024 * 1024; // 120 MB cap

export interface AssetFetcher {
  fetchBytes: (url: string) => Promise<{
    status: number;
    contentType: string;
    buffer: Buffer;
  }>;
}

export function createDefaultAssetFetcher(
  timeoutMs = 45_000,
): AssetFetcher {
  return {
    fetchBytes: async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
        });
        const contentLength = Number(res.headers.get('content-length') ?? 0);
        if (contentLength > MAX_GLB_DOWNLOAD_BYTES) {
          throw new Error(
            `Artifact size (${contentLength} bytes) exceeds maximum allowed limit.`,
          );
        }
        const ab = await res.arrayBuffer();
        if (ab.byteLength > MAX_GLB_DOWNLOAD_BYTES) {
          throw new Error(
            `Artifact payload (${ab.byteLength} bytes) exceeds maximum allowed limit.`,
          );
        }
        return {
          status: res.status,
          contentType: res.headers.get('content-type') ?? 'application/octet-stream',
          buffer: Buffer.from(ab),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export class CommentatorAssetManager {
  private readonly baseDir: string;
  private readonly fetcher: AssetFetcher;
  private readonly extraAllowedHosts: string[];

  constructor(options: {
    publicDir: string;
    fetcher?: AssetFetcher;
    extraAllowedHosts?: string[];
  }) {
    this.baseDir = path.resolve(
      options.publicDir,
      'assets',
      'characters',
      'commentators',
    );
    this.fetcher = options.fetcher ?? createDefaultAssetFetcher();
    this.extraAllowedHosts = options.extraAllowedHosts ?? [];
  }

  private resolveSafeCommentatorDir(commentatorId: string): {
    canonicalId: BroadcastSpeakerId;
    dirPath: string;
  } {
    if (!CANONICAL_COMMENTATOR_IDS.has(commentatorId)) {
      throw Object.assign(
        new Error(`Invalid commentator ID "${commentatorId}".`),
        { status: 400, code: 'INVALID_COMMENTATOR_ID' },
      );
    }
    const resolved = path.resolve(this.baseDir, commentatorId);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw Object.assign(
        new Error('Path traversal outside commentators asset directory is forbidden.'),
        { status: 400, code: 'INVALID_COMMENTATOR_ID' },
      );
    }
    return {
      canonicalId: commentatorId as BroadcastSpeakerId,
      dirPath: resolved,
    };
  }

  public readExistingManifests(): Partial<
    Record<BroadcastSpeakerId, CommentatorAssetManifest>
  > {
    const out: Partial<Record<BroadcastSpeakerId, CommentatorAssetManifest>> = {};
    if (!fs.existsSync(this.baseDir)) return out;

    for (const id of CANONICAL_COMMENTATOR_IDS) {
      const { canonicalId, dirPath } = this.resolveSafeCommentatorDir(id);
      const manifestPath = path.join(dirPath, 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const parsed = JSON.parse(
            fs.readFileSync(manifestPath, 'utf8'),
          ) as CommentatorAssetManifest;
          out[canonicalId] = parsed;
        } catch {
          // Ignore malformed manual manifest edits without crashing config endpoint
        }
      }
    }
    return out;
  }

  public async downloadAndValidateArtifact(params: {
    url: string;
    expectGlb: boolean;
  }): Promise<{
    buffer: Buffer;
    contentType: string;
    inspection?: GlbInspectionReport;
  }> {
    const safeUrl = assertSafeFalArtifactUrl(
      params.url,
      this.extraAllowedHosts,
    ).toString();

    let fetched: { status: number; contentType: string; buffer: Buffer };
    try {
      fetched = await this.fetcher.fetchBytes(safeUrl);
    } catch (err) {
      throw Object.assign(
        new Error(
          redactSecrets(
            `Failed to download artifact from fal CDN: ${err instanceof Error ? err.message : String(err)}`,
          ),
        ),
        { status: 502, code: 'EXPIRED_RESULT_URL' },
      );
    }

    if (fetched.status === 403 || fetched.status === 404 || fetched.status === 410) {
      throw Object.assign(
        new Error(
          `Temporary fal result URL has expired or is no longer accessible (HTTP ${fetched.status}).`,
        ),
        { status: 410, code: 'EXPIRED_RESULT_URL' },
      );
    }

    if (fetched.status < 200 || fetched.status >= 300) {
      throw Object.assign(
        new Error(`Upstream fal CDN returned HTTP ${fetched.status}.`),
        { status: 502, code: 'EXPIRED_RESULT_URL' },
      );
    }

    if (params.expectGlb) {
      let inspection: GlbInspectionReport;
      try {
        inspection = inspectGlbBinary(fetched.buffer);
      } catch (err) {
        throw Object.assign(
          new Error(
            err instanceof Error ? err.message : 'Downloaded file is not a valid GLB 2.0 model.',
          ),
          { status: 422, code: 'INVALID_GLB_FILE' },
        );
      }
      return {
        buffer: fetched.buffer,
        contentType: 'model/gltf-binary',
        inspection,
      };
    }

    return {
      buffer: fetched.buffer,
      contentType: fetched.contentType,
    };
  }

  /**
   * Explicitly saves an operator-approved model.glb and versioned manifest.json
   * under public/assets/characters/commentators/<commentatorId>/.
   */
  public async approveAndSaveCommentatorAsset(params: {
    job: CharacterLabJobRecord;
    approvedBy: string;
  }): Promise<{
    manifest: CommentatorAssetManifest;
    inspection: GlbInspectionReport;
  }> {
    const { job, approvedBy } = params;
    if (job.state !== 'COMPLETED' || !job.result?.modelMesh?.url || !job.requestId) {
      throw Object.assign(
        new Error('Only completed jobs with a valid model_mesh URL can be approved.'),
        { status: 400, code: 'ASSET_SAVE_FAILED' },
      );
    }

    const commentator = getCanonicalCommentator(job.commentatorId);
    if (!commentator) {
      throw Object.assign(
        new Error(`Unknown canonical commentator ID "${job.commentatorId}".`),
        { status: 400, code: 'INVALID_COMMENTATOR_ID' },
      );
    }

    const { canonicalId, dirPath } = this.resolveSafeCommentatorDir(
      job.commentatorId,
    );

    const { buffer, inspection } = await this.downloadAndValidateArtifact({
      url: job.result.modelMesh.url,
      expectGlb: true,
    });
    if (!inspection) {
      throw Object.assign(new Error('GLB inspection failed during approval.'), {
        status: 422,
        code: 'INVALID_GLB_FILE',
      });
    }

    fs.mkdirSync(dirPath, { recursive: true });

    // Determine next version number without clobbering prior versioned backups
    const activeManifestPath = path.join(dirPath, 'manifest.json');
    let nextVersion = 1;
    if (fs.existsSync(activeManifestPath)) {
      try {
        const prev = JSON.parse(
          fs.readFileSync(activeManifestPath, 'utf8'),
        ) as Partial<CommentatorAssetManifest>;
        if (typeof prev.assetVersion === 'number' && prev.assetVersion >= 1) {
          nextVersion = prev.assetVersion + 1;
        }
      } catch {
        nextVersion = 1;
      }
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const versionTag = `v${nextVersion}`;
    const versionedGlbName = `model.${versionTag}.glb`;
    const versionedManifestName = `manifest.${versionTag}.json`;

    const activeRelModelPath = `/assets/characters/commentators/${canonicalId}/model.glb`;
    const versionedRelModelPath = `/assets/characters/commentators/${canonicalId}/${versionedGlbName}`;

    const { image_urls, ...restInput } = job.input;
    const totalTextureCount = Math.max(
      inspection.textureCount,
      job.result.textures.length,
    );

    const manifest: CommentatorAssetManifest = {
      schemaVersion: '1.0',
      characterId: canonicalId,
      characterName: commentator.name,
      characterRole: commentator.role,
      modelEndpoint: RODIN_V25_ENDPOINT,
      jobId: job.id,
      requestId: job.requestId,
      generationSettings: {
        ...restInput,
        referenceImageCount: image_urls.length,
      },
      seed: job.result.seed,
      assetVersion: nextVersion,
      activeModelPath: activeRelModelPath,
      versionedModelPath: versionedRelModelPath,
      fileSizeBytes: buffer.length,
      sha256,
      triangleCount: inspection.triangleCount,
      materialCount: inspection.materialCount,
      textureCount: totalTextureCount,
      riggingStatus: inspection.hasSkeleton ? 'rigged' : 'unrigged',
      boneCount: inspection.boneCount,
      animationStatus: inspection.animationClipCount > 0 ? 'animated' : 'none',
      animationClips: inspection.animationClipNames,
      hasMorphTargets: inspection.hasMorphTargets,
      classification: inspection.classification,
      approvalStatus: 'approved',
      approvedBy,
      approvedAt: new Date().toISOString(),
    };

    // Write versioned archive first, then atomically promote active model.glb + manifest.json
    fs.writeFileSync(path.join(dirPath, versionedGlbName), buffer);
    fs.writeFileSync(
      path.join(dirPath, versionedManifestName),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );

    const tmpGlb = path.join(dirPath, 'model.glb.tmp');
    fs.writeFileSync(tmpGlb, buffer);
    fs.renameSync(tmpGlb, path.join(dirPath, 'model.glb'));

    const tmpManifest = path.join(dirPath, 'manifest.json.tmp');
    fs.writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2), 'utf8');
    fs.renameSync(tmpManifest, activeManifestPath);

    return { manifest, inspection };
  }
}
