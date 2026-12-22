import * as THREE from 'three';
import type {
  CommentatorId,
  LiveMatchSnapshot,
} from '../../types/league.ts';

export const RPSN_ANIMATION_STATES = [
  'SeatedIdle',
  'SpeakingCalm',
  'SpeakingAnalysis',
  'SpeakingExcited',
  'ReactSurprise',
  'ReactLaugh',
  'ReactDisbelief',
  'Celebrate',
  'ListenLeft',
  'ListenRight',
  'NodAgreement',
  'ShakeHead',
] as const;

export type RpsnAnimationState = (typeof RPSN_ANIMATION_STATES)[number];

export interface CommentatorAnimationCapabilities {
  hasSkeleton: boolean;
  hasImportedClips: boolean;
  importedClipNames: string[];
  hasMorphTargets: boolean;
  morphTargetCount: number;
  supportsFacialLipSync: boolean; // Always honest: false unless verified mouth/viseme morph targets exist
}

export interface CommentatorDirectorContext {
  phase: 'pre_match' | 'live_match' | 'post_match';
  activeSpeaker: CommentatorId | null;
  activeLineText: string;
  activeLinePriority: number;
  overtimeActive: boolean;
  crowdHype: number;
  recentEliminationCount: number;
  hasWinner: boolean;
  voiceMuted: boolean;
  reducedMotion: boolean;
  reducedEffects: boolean;
}

const SEAT_INDEX: Record<CommentatorId, number> = {
  mara: -1, // Left booth seat (-2.15)
  vance: 0, // Center booth seat (0.00)
  brix: 1, // Right booth seat (+2.15)
};

/**
 * Pure deterministic state evaluator for RPSN booth commentators.
 * Zero randomness: driven solely by commentary speaker, line sentiment/priority,
 * match phase, eliminations, and accessibility/mute flags.
 */
export function evaluateCommentatorAnimationState(
  commentatorId: CommentatorId,
  ctx: CommentatorDirectorContext,
): RpsnAnimationState {
  const text = ctx.activeLineText.toLowerCase();
  const isSpeaking = ctx.activeSpeaker === commentatorId;

  if (ctx.phase === 'post_match' && ctx.hasWinner && ctx.crowdHype >= 70 && !isSpeaking) {
    return 'Celebrate';
  }

  if (isSpeaking) {
    if (ctx.voiceMuted) {
      // Muted voice softens overt talking intensity to calm broadcast cadence
      return 'SpeakingCalm';
    }
    if (
      ctx.activeLinePriority >= 9 ||
      ctx.overtimeActive ||
      ctx.crowdHype >= 78 ||
      /!|unbelievable|incredible|wipeout|overtime|championship|victory|clutch/.test(
        text,
      )
    ) {
      return 'SpeakingExcited';
    }
    if (
      commentatorId === 'mara' ||
      /doctrine|ratio|efficiency|shield|sandwich|bait|flank|tactical|metric|matrix|phase/.test(
        text,
      )
    ) {
      return 'SpeakingAnalysis';
    }
    return 'SpeakingCalm';
  }

  // Non-speaking commentator reactions & listening states
  if (ctx.activeSpeaker !== null) {
    if (/haha|laugh|hilarious|classic|comedy|jokes|kiss cam/.test(text)) {
      return 'ReactLaugh';
    }
    if (/shock|upset|unbelievable|no way|impossible|disbelief|betrayal/.test(text)) {
      return 'ReactDisbelief';
    }
    if (
      ctx.recentEliminationCount >= 2 ||
      /eliminat|wipeout|collapse|sudden|overtime/.test(text)
    ) {
      return 'ReactSurprise';
    }
    if (/disagree|wrong|mistake|blunder|terrible|premature/.test(text)) {
      return 'ShakeHead';
    }
    if (/exactly|agreed|spot on|brilliant|textbook|clinical/.test(text)) {
      return 'NodAgreement';
    }

    const mySeat = SEAT_INDEX[commentatorId];
    const speakerSeat = SEAT_INDEX[ctx.activeSpeaker];
    if (speakerSeat < mySeat) return 'ListenLeft';
    if (speakerSeat > mySeat) return 'ListenRight';
  }

  return 'SeatedIdle';
}

