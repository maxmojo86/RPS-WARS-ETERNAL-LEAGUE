import * as THREE from 'three';
import { RefereeDisplayState, RefereeSignalType } from '../../types/league';

interface FingerRig {
  base: THREE.Group;
  tip: THREE.Group;
  baseRestX: number;
  baseRestZ: number;
  tipRestX: number;
}

function createRefereeCuffTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Classic vertical black-and-white referee stripes with gold trim collar
    const stripeCount = 12;
    const stripeW = canvas.width / stripeCount;
    for (let i = 0; i < stripeCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#f8fafc' : '#0f172a';
      ctx.fillRect(i * stripeW, 0, stripeW + 0.5, canvas.height);
    }
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, canvas.width, 14);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 14, canvas.width, 4);
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, canvas.height - 16, canvas.width, 16);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(0, canvas.height - 20, canvas.width, 4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createGloveBackTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 256);

    // Subtle fabric weave
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (let y = 0; y < 256; y += 8) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }

    // Classic three black dress-glove backstitch ribs
    ctx.strokeStyle = '#1e293b';
    ctx.lineCap = 'round';
    ctx.lineWidth = 7;
    const ribs = [
      [82, 200, 68, 62],
      [128, 204, 128, 52],
      [174, 200, 188, 62],
    ];
    for (const [x1, y1, x2, y2] of ribs) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * "The Hand" — Neutral anthropomorphic white-gloved 3D referee officiating
 * RPS WARS: THE ETERNAL LEAGUE. Composite multi-part articulated rig with
 * smooth procedural animations for all 7 officiating signals.
 * Strictly presentation & observation-only (never alters match physics).
 */
export class TheHandReferee {
  public readonly root = new THREE.Group();
  private readonly bodyPivot = new THREE.Group();
  private readonly wristPivot = new THREE.Group();
  private readonly thumbRig: FingerRig;
  private readonly indexRig: FingerRig;
  private readonly middleRig: FingerRig;
  private readonly ringRig: FingerRig;
  private readonly pinkyRig: FingerRig;
  private readonly whistleGroup = new THREE.Group();
  private readonly varFrameGroup = new THREE.Group();
  private readonly signalRingMat: THREE.MeshBasicMaterial;
  private readonly signalRing: THREE.Mesh;
  private readonly whistlePulseMat: THREE.MeshBasicMaterial;
  private readonly whistlePulseRing: THREE.Mesh;
  private readonly shadowMesh: THREE.Mesh;
  private readonly ownedTextures: THREE.Texture[] = [];

  private currentSignal: RefereeSignalType = 'play_on';
  private signalAge = 0;
  private animTime = 0;

  // Target transforms smoothly damped each frame (zero per-frame allocations)
  private targetPos = new THREE.Vector3(0, 6.2, -16.8);
  private currentPos = new THREE.Vector3(0, 6.2, -16.8);

