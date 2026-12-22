import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  DEFAULT_RUNTIME_GLB_BUDGET,
  LIVE_BOOTH_COMMENTATOR_IDS,
  type PublicBroadcastCommentatorAssetsResponse,
} from '../../shared/characterLabTypes.ts';
import { inspectGlbBinary } from '../../shared/glbInspector.ts';
import type { BroadcastPhase, CommentatorId } from '../../types/league.ts';
import {
  CharacterAnimationController,
  type RpsnCharacterAnimationDirector,
} from './characterAnimationDirector.ts';
import type { CommentatorRig } from './stadiumBuilder.ts';

interface StagedCommentatorModel {
  commentatorId: CommentatorId;
  version: number;
  sha256: string;
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export interface CommentatorRegistrySlotStatus {
  commentatorId: CommentatorId;
  mode: 'procedural_fallback' | 'imported_active';
  activeVersion: number | null;
  stagedVersion: number | null;
  lastError: string | null;
}

function disposeObject3DResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        std.map?.dispose();
        std.normalMap?.dispose();
        std.roughnessMap?.dispose();
        std.metalnessMap?.dispose();
        std.aoMap?.dispose();
        std.emissiveMap?.dispose();
        m.dispose();
      }
    }
  });
}

/**
 * Normalizes an imported GLB commentator model to seated broadcast booth proportions:
 * - Uniformly scales target height to ~1.72m seated/upper-body studio framing
 * - Centers X/Z footprint and grounds feet/base cleanly inside `rig.importedSlot`
 * - Ensures shadows & finite bounding box
 */
function normalizeImportedBoothModel(model: THREE.Object3D): boolean {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) return false;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  if (
    !Number.isFinite(size.x) ||
    !Number.isFinite(size.y) ||
    !Number.isFinite(size.z) ||
    size.y < 0.01
  ) {
    return false;
  }

  // Target booth seated figure scale (~1.72m full humanoid height positioned so torso/head sit cleanly above desk)
  const targetHeight = 1.72;
  const scaleFactor = THREE.MathUtils.clamp(targetHeight / size.y, 0.05, 25);
  model.scale.setScalar(scaleFactor);
  model.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(model);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);

  // Align horizontal center to booth seat (0, 0) and seat hips/torso cleanly behind desk (y=0.35 base)
  model.position.x -= scaledCenter.x;
  model.position.z -= scaledCenter.z;
  model.position.y -= scaledBox.min.y - 0.32;

  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  });

  return true;
}

/**
 * Runtime loader & swap coordinator for approved live broadcast commentator GLBs.
 * Guarantees:
 * - Disabled by default (`liveImportedCommentatorsEnabled === false`).
 * - Public read-only fetch to `/api/broadcast/commentator-assets` ONLY (zero fal/Character Lab calls).
 * - Procedural rigs remain visible until replacement loads AND passes runtime GLB validation.
 * - Independent fallback per commentator (`vance`, `mara`, `brix`).
 * - Swaps activate ONLY at safe phase boundaries (`pre_match` or `post_match`, never `live_match`).
 * - Full GPU geometry/material/texture/mixer disposal on swap or engine shutdown.
 */
export class CharacterAssetRegistry {
  private readonly commentators: Record<CommentatorId, CommentatorRig>;
  private readonly director: RpsnCharacterAnimationDirector;
  private readonly loader = new GLTFLoader();
  private readonly activeModels = new Map<CommentatorId, THREE.Object3D>();
  private readonly activeVersions = new Map<CommentatorId, number>();
  private readonly stagedModels = new Map<CommentatorId, StagedCommentatorModel>();
  private readonly errors = new Map<CommentatorId, string | null>();
  private featureEnabled = false;
  private disposed = false;
  private fetching = false;

  constructor(
    commentators: Record<CommentatorId, CommentatorRig>,
    director: RpsnCharacterAnimationDirector,
  ) {
    this.commentators = commentators;
    this.director = director;
    for (const id of LIVE_BOOTH_COMMENTATOR_IDS) {
      this.errors.set(id, null);
    }
  }

  public isImportedActive(id: CommentatorId): boolean {
    return this.activeModels.has(id);
  }

  public getStatusSnapshot(): Record<CommentatorId, CommentatorRegistrySlotStatus> {
    return {
      vance: this.getSlotStatus('vance'),
      mara: this.getSlotStatus('mara'),
      brix: this.getSlotStatus('brix'),
    };
  }

  private getSlotStatus(id: CommentatorId): CommentatorRegistrySlotStatus {
    return {
      commentatorId: id,
      mode: this.activeModels.has(id) ? 'imported_active' : 'procedural_fallback',
      activeVersion: this.activeVersions.get(id) ?? null,
      stagedVersion: this.stagedModels.get(id)?.version ?? null,
      lastError: this.errors.get(id) ?? null,
    };
  }