export interface BoundHumanoidBones {
  head: THREE.Bone | null;
  neck: THREE.Bone | null;
  spine: THREE.Bone | null;
  chest: THREE.Bone | null;
  leftShoulder: THREE.Bone | null;
  rightShoulder: THREE.Bone | null;
  leftArm: THREE.Bone | null;
  rightArm: THREE.Bone | null;
  jaw: THREE.Bone | null;
  restQuaternions: Map<THREE.Bone, THREE.Quaternion>;
}

export interface BoundMorphMesh {
  mesh: THREE.Mesh;
  mouthIndices: number[];
}

export function bindHumanoidRig(root: THREE.Object3D): {
  bones: BoundHumanoidBones;
  morphMeshes: BoundMorphMesh[];
  totalMorphTargets: number;
  hasMouthMorphs: boolean;
} {
  const bones: BoundHumanoidBones = {
    head: null,
    neck: null,
    spine: null,
    chest: null,
    leftShoulder: null,
    rightShoulder: null,
    leftArm: null,
    rightArm: null,
    jaw: null,
    restQuaternions: new Map(),
  };

  const morphMeshes: BoundMorphMesh[] = [];
  let totalMorphTargets = 0;
  let hasMouthMorphs = false;

  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const bone = obj as THREE.Bone;
      const n = bone.name.toLowerCase();
      bones.restQuaternions.set(bone, bone.quaternion.clone());

      if (!bones.jaw && /jaw|mouth/.test(n)) bones.jaw = bone;
      else if (!bones.head && /head/.test(n) && !/top|end/.test(n)) bones.head = bone;
      else if (!bones.neck && /neck/.test(n)) bones.neck = bone;
      else if (!bones.chest && /(spine2|spine_02|chest|upperchest)/.test(n)) bones.chest = bone;
      else if (!bones.spine && /spine/.test(n)) bones.spine = bone;
      else if (!bones.leftShoulder && /(left|l_).*(shoulder|clavicle)/.test(n)) bones.leftShoulder = bone;
      else if (!bones.rightShoulder && /(right|r_).*(shoulder|clavicle)/.test(n)) bones.rightShoulder = bone;
      else if (!bones.leftArm && /(left|l_).*(upperarm|arm)/.test(n) && !/forearm|lower/.test(n)) bones.leftArm = bone;
      else if (!bones.rightArm && /(right|r_).*(upperarm|arm)/.test(n) && !/forearm|lower/.test(n)) bones.rightArm = bone;
    }

    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      const dict = mesh.morphTargetDictionary;
      if (dict && mesh.morphTargetInfluences) {
        const entries = Object.entries(dict);
        totalMorphTargets += entries.length;
        const mouthIndices = entries
          .filter(([name]) => /jaw|mouth|viseme|open|talk|speak|aa|oh/i.test(name))
          .map(([, idx]) => idx);
        if (mouthIndices.length > 0) {
          hasMouthMorphs = true;
          morphMeshes.push({ mesh, mouthIndices });
        }
      }
    }
  });

  return {
    bones,
    morphMeshes,
    totalMorphTargets,
    hasMouthMorphs,
  };
}

const _euler = new THREE.Euler();
const _deltaQuat = new THREE.Quaternion();
const _targetQuat = new THREE.Quaternion();

/**
 * Animates a single loaded GLB character (used both in Live Broadcast Booth
 * and in Character Lab V2 Animation Preview).
 * Blends verified imported AnimationClips when available, then layers deterministic
 * procedural humanoid bone gestures for all 12 RPSN states.
 */
export class CharacterAnimationController {
  public readonly capabilities: CommentatorAnimationCapabilities;
  private readonly root: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer | null;
  private readonly clips: THREE.AnimationClip[];
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private readonly bones: BoundHumanoidBones;
  private readonly morphMeshes: BoundMorphMesh[];
  private activeAction: THREE.AnimationAction | null = null;
  private currentState: RpsnAnimationState = 'SeatedIdle';
  private elapsed = 0;

