import * as THREE from 'three';
import { MikeCheckInterviewState } from '../../types/league';

const _lookVec = new THREE.Vector3();

function createMicGrilleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 0, 256, 256);

  // Woven studio microphone mesh pattern
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 4;
  for (let i = -256; i < 512; i += 14) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 256, 256);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i + 256, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
  }

  // Polished horizontal equator ring
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 120, 256, 16);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(0, 125, 256, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createBlazerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Royal broadcast blue wool blazer weave
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let y = 0; y < 256; y += 6) {
    ctx.fillRect(0, y, 256, 2);
  }
  ctx.fillStyle = 'rgba(15,23,42,0.12)';
  for (let x = 0; x < 256; x += 8) {
    ctx.fillRect(x, 0, 2, 256);
  }

  // Lapels & pocket square accent
  ctx.fillStyle = '#1e3a8a';
  ctx.beginPath();
  ctx.moveTo(96, 0);
  ctx.lineTo(128, 125);
  ctx.lineTo(74, 100);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(160, 0);
  ctx.lineTo(128, 125);
  ctx.lineTo(182, 100);
  ctx.closePath();
  ctx.fill();

  // Crisp white pocket square
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(164, 128, 28, 10);

  // Brass blazer buttons
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.arc(128, 164, 6, 0, Math.PI * 2);
  ctx.arc(128, 198, 6, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCueCardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 160);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 240, 144);
  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 46px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('RPSN', 128, 82);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('LIVE STANDS', 128, 122);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Mike Check — Anthropomorphic Microphone Stadium Correspondent wearing a blue blazer.
 * Composite 10+ part THREE.Group pivoted at bottom-center with reusable animations
 * (idle, walking, interviewing, reacting, signoff) and explicit GPU disposal.
 */
export class MikeCheckReporter {
  public readonly group = new THREE.Group();
  private readonly torsoPivot = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private readonly leftEye: THREE.Mesh;
  private readonly rightEye: THREE.Mesh;
  private readonly onAirRingMat: THREE.MeshStandardMaterial;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private animTime = 0;

  // Pitchside anchor along the broadcast sideline (outside hex boundary at R~31.2m)
  private readonly homePos = new THREE.Vector3(16.5, 0, 25.8);