  /**
   * Queries the public read-only approved commentator manifest feed.
   * If the feature flag is off on the server, ensures procedural fallbacks remain active.
   */
  public async refreshFromPublicManifest(): Promise<void> {
    if (this.disposed || this.fetching) return;
    this.fetching = true;

    try {
      const res = await fetch('/api/broadcast/commentator-assets', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return;

      const data = (await res.json()) as PublicBroadcastCommentatorAssetsResponse;
      this.featureEnabled = Boolean(data.liveImportedCommentatorsEnabled);

      if (!this.featureEnabled) {
        // Revert any active imported models to procedural fallback cleanly
        for (const id of LIVE_BOOTH_COMMENTATOR_IDS) {
          this.revertToProcedural(id);
        }
        return;
      }

      for (const id of LIVE_BOOTH_COMMENTATOR_IDS) {
        const entry = data.commentators?.[id];
        if (!entry) {
          this.revertToProcedural(id);
          continue;
        }
        const activeVer = this.activeVersions.get(id);
        const stagedVer = this.stagedModels.get(id)?.version;
        if (activeVer === entry.pointer.activeVersion || stagedVer === entry.pointer.activeVersion) {
          continue;
        }
        await this.loadAndStageCommentator(
          id,
          entry.pointer.modelPath,
          entry.pointer.activeVersion,
          entry.pointer.sha256,
        );
      }
    } catch {
      // Silent graceful fallback: procedural rigs stay visible, zero disruption to broadcast
    } finally {
      this.fetching = false;
    }
  }

  private async loadAndStageCommentator(
    id: CommentatorId,
    modelPath: string,
    version: number,
    sha256: string,
  ): Promise<void> {
    try {
      const res = await fetch(modelPath, { method: 'GET' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${modelPath}`);
      }
      const arrayBuf = await res.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);

      // Runtime GLB inspection & budget validation before GPU upload
      const report = inspectGlbBinary(bytes, DEFAULT_RUNTIME_GLB_BUDGET);
      if (!report.validGlb || !report.budgetPassed) {
        throw new Error(
          `Runtime GLB validation failed: ${[...report.validatorErrors, ...report.budgetViolations].join('; ')}`,
        );
      }

      const gltf = await new Promise<{
        scene: THREE.Group;
        animations: THREE.AnimationClip[];
      }>((resolve, reject) => {
        this.loader.parse(arrayBuf, '', resolve, reject);
      });

      if (this.disposed) {
        disposeObject3DResources(gltf.scene);
        return;
      }

      const cloned = SkeletonUtils.clone(gltf.scene);
      disposeObject3DResources(gltf.scene);

      if (!normalizeImportedBoothModel(cloned)) {
        disposeObject3DResources(cloned);
        throw new Error('Imported GLB has empty or non-finite bounding box.');
      }

      const prevStaged = this.stagedModels.get(id);
      if (prevStaged) {
        disposeObject3DResources(prevStaged.scene);
      }

      this.stagedModels.set(id, {
        commentatorId: id,
        version,
        sha256,
        scene: cloned,
        clips: gltf.animations ?? [],
      });
      this.errors.set(id, null);
    } catch (err) {
      this.errors.set(
        id,
        err instanceof Error ? err.message : 'Failed to load commentator GLB',
      );
      // Independent fallback: keep procedural rig visible without disturbing other commentators
    }
  }

  /**
   * Activates any staged commentator models ONLY at safe phase boundaries
   * (`pre_match` or `post_match`, NEVER during `live_match`).
   */
  public applySafePhaseBoundarySwaps(phase: BroadcastPhase): void {
    if (this.disposed || !this.featureEnabled) return;
    if (phase === 'live_match') return; // Never swap models during live competitive play

    for (const [id, staged] of this.stagedModels.entries()) {
      const rig = this.commentators[id];
      if (!rig) continue;

      // Remove & dispose previous imported model if present
      const prev = this.activeModels.get(id);
      if (prev) {
        rig.importedSlot.remove(prev);
        disposeObject3DResources(prev);
        this.director.unregisterController(id);
      }

      rig.importedSlot.add(staged.scene);
      rig.importedSlot.visible = true;
      rig.upperBody.visible = false; // Procedural rig hidden only after validated swap

      const controller = new CharacterAnimationController(
        staged.scene,
        staged.clips,
      );
      this.director.registerController(id, controller);

      this.activeModels.set(id, staged.scene);
      this.activeVersions.set(id, staged.version);
      this.stagedModels.delete(id);
    }
  }

  public revertToProcedural(id: CommentatorId): void {
    const rig = this.commentators[id];
    const active = this.activeModels.get(id);
    if (active && rig) {
      rig.importedSlot.remove(active);
      disposeObject3DResources(active);
    }
    this.activeModels.delete(id);
    this.activeVersions.delete(id);
    this.director.unregisterController(id);

    const staged = this.stagedModels.get(id);
    if (staged) {
      disposeObject3DResources(staged.scene);
      this.stagedModels.delete(id);
    }

    if (rig) {
      rig.importedSlot.visible = false;
      rig.upperBody.visible = true;
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const id of LIVE_BOOTH_COMMENTATOR_IDS) {
      this.revertToProcedural(id);
    }
  }
}