  constructor(root: THREE.Object3D, clips: THREE.AnimationClip[] = []) {
    this.root = root;
    this.clips = clips;

    const bound = bindHumanoidRig(root);
    this.bones = bound.bones;
    this.morphMeshes = bound.morphMeshes;

    if (clips.length > 0) {
      this.mixer = new THREE.AnimationMixer(root);
      for (const clip of clips) {
        const action = this.mixer.clipAction(clip);
        this.actions.set(clip.name, action);
      }
      // Prefer idle clip as base layer if present, else first available clip
      const baseClip =
        clips.find((c) => /idle|sit|breath|stand/i.test(c.name)) ?? clips[0];
      if (baseClip) {
        const act = this.actions.get(baseClip.name) ?? null;
        if (act) {
          act.reset().play();
          this.activeAction = act;
        }
      }
    } else {
      this.mixer = null;
    }

    this.capabilities = {
      hasSkeleton: bound.bones.restQuaternions.size > 0,
      hasImportedClips: clips.length > 0,
      importedClipNames: clips.map((c) => c.name || 'Unnamed Clip'),
      hasMorphTargets: bound.totalMorphTargets > 0,
      morphTargetCount: bound.totalMorphTargets,
      supportsFacialLipSync: bound.hasMouthMorphs,
    };
  }

  public getCurrentState(): RpsnAnimationState {
    return this.currentState;
  }

  public playClipByName(clipName: string, fadeSec = 0.25): boolean {
    const next = this.actions.get(clipName);
    if (!next) return false;
    if (this.activeAction === next) return true;
    next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    if (this.activeAction) {
      this.activeAction.crossFadeTo(next, fadeSec, true);
    }
    this.activeAction = next;
    return true;
  }

  public setState(state: RpsnAnimationState): void {
    if (this.currentState === state) return;
    this.currentState = state;

    // Crossfade to matching imported clip if one exists
    if (this.clips.length > 1) {
      const pattern =
        state === 'Celebrate'
          ? /celebrat|cheer|victory|happy/i
          : state.startsWith('Speaking')
            ? /talk|speak|gesture|idle/i
            : /idle|sit|breath/i;
      const matched = this.clips.find((c) => pattern.test(c.name));
      if (matched) {
        this.playClipByName(matched.name, 0.3);
      }
    }
  }