  constructor(maxAnisotropy = 4) {
    this.root.name = 'TheHandReferee';

    const cuffTex = createRefereeCuffTexture();
    cuffTex.anisotropy = Math.min(maxAnisotropy, 8);
    const gloveTex = createGloveBackTexture();
    gloveTex.anisotropy = Math.min(maxAnisotropy, 8);
    this.ownedTextures.push(cuffTex, gloveTex);

    const gloveMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      map: gloveTex,
      roughness: 0.42,
      metalness: 0.05,
    });
    const glovePureMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.4,
      metalness: 0.05,
    });
    const cuffMat = new THREE.MeshStandardMaterial({
      map: cuffTex,
      roughness: 0.62,
      metalness: 0.08,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.45,
      metalness: 0.25,
    });
    const whistleMetalMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.22,
      metalness: 0.88,
    });
    const lanyardMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.7,
      metalness: 0.1,
    });

    // Grounded soft shadow marker beneath The Hand
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x020617,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(new THREE.CircleGeometry(1.45, 24), shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = 0.06;
    this.root.add(this.shadowMesh);

    // Neutral status ring encircling the cuff base
    this.signalRingMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
    });
    this.signalRing = new THREE.Mesh(
      new THREE.RingGeometry(1.18, 1.38, 36),
      this.signalRingMat,
    );
    this.signalRing.rotation.x = Math.PI / 2;
    this.signalRing.position.y = -1.25;
    this.bodyPivot.add(this.signalRing);

    // Striped referee sleeve cuff
    const cuff = new THREE.Mesh(
      new THREE.CylinderGeometry(0.62, 0.78, 1.35, 20),
      cuffMat,
    );
    cuff.position.y = -1.05;
    cuff.castShadow = true;
    this.bodyPivot.add(cuff);

    const wristBand = new THREE.Mesh(
      new THREE.TorusGeometry(0.64, 0.09, 10, 24),
      trimMat,
    );
    wristBand.rotation.x = Math.PI / 2;
    wristBand.position.y = -0.36;
    this.bodyPivot.add(wristBand);

    // Metallic referee whistle & lanyard hanging from the cuff
    const lanyardLoop = new THREE.Mesh(
      new THREE.TorusGeometry(0.32, 0.032, 8, 18),
      lanyardMat,
    );
    lanyardLoop.position.set(0.68, -0.82, 0.22);
    lanyardLoop.rotation.y = Math.PI * 0.32;
    this.whistleGroup.add(lanyardLoop);

    const whistleBody = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 0.34, 14),
      whistleMetalMat,
    );
    whistleBody.rotation.z = Math.PI / 2;
    whistleBody.position.set(0.84, -1.12, 0.28);
    this.whistleGroup.add(whistleBody);

    const whistleStem = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.1, 0.14),
      whistleMetalMat,
    );
    whistleStem.position.set(1.04, -1.07, 0.28);
    this.whistleGroup.add(whistleStem);

    this.whistlePulseMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });
    this.whistlePulseRing = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.34, 24),
      this.whistlePulseMat,
    );
    this.whistlePulseRing.position.set(1.12, -1.08, 0.28);
    this.whistleGroup.add(this.whistlePulseRing);
    this.bodyPivot.add(this.whistleGroup);

    // Sculpted palm (composite rounded palm core + heel pad + knuckle ridge)
    this.wristPivot.position.y = -0.25;
    this.bodyPivot.add(this.wristPivot);

    const palmCore = new THREE.Mesh(
      new THREE.BoxGeometry(1.42, 1.48, 0.56),
      gloveMat,
    );
    palmCore.position.y = 0.72;
    palmCore.castShadow = true;
    this.wristPivot.add(palmCore);

    const palmPad = new THREE.Mesh(
      new THREE.SphereGeometry(0.74, 16, 14),
      glovePureMat,
    );
    palmPad.scale.set(1.02, 0.96, 0.52);
    palmPad.position.set(0, 0.64, 0.08);
    palmPad.castShadow = true;
    this.wristPivot.add(palmPad);

    const knuckleBar = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.24, 1.06, 8, 12),
      glovePureMat,
    );
    knuckleBar.rotation.z = Math.PI / 2;
    knuckleBar.position.set(0, 1.42, 0);
    this.wristPivot.add(knuckleBar);

    // Helper to build a two-segment articulated white-gloved finger
    const buildFinger = (
      x: number,
      y: number,
      z: number,
      radius: number,
      lowerLen: number,
      upperLen: number,
      restZ: number,
    ): FingerRig => {
      const base = new THREE.Group();
      base.position.set(x, y, z);
      base.rotation.z = restZ;

      const lower = new THREE.Mesh(
        new THREE.CapsuleGeometry(radius, lowerLen, 8, 12),
        glovePureMat,
      );
      lower.position.y = lowerLen * 0.5 + radius * 0.5;
      lower.castShadow = true;
      base.add(lower);

      const tip = new THREE.Group();
      tip.position.y = lowerLen + radius * 0.8;

      const upper = new THREE.Mesh(
        new THREE.CapsuleGeometry(radius * 0.92, upperLen, 8, 12),
        glovePureMat,
      );
      upper.position.y = upperLen * 0.5 + radius * 0.4;
      upper.castShadow = true;
      tip.add(upper);

      base.add(tip);
      this.wristPivot.add(base);
      return { base, tip, baseRestX: 0.08, baseRestZ: restZ, tipRestX: 0.14 };
    };

    // 4 fingers + opposable thumb
    this.indexRig = buildFinger(-0.52, 1.44, 0.02, 0.165, 0.58, 0.44, 0.08);
    this.middleRig = buildFinger(-0.17, 1.48, 0.02, 0.175, 0.68, 0.5, 0.02);
    this.ringRig = buildFinger(0.19, 1.46, 0.02, 0.165, 0.6, 0.45, -0.04);
    this.pinkyRig = buildFinger(0.53, 1.38, 0.02, 0.145, 0.46, 0.36, -0.11);
    this.thumbRig = buildFinger(-0.76, 0.56, 0.16, 0.185, 0.48, 0.38, 0.68);
    this.thumbRig.baseRestX = 0.24;

    // Holographic VAR review rectangle outline (only visible during var_review)
    const varFrameMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
    });
    const frameW = 2.1;
    const frameH = 1.4;
    const barThick = 0.08;
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(frameW, barThick, barThick), varFrameMat);
    topBar.position.y = frameH / 2;
    const botBar = new THREE.Mesh(new THREE.BoxGeometry(frameW, barThick, barThick), varFrameMat);
    botBar.position.y = -frameH / 2;
    const leftBar = new THREE.Mesh(new THREE.BoxGeometry(barThick, frameH, barThick), varFrameMat);
    leftBar.position.x = -frameW / 2;
    const rightBar = new THREE.Mesh(new THREE.BoxGeometry(barThick, frameH, barThick), varFrameMat);
    rightBar.position.x = frameW / 2;
    this.varFrameGroup.add(topBar, botBar, leftBar, rightBar);
    this.varFrameGroup.position.set(0, 1.45, 1.15);
    this.varFrameGroup.visible = false;
    this.bodyPivot.add(this.varFrameGroup);

    this.bodyPivot.scale.setScalar(1.22);
    this.root.add(this.bodyPivot);
    this.bodyPivot.position.copy(this.currentPos);
  }

  public update(
    dt: number,
    refState: RefereeDisplayState | null,
    cameraPos: THREE.Vector3,
    matchClock: number,
    overtimeActive: boolean,
  ): void {
    const safeDt = Math.min(dt, 0.05);
    this.animTime += safeDt;

    const signal: RefereeSignalType = refState?.signal ?? (overtimeActive ? 'overtime' : 'play_on');
    if (signal !== this.currentSignal) {
      this.currentSignal = signal;
      this.signalAge = 0;
    } else {
      this.signalAge += safeDt;
    }

    // Patrol calmly along the neutral northern official sideline; glide toward center for official signals
    const patrolAngle = matchClock * 0.14;
    const isMajorSignal =
      signal === 'kickoff' ||
      signal === 'passivity_warning' ||
      signal === 'engagement_order' ||
      signal === 'overtime' ||
      signal === 'var_review' ||
      signal === 'final_whistle';

    if (isMajorSignal) {
      this.targetPos.set(
        Math.sin(patrolAngle) * 3.5,
        signal === 'final_whistle' || signal === 'overtime' ? 8.2 : 7.0,
        signal === 'var_review' ? -6.5 : -10.5,
      );
    } else {
      this.targetPos.set(
        Math.sin(patrolAngle) * 10.5,
        6.2 + Math.sin(this.animTime * 1.9) * 0.35,
        -19.5 + Math.cos(patrolAngle) * 2.2,
      );
    }

    this.currentPos.x = THREE.MathUtils.damp(this.currentPos.x, this.targetPos.x, 4.2, safeDt);
    this.currentPos.y = THREE.MathUtils.damp(this.currentPos.y, this.targetPos.y, 4.2, safeDt);
    this.currentPos.z = THREE.MathUtils.damp(this.currentPos.z, this.targetPos.z, 4.2, safeDt);
    this.bodyPivot.position.copy(this.currentPos);

    // Shadow stays grounded beneath The Hand
    this.shadowMesh.position.set(this.currentPos.x, 0.07, this.currentPos.z);
    const shadowScale = Math.max(0.65, 1.3 - this.currentPos.y * 0.045);
    this.shadowMesh.scale.setScalar(shadowScale);

    // Face camera gently so gestures are clearly legible on broadcast
    const lookDx = cameraPos.x - this.currentPos.x;
    const lookDz = cameraPos.z - this.currentPos.z;
    const desiredYaw = Math.atan2(lookDx, lookDz);
    let yawDiff = desiredYaw - this.bodyPivot.rotation.y;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.bodyPivot.rotation.y += yawDiff * Math.min(1, safeDt * 4.5);

    // Default neutral hand pose (open welcoming palm)
    let wristX = 0.05;
    let wristZ = Math.sin(this.animTime * 1.6) * 0.06;
    let thumbCurl = 0.25;
    let indexCurl = 0.16;
    let middleCurl = 0.18;
    let ringCurl = 0.22;
    let pinkyCurl = 0.26;
    let ringColor = 0xe2e8f0;
    let ringOpacity = 0.38;
    let whistlePulse = 0;

    switch (signal) {
      case 'kickoff': {
        // Sweeping forward "Begin!" open-hand wave
        wristX = 0.42 + Math.sin(this.animTime * 6.0) * 0.22;
        wristZ = Math.sin(this.animTime * 5.0) * 0.35;
        thumbCurl = 0.1;
        indexCurl = 0.05;
        middleCurl = 0.05;
        ringCurl = 0.08;
        pinkyCurl = 0.1;
        ringColor = 0x34d399;
        ringOpacity = 0.72;
        whistlePulse = this.signalAge < 1.1 ? Math.abs(Math.sin(this.animTime * 14)) : 0;
        break;
      }
      case 'play_on': {
        // Smooth horizontal "Play On" advantage beckon
        wristX = 0.22;
        wristZ = Math.sin(this.animTime * 2.4) * 0.18;
        thumbCurl = 0.2;
        indexCurl = 0.14;
        middleCurl = 0.16;
        ringCurl = 0.2;
        pinkyCurl = 0.24;
        ringColor = 0xe2e8f0;
        ringOpacity = 0.34;
        break;
      }
      case 'passivity_warning': {
        // Stern raised index finger wag (Active Play Warning — observation only)
        wristX = -0.1;
        wristZ = Math.sin(this.animTime * 9.5) * 0.28;
        thumbCurl = 0.82;
        indexCurl = 0.02;
        middleCurl = 1.28;
        ringCurl = 1.32;
        pinkyCurl = 1.32;
        ringColor = 0xf59e0b;
        ringOpacity = 0.82;
        whistlePulse = this.signalAge < 1.3 ? Math.abs(Math.sin(this.animTime * 16)) : 0;
        break;
      }
      case 'engagement_order': {
        // Emphatic forward-beckoning "Engage!" wave with brisk double gesture
        wristX = 0.32 + Math.sin(this.animTime * 10.5) * 0.34;
        wristZ = Math.cos(this.animTime * 5.2) * 0.16;
        thumbCurl = 0.3;
        indexCurl = 0.22 + Math.max(0, Math.sin(this.animTime * 10.5)) * 0.65;
        middleCurl = 0.22 + Math.max(0, Math.sin(this.animTime * 10.5)) * 0.65;
        ringCurl = 0.25 + Math.max(0, Math.sin(this.animTime * 10.5)) * 0.65;
        pinkyCurl = 0.28 + Math.max(0, Math.sin(this.animTime * 10.5)) * 0.65;
        ringColor = 0xf97316;
        ringOpacity = 0.9;
        whistlePulse = this.signalAge < 1.6 ? Math.abs(Math.sin(this.animTime * 18)) : 0;
        break;
      }
      case 'overtime': {
        // Raised urgent fist / rotary overtime clock motion
        wristX = -0.15 + Math.sin(this.animTime * 7.0) * 0.14;
        wristZ = Math.cos(this.animTime * 7.0) * 0.24;
        thumbCurl = 0.92;
        indexCurl = 0.04;
        middleCurl = 1.3;
        ringCurl = 1.32;
        pinkyCurl = 1.32;
        ringColor = 0xef4444;
        ringOpacity = 0.88;
        whistlePulse = this.signalAge < 1.5 ? Math.abs(Math.sin(this.animTime * 12)) : 0;
        break;
      }
      case 'var_review': {
        // Crisp broadcast VAR TV-screen outline gesture
        wristX = 0.08;
        wristZ = Math.sin(this.animTime * 4.5) * 0.16;
        thumbCurl = 0.12;
        indexCurl = 0.02;
        middleCurl = 1.2;
        ringCurl = 1.25;
        pinkyCurl = 1.25;
        ringColor = 0x38bdf8;
        ringOpacity = 0.92;
        break;
      }
      case 'final_whistle': {
        // Authoritative raised open palm halt + final whistle blast
        wristX = -0.06;
        wristZ = Math.sin(this.animTime * 3.0) * 0.08;
        thumbCurl = 0.08;
        indexCurl = 0.02;
        middleCurl = 0.02;
        ringCurl = 0.04;
        pinkyCurl = 0.06;
        ringColor = 0xfbbf24;
        ringOpacity = 0.94;
        whistlePulse = this.signalAge < 2.0 ? Math.abs(Math.sin(this.animTime * 14)) : 0;
        break;
      }
    }

    this.wristPivot.rotation.x = THREE.MathUtils.damp(this.wristPivot.rotation.x, wristX, 8, safeDt);
    this.wristPivot.rotation.z = THREE.MathUtils.damp(this.wristPivot.rotation.z, wristZ, 8, safeDt);

    const dampFinger = (rig: FingerRig, curl: number) => {
      rig.base.rotation.x = THREE.MathUtils.damp(rig.base.rotation.x, rig.baseRestX + curl * 0.92, 10, safeDt);
      rig.tip.rotation.x = THREE.MathUtils.damp(rig.tip.rotation.x, rig.tipRestX + curl * 0.85, 10, safeDt);
    };
    dampFinger(this.thumbRig, thumbCurl);
    dampFinger(this.indexRig, indexCurl);
    dampFinger(this.middleRig, middleCurl);
    dampFinger(this.ringRig, ringCurl);
    dampFinger(this.pinkyRig, pinkyCurl);

    this.signalRingMat.color.setHex(ringColor);
    this.signalRingMat.opacity = ringOpacity;
    this.signalRing.rotation.z += safeDt * (signal === 'overtime' ? 2.8 : 0.7);

    this.varFrameGroup.visible = signal === 'var_review';
    if (this.varFrameGroup.visible) {
      const s = 0.95 + Math.sin(this.animTime * 6.0) * 0.06;
      this.varFrameGroup.scale.set(s, s, 1);
    }

    this.whistlePulseMat.opacity = whistlePulse * 0.8;
    const wpScale = 0.85 + whistlePulse * 0.85;
    this.whistlePulseRing.scale.setScalar(wpScale);
    this.whistleGroup.rotation.z = Math.sin(this.animTime * 2.5) * 0.05 + whistlePulse * 0.14;
  }

  public dispose(): void {
    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material.dispose();
        }
      }
    });
  }
}