  constructor() {
    this.group.name = 'MikeCheckReporter';
    this.group.position.copy(this.homePos);

    const grilleTex = createMicGrilleTexture();
    const blazerTex = createBlazerTexture();
    const cueTex = createCueCardTexture();
    this.textures.push(grilleTex, blazerTex, cueTex);

    const blazerMat = new THREE.MeshStandardMaterial({
      map: blazerTex,
      roughness: 0.72,
      metalness: 0.06,
    });
    const trousersMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.78,
      metalness: 0.05,
    });
    const shirtMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.65,
      metalness: 0.04,
    });
    const tieMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      roughness: 0.42,
      metalness: 0.12,
    });
    const micMeshMat = new THREE.MeshStandardMaterial({
      map: grilleTex,
      roughness: 0.24,
      metalness: 0.88,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.18,
      metalness: 0.92,
    });
    const shoeMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.34,
      metalness: 0.28,
    });
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.45,
      roughness: 0.15,
      metalness: 0.2,
    });
    this.onAirRingMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.4,
    });
    const cueMat = new THREE.MeshStandardMaterial({
      map: cueTex,
      roughness: 0.45,
      metalness: 0.08,
    });

    this.materials.push(
      blazerMat,
      trousersMat,
      shirtMat,
      tieMat,
      micMeshMat,
      chromeMat,
      shoeMat,
      eyeMat,
      this.onAirRingMat,
      cueMat,
    );

    const track = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };

    // Contact shadow disc grounded at Y=0.02
    const shadowGeo = track(new THREE.CircleGeometry(0.95, 24));
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x020617,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.materials.push(shadowMat);
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.02;
    this.group.add(shadowDisc);

    // Articulated Legs & Polished Shoes (grounded at y=0)
    const legGeo = track(new THREE.CylinderGeometry(0.14, 0.12, 0.88, 12));
    const shoeGeo = track(new THREE.BoxGeometry(0.24, 0.14, 0.42));

    this.leftLeg.position.set(-0.22, 0.94, 0);
    const lLegMesh = new THREE.Mesh(legGeo, trousersMat);
    lLegMesh.position.y = -0.44;
    lLegMesh.castShadow = true;
    const lShoe = new THREE.Mesh(shoeGeo, shoeMat);
    lShoe.position.set(0, -0.87, 0.08);
    this.leftLeg.add(lLegMesh, lShoe);

    this.rightLeg.position.set(0.22, 0.94, 0);
    const rLegMesh = new THREE.Mesh(legGeo, trousersMat);
    rLegMesh.position.y = -0.44;
    rLegMesh.castShadow = true;
    const rShoe = new THREE.Mesh(shoeGeo, shoeMat);
    rShoe.position.set(0, -0.87, 0.08);
    this.rightLeg.add(rLegMesh, rShoe);

    this.group.add(this.leftLeg, this.rightLeg);

    // Torso pivot (Blue Blazer + Shirt V + Tie)
    this.torsoPivot.position.set(0, 0.94, 0);
    const torsoGeo = track(new THREE.CylinderGeometry(0.42, 0.34, 1.02, 16));
    const torsoMesh = new THREE.Mesh(torsoGeo, blazerMat);
    torsoMesh.position.y = 0.51;
    torsoMesh.scale.set(1.1, 1, 0.72);
    torsoMesh.castShadow = true;
    this.torsoPivot.add(torsoMesh);

    const shirtGeo = track(new THREE.BoxGeometry(0.24, 0.46, 0.12));
    const shirtMesh = new THREE.Mesh(shirtGeo, shirtMat);
    shirtMesh.position.set(0, 0.72, 0.27);
    this.torsoPivot.add(shirtMesh);

    const tieGeo = track(new THREE.ConeGeometry(0.07, 0.44, 6));
    const tieMesh = new THREE.Mesh(tieGeo, tieMat);
    tieMesh.rotation.x = Math.PI;
    tieMesh.position.set(0, 0.65, 0.33);
    this.torsoPivot.add(tieMesh);

    // Chrome neck collar connecting blazer to anthropomorphic microphone head
    const collarGeo = track(new THREE.CylinderGeometry(0.16, 0.2, 0.22, 16));
    const collarMesh = new THREE.Mesh(collarGeo, chromeMat);
    collarMesh.position.y = 1.08;
    this.torsoPivot.add(collarMesh);

    // Anthropomorphic Microphone Head (capsule grille + glowing on-air equator ring + expressive eyes)
    this.headGroup.position.set(0, 1.48, 0);
    const micHeadGeo = track(new THREE.CapsuleGeometry(0.36, 0.34, 10, 20));
    const micHeadMesh = new THREE.Mesh(micHeadGeo, micMeshMat);
    micHeadMesh.castShadow = true;
    this.headGroup.add(micHeadMesh);

    const ringGeo = track(new THREE.TorusGeometry(0.37, 0.032, 10, 28));
    const ringMesh = new THREE.Mesh(ringGeo, this.onAirRingMat);
    ringMesh.rotation.x = Math.PI / 2;
    this.headGroup.add(ringMesh);

    // Expressive eyes on the mic capsule front
    const eyeGeo = track(new THREE.SphereGeometry(0.065, 12, 12));
    this.leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    this.leftEye.position.set(-0.13, 0.12, 0.33);
    this.rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    this.rightEye.position.set(0.13, 0.12, 0.33);
    this.headGroup.add(this.leftEye, this.rightEye);

    // Broadcast headset boom on the side of the mic head
    const boomGeo = track(new THREE.TorusGeometry(0.39, 0.022, 8, 20, Math.PI));
    const boomMesh = new THREE.Mesh(boomGeo, chromeMat);
    boomMesh.rotation.z = Math.PI / 2;
    this.headGroup.add(boomMesh);

    this.torsoPivot.add(this.headGroup);

    // Left Arm (holding RPSN Cue Card)
    this.leftArm.position.set(-0.54, 0.88, 0);
    const armGeo = track(new THREE.CylinderGeometry(0.11, 0.095, 0.72, 10));
    const handGeo = track(new THREE.SphereGeometry(0.1, 10, 10));
    const lArmMesh = new THREE.Mesh(armGeo, blazerMat);
    lArmMesh.position.y = -0.34;
    const lHand = new THREE.Mesh(handGeo, chromeMat);
    lHand.position.y = -0.7;
    const cueGeo = track(new THREE.BoxGeometry(0.46, 0.3, 0.03));
    const cueCard = new THREE.Mesh(cueGeo, cueMat);
    cueCard.position.set(0.06, -0.72, 0.16);
    cueCard.rotation.x = -0.35;
    this.leftArm.add(lArmMesh, lHand, cueCard);
    this.torsoPivot.add(this.leftArm);

    // Right Arm (gesturing / extending mini hand-mic toward interviewee)
    this.rightArm.position.set(0.54, 0.88, 0);
    const rArmMesh = new THREE.Mesh(armGeo, blazerMat);
    rArmMesh.position.y = -0.34;
    const rHand = new THREE.Mesh(handGeo, chromeMat);
    rHand.position.y = -0.7;
    const miniStickGeo = track(new THREE.CylinderGeometry(0.032, 0.025, 0.34, 8));
    const miniStick = new THREE.Mesh(miniStickGeo, trousersMat);
    miniStick.position.set(0, -0.72, 0.18);
    miniStick.rotation.x = Math.PI / 2.4;
    const miniFoamGeo = track(new THREE.SphereGeometry(0.075, 10, 10));
    const miniFoam = new THREE.Mesh(miniFoamGeo, tieMat);
    miniFoam.position.set(0, -0.68, 0.36);
    this.rightArm.add(rArmMesh, rHand, miniStick, miniFoam);
    this.torsoPivot.add(this.rightArm);

    this.group.add(this.torsoPivot);
    this.group.scale.setScalar(1.35);
    this.group.visible = false;
  }

  public getWorldFocusPoint(target: THREE.Vector3): THREE.Vector3 {
    return target.set(
      this.group.position.x,
      this.group.position.y + 2.2,
      this.group.position.z,
    );
  }

  public update(
    dt: number,
    state: MikeCheckInterviewState | null | undefined,
    cameraPosition: THREE.Vector3,
  ): void {
    this.animTime += dt;
    const isVisible = Boolean(state && state.active && state.animation !== 'hidden');
    this.group.visible = isVisible;
    if (!isVisible || !state) return;

    // Face the camera smoothly so Mike Check always presents cleanly on RPSN broadcasts
    _lookVec.copy(cameraPosition);
    _lookVec.y = this.group.position.y;
    const targetYaw = Math.atan2(
      _lookVec.x - this.group.position.x,
      _lookVec.z - this.group.position.z,
    );
    this.group.rotation.y = THREE.MathUtils.damp(
      this.group.rotation.y,
      targetYaw,
      6,
      dt,
    );

    const t = this.animTime;
    let targetTorsoX = 0;
    let targetHeadY = 0;
    let targetHeadX = 0;
    let targetLArmX = -0.55;
    let targetRArmX = -0.7;
    let targetLegSwing = 0;
    let ringIntensity = 1.4;

    if (state.animation === 'walking') {
      targetLegSwing = Math.sin(t * 7.2) * 0.45;
      targetLArmX = -0.35 - Math.sin(t * 7.2) * 0.25;
      targetRArmX = -0.4 + Math.sin(t * 7.2) * 0.25;
      targetTorsoX = 0.08;
    } else if (state.animation === 'interviewing') {
      // Alternate between asking question (facing cam) & leaning mic toward guest
      const listening = state.stage === 'answer';
      targetHeadY = listening ? -0.36 + Math.sin(t * 2.4) * 0.08 : Math.sin(t * 3.8) * 0.14;
      targetHeadX = listening ? Math.sin(t * 3.2) * 0.09 : Math.sin(t * 6.4) * 0.07;
      targetRArmX = listening ? -1.32 + Math.sin(t * 2.2) * 0.06 : -0.92 + Math.sin(t * 5.0) * 0.16;
      targetLArmX = -0.78 + Math.cos(t * 3.0) * 0.08;
      targetTorsoX = listening ? 0.12 : 0.04;
      ringIntensity = listening ? 1.1 : 2.3;
    } else if (state.animation === 'reacting') {
      targetHeadX = -0.18 + Math.sin(t * 9.0) * 0.08;
      targetRArmX = -1.55;
      targetLArmX = -1.25;
      ringIntensity = 2.6;
    } else if (state.animation === 'signoff') {
      targetRArmX = -1.75 + Math.sin(t * 8.0) * 0.24;
      targetLArmX = -0.65;
      targetHeadX = Math.sin(t * 4.5) * 0.1;
      ringIntensity = 1.9;
    } else {
      // idle
      targetHeadY = Math.sin(t * 1.4) * 0.18;
      targetLArmX = -0.52;
      targetRArmX = -0.62;
    }

    // Subtle periodic blink
    const blinkCycle = t % 4.2;
    const eyeScaleY = blinkCycle > 4.08 ? 0.12 : 1.0;
    this.leftEye.scale.y = eyeScaleY;
    this.rightEye.scale.y = eyeScaleY;

    this.torsoPivot.rotation.x = THREE.MathUtils.damp(this.torsoPivot.rotation.x, targetTorsoX, 7, dt);
    this.headGroup.rotation.y = THREE.MathUtils.damp(this.headGroup.rotation.y, targetHeadY, 7, dt);
    this.headGroup.rotation.x = THREE.MathUtils.damp(this.headGroup.rotation.x, targetHeadX, 7, dt);
    this.leftArm.rotation.x = THREE.MathUtils.damp(this.leftArm.rotation.x, targetLArmX, 8, dt);
    this.rightArm.rotation.x = THREE.MathUtils.damp(this.rightArm.rotation.x, targetRArmX, 8, dt);
    this.leftLeg.rotation.x = THREE.MathUtils.damp(this.leftLeg.rotation.x, targetLegSwing, 8, dt);
    this.rightLeg.rotation.x = THREE.MathUtils.damp(this.rightLeg.rotation.x, -targetLegSwing, 8, dt);
    this.onAirRingMat.emissiveIntensity = THREE.MathUtils.damp(
      this.onAirRingMat.emissiveIntensity,
      ringIntensity,
      6,
      dt,
    );
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