  public update(
    dt: number,
    options: {
      reducedMotion?: boolean;
      reducedEffects?: boolean;
      voiceMuted?: boolean;
      phaseOffset?: number;
    } = {},
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const motionScale = options.reducedMotion
      ? 0.2
      : options.reducedEffects
        ? 0.65
        : 1.0;

    this.elapsed += safeDt;
    const t = this.elapsed + (options.phaseOffset ?? 0);

    if (this.mixer) {
      this.mixer.update(safeDt * (options.reducedMotion ? 0.35 : 1.0));
    }

    // Layered procedural humanoid animation (works with or without imported clips)
    let headPitch = Math.sin(t * 1.4) * 0.03;
    let headYaw = Math.sin(t * 0.7) * 0.04;
    let headRoll = 0;
    let spinePitch = 0.02 + Math.sin(t * 1.1) * 0.015;
    let spineYaw = 0;
    let leftArmLift = 0;
    let rightArmLift = 0;
    let mouthAmount = 0;

    switch (this.currentState) {
      case 'SeatedIdle':
        break;
      case 'SpeakingCalm':
        spinePitch = 0.07 + Math.sin(t * 2.4) * 0.025;
        headPitch = Math.sin(t * 4.5) * 0.06;
        headYaw = Math.sin(t * 1.9) * 0.12;
        leftArmLift = 0.12 + Math.sin(t * 3.1) * 0.08;
        rightArmLift = 0.12 + Math.cos(t * 2.8) * 0.08;
        mouthAmount = options.voiceMuted ? 0 : 0.35 + Math.abs(Math.sin(t * 9.5)) * 0.35;
        break;
      case 'SpeakingAnalysis':
        spinePitch = 0.11 + Math.sin(t * 2.8) * 0.02;
        headPitch = -0.02 + Math.sin(t * 3.6) * 0.05;
        headYaw = Math.sin(t * 1.5) * 0.16;
        leftArmLift = 0.22 + Math.sin(t * 3.8) * 0.12;
        rightArmLift = 0.18 + Math.sin(t * 2.5) * 0.1;
        mouthAmount = options.voiceMuted ? 0 : 0.3 + Math.abs(Math.sin(t * 8.5)) * 0.35;
        break;
      case 'SpeakingExcited':
        spinePitch = 0.15 + Math.sin(t * 4.6) * 0.045;
        headPitch = Math.sin(t * 6.8) * 0.09;
        headYaw = Math.sin(t * 3.2) * 0.22;
        leftArmLift = 0.34 + Math.sin(t * 5.8) * 0.2;
        rightArmLift = 0.34 + Math.cos(t * 5.4) * 0.2;
        mouthAmount = options.voiceMuted ? 0 : 0.45 + Math.abs(Math.sin(t * 12.0)) * 0.45;
        break;
      case 'ReactSurprise':
        spinePitch = -0.08;
        headPitch = -0.1 + Math.sin(t * 4.0) * 0.03;
        leftArmLift = 0.25;
        rightArmLift = 0.25;
        mouthAmount = 0.3;
        break;
      case 'ReactLaugh':
        spinePitch = -0.04 + Math.sin(t * 9.0) * 0.04;
        headPitch = -0.06 + Math.sin(t * 9.0) * 0.08;
        headRoll = Math.sin(t * 4.5) * 0.06;
        mouthAmount = 0.5;
        break;
      case 'ReactDisbelief':
        spinePitch = -0.05;
        headYaw = Math.sin(t * 3.5) * 0.24;
        headRoll = 0.09;
        break;
      case 'Celebrate':
        spinePitch = -0.03 + Math.sin(t * 5.0) * 0.05;
        headPitch = -0.08 + Math.sin(t * 5.0) * 0.05;
        leftArmLift = 0.55 + Math.sin(t * 6.0) * 0.18;
        rightArmLift = 0.55 + Math.cos(t * 6.0) * 0.18;
        break;
      case 'ListenLeft':
        headYaw = -0.28 + Math.sin(t * 1.4) * 0.04;
        spineYaw = -0.08;
        break;
      case 'ListenRight':
        headYaw = 0.28 + Math.sin(t * 1.4) * 0.04;
        spineYaw = 0.08;
        break;
      case 'NodAgreement':
        headPitch = 0.05 + Math.sin(t * 5.2) * 0.14;
        spinePitch = 0.05;
        break;
      case 'ShakeHead':
        headYaw = Math.sin(t * 6.2) * 0.25;
        break;
    }

    const applyBoneOffset = (
      bone: THREE.Bone | null,
      rx: number,
      ry: number,
      rz: number,
    ) => {
      if (!bone) return;
      const rest = this.bones.restQuaternions.get(bone);
      if (!rest) return;
      _euler.set(rx * motionScale, ry * motionScale, rz * motionScale, 'YXZ');
      _deltaQuat.setFromEuler(_euler);
      if (this.mixer) {
        // Additive blend over imported clip pose
        bone.quaternion.multiply(_deltaQuat);
      } else {
        _targetQuat.copy(rest).multiply(_deltaQuat);
        bone.quaternion.slerp(_targetQuat, Math.min(1, safeDt * 9));
      }
    };

    if (this.bones.restQuaternions.size > 0) {
      applyBoneOffset(this.bones.spine, spinePitch * 0.5, spineYaw * 0.5, 0);
      applyBoneOffset(this.bones.chest, spinePitch * 0.5, spineYaw * 0.5, 0);
      applyBoneOffset(this.bones.neck, headPitch * 0.35, headYaw * 0.35, headRoll * 0.35);
      applyBoneOffset(this.bones.head, headPitch * 0.65, headYaw * 0.65, headRoll * 0.65);
      applyBoneOffset(this.bones.leftArm, -leftArmLift, 0, -leftArmLift * 0.25);
      applyBoneOffset(this.bones.rightArm, -rightArmLift, 0, rightArmLift * 0.25);
      if (this.bones.jaw && !options.voiceMuted) {
        applyBoneOffset(this.bones.jaw, mouthAmount * 0.18, 0, 0);
      }
    } else {
      // Static unrigged mesh fallback: gentle whole-body broadcast lean/nod without claiming skeletal rig
      this.root.rotation.x = THREE.MathUtils.damp(
        this.root.rotation.x,
        spinePitch * 0.45 * motionScale,
        6,
        safeDt,
      );
      this.root.rotation.y = THREE.MathUtils.damp(
        this.root.rotation.y,
        headYaw * 0.35 * motionScale,
        6,
        safeDt,
      );
    }

    // Apply morph targets ONLY when the model genuinely exposes verified mouth morph targets
    if (this.morphMeshes.length > 0) {
      const val = Math.min(1, Math.max(0, mouthAmount * motionScale));
      for (const entry of this.morphMeshes) {
        const influences = entry.mesh.morphTargetInfluences;
        if (!influences) continue;
        for (const idx of entry.mouthIndices) {
          if (idx >= 0 && idx < influences.length) {
            influences[idx] = val;
          }
        }
      }
    }
  }

  public dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.root);
    }
    this.actions.clear();
  }
}

/**
 * Coordinates deterministic 12-state broadcast animations across all 3 live
 * commentators (`vance`, `mara`, `brix`).
 */
export class RpsnCharacterAnimationDirector {
  private readonly controllers = new Map<CommentatorId, CharacterAnimationController>();
  private readonly states: Record<CommentatorId, RpsnAnimationState> = {
    vance: 'SeatedIdle',
    mara: 'SeatedIdle',
    brix: 'SeatedIdle',
  };

  public registerController(
    id: CommentatorId,
    controller: CharacterAnimationController,
  ): void {
    const prev = this.controllers.get(id);
    if (prev) prev.dispose();
    this.controllers.set(id, controller);
  }

  public unregisterController(id: CommentatorId): void {
    const prev = this.controllers.get(id);
    if (prev) {
      prev.dispose();
      this.controllers.delete(id);
    }
  }

  public getState(id: CommentatorId): RpsnAnimationState {
    return this.states[id];
  }

  public updateFromSnapshot(
    dt: number,
    snap: LiveMatchSnapshot | null,
    options: {
      voiceMuted: boolean;
      reducedMotion: boolean;
      reducedEffects: boolean;
    },
  ): void {
    const rawPriority = snap?.activeLine?.priority as
      | number
      | string
      | undefined;
    const numericPriority =
      typeof rawPriority === 'number'
        ? rawPriority
        : rawPriority === 'urgent' || rawPriority === 'critical'
          ? 10
          : rawPriority === 'high'
            ? 8
            : rawPriority === 'medium'
              ? 5
              : 2;

    const ctx: CommentatorDirectorContext = {
      phase: snap?.phase ?? 'pre_match',
      activeSpeaker: snap?.activeSpeaker ?? null,
      activeLineText: snap?.activeLine?.text ?? '',
      activeLinePriority: numericPriority,
      overtimeActive: Boolean(snap?.overtimeActive),
      crowdHype: snap?.crowdHype ?? 30,
      recentEliminationCount: snap?.recentEliminations?.length ?? 0,
      hasWinner: Boolean(snap?.lastWinner),
      voiceMuted: options.voiceMuted,
      reducedMotion: options.reducedMotion,
      reducedEffects: options.reducedEffects,
    };

    const ids: CommentatorId[] = ['vance', 'mara', 'brix'];
    for (const id of ids) {
      const nextState = evaluateCommentatorAnimationState(id, ctx);
      this.states[id] = nextState;
      const ctrl = this.controllers.get(id);
      if (ctrl) {
        ctrl.setState(nextState);
        ctrl.update(dt, {
          reducedMotion: options.reducedMotion,
          reducedEffects: options.reducedEffects,
          voiceMuted: options.voiceMuted,
          phaseOffset: SEAT_INDEX[id] * 1.1,
        });
      }
    }
  }

  public dispose(): void {
    for (const ctrl of this.controllers.values()) {
      ctrl.dispose();
    }
    this.controllers.clear();
  }
}
