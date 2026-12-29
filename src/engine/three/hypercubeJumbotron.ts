import * as THREE from 'three';
import { BroadcastQualityId, FactionId, LiveMatchSnapshot } from '../../types/league';
import { CURRENT_VENUE_NAME } from '../simulation/arenaGeometry';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { drawImagePreserveAspect } from './stadiumTextures';
import { TESSERACT_VERTICES } from './tesseractArchitecture';

export interface Vec4Def {
  x: number;
  y: number;
  z: number;
  w: number;
}

/**
 * Exact 16 vertices of the unit 4D hypercube (tesseract): (±1, ±1, ±1, ±1).
 */
export const HYPERCUBE_4D_VERTICES: readonly Vec4Def[] = (() => {
  const verts: Vec4Def[] = [];
  for (let mask = 0; mask < 16; mask++) {
    verts.push({
      x: mask & 1 ? 1 : -1,
      y: mask & 2 ? 1 : -1,
      z: mask & 4 ? 1 : -1,
      w: mask & 8 ? 1 : -1,
    });
  }
  return verts;
})();

/**
 * Exact 32 edges of the 4D hypercube: every vertex pair differing in exactly 1 bit.
 */
export const HYPERCUBE_4D_EDGES: readonly [number, number][] = (() => {
  const edges: [number, number][] = [];
  for (let a = 0; a < 16; a++) {
    for (let bit = 0; bit < 4; bit++) {
      const b = a ^ (1 << bit);
      if (a < b) {
        edges.push([a, b]);
      }
    }
  }
  return edges;
})();

/**
 * Pure mathematical 4D->3D perspective projection of the rotating tesseract wireframe.
 * Writes directly into pre-allocated output arrays (zero allocations per frame).
 */
export function project4DHypercube(
  angleXW: number,
  angleYW: number,
  angleZW: number,
  angleXZ: number,
  scaleRadius: number,
  outVerts3D: Float32Array, // length >= 16 * 3
  outLinePositions: Float32Array, // length >= 32 * 2 * 3
): void {
  const cXW = Math.cos(angleXW);
  const sXW = Math.sin(angleXW);
  const cYW = Math.cos(angleYW);
  const sYW = Math.sin(angleYW);
  const cZW = Math.cos(angleZW);
  const sZW = Math.sin(angleZW);
  const cXZ = Math.cos(angleXZ);
  const sXZ = Math.sin(angleXZ);

  const viewerDistW = 3.15;

  for (let i = 0; i < 16; i++) {
    const v = HYPERCUBE_4D_VERTICES[i];
    let x = v.x;
    let y = v.y;
    let z = v.z;
    let w = v.w;

    // XW plane rotation
    const x1 = x * cXW - w * sXW;
    const w1 = x * sXW + w * cXW;
    x = x1;
    w = w1;

    // YW plane rotation
    const y1 = y * cYW - w * sYW;
    const w2 = y * sYW + w * cYW;
    y = y1;
    w = w2;

    // ZW plane rotation
    const z1 = z * cZW - w * sZW;
    const w3 = z * sZW + w * cZW;
    z = z1;
    w = w3;

    // Gentle 3D XZ rotation
    const x2 = x * cXZ - z * sXZ;
    const z2 = x * sXZ + z * cXZ;
    x = x2;
    z = z2;

    // 4D perspective projection to 3D
    const persp = scaleRadius / (viewerDistW - w);
    outVerts3D[i * 3] = x * persp;
    outVerts3D[i * 3 + 1] = y * persp;
    outVerts3D[i * 3 + 2] = z * persp;
  }

  for (let e = 0; e < HYPERCUBE_4D_EDGES.length; e++) {
    const [a, b] = HYPERCUBE_4D_EDGES[e];
    const base = e * 6;
    outLinePositions[base] = outVerts3D[a * 3];
    outLinePositions[base + 1] = outVerts3D[a * 3 + 1];
    outLinePositions[base + 2] = outVerts3D[a * 3 + 2];
    outLinePositions[base + 3] = outVerts3D[b * 3];
    outLinePositions[base + 4] = outVerts3D[b * 3 + 1];
    outLinePositions[base + 5] = outVerts3D[b * 3 + 2];
  }
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

// Pre-allocated scratch helpers (zero GC inside render loop)
const _dummy = new THREE.Object3D();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();

export const JUMBOTRON_WORLD_Y = 33.0;

/**
 * Suspended Hypercube Jumbotron for THE TESSERACT:
 * - Mounted high above the hexagonal pitch (y = 33.0m) via 4 slender tension cables
 *   anchored to the inner cube top vertices, never obstructing live play.
 * - Surrounded by a mathematically authentic 4D rotating hypercube wireframe (16 vertices,
 *   32 edges) that rotates smoothly during pre-match/intermissions and stabilizes during live play.
 * - Houses 4 ultra-crisp, high-contrast CanvasTexture scoreboard screens displaying survivor
 *   counts, clock, season/fixture, Kiss Cam, Mike Check interviews, VAR decisions, highlights,
 *   and Championship banners.
 * - Smoothly hides during overhead tactical views so the full hexagonal pitch stays unobstructed.
 */
export class HypercubeJumbotron {
  public readonly group: THREE.Group;
  public readonly worldCenter = new THREE.Vector3(0, JUMBOTRON_WORLD_Y, 0);

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly screenCanvas: HTMLCanvasElement;
  private readonly screenCtx: CanvasRenderingContext2D | null;
  private readonly screenTexture: THREE.CanvasTexture;
  private readonly screenMat: THREE.MeshBasicMaterial;
  private readonly rimGlowMat: THREE.MeshStandardMaterial;
  private readonly wireMat: THREE.LineBasicMaterial;
  private readonly nodeMat: THREE.MeshStandardMaterial;

  private readonly wireGroup: THREE.Group;
  private readonly wireGeo: THREE.BufferGeometry;
  private readonly wirePositions = new Float32Array(HYPERCUBE_4D_EDGES.length * 2 * 3);
  private readonly verts3D = new Float32Array(16 * 3);
  private readonly nodeInstances: THREE.InstancedMesh;

  private angleXW = 0.45;
  private angleYW = 0.25;
  private angleZW = 0.15;
  private angleXZ = 0.35;

  private lastDrawKey = '';
  private lastSnapshot: LiveMatchSnapshot | null = null;
  private emblemImage: HTMLImageElement | null = null;
  private logoImage: HTMLImageElement | null = null;
  private commercialSlide: {
    campaignId: string;
    kind: 'jumbotron_shoutout' | 'jumbotron_intermission';
    brandName: string;
    headlineText: string;
    tagline: string;
    accentHex: string;
    image: HTMLImageElement | null;
  } | null = null;
  private drawCooldown = 0;
  private quality: BroadcastQualityId = 'high';
  private reducedMotion = false;
  private reducedEffects = false;

  constructor(maxAnisotropy: number) {
    this.group = new THREE.Group();
    this.group.name = 'HypercubeJumbotron';

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.materials.push(m);
      return m;
    };

    // 1. Scoreboard CanvasTexture (1024x512 crisp TV broadcast display)
    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 1024;
    this.screenCanvas.height = 512;
    this.screenCtx = this.screenCanvas.getContext('2d');
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.anisotropy = Math.min(maxAnisotropy, 8);

    this.screenMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: this.screenTexture,
      }),
    );

    const chassisMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0d1526,
        roughness: 0.36,
        metalness: 0.82,
      }),
    );
    this.rimGlowMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf8fafc,
        emissive: new THREE.Color(0x38bdf8),
        emissiveIntensity: 1.45,
        roughness: 0.2,
        metalness: 0.25,
      }),
    );
    const cableMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.45,
        metalness: 0.85,
      }),
    );

    // 2. Central Suspended Scoreboard Core (positioned at worldCenter)
    const coreGroup = new THREE.Group();
    coreGroup.position.copy(this.worldCenter);

    const coreW = 9.4;
    const coreH = 5.0;
    const chassis = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(coreW, coreH, coreW)),
      chassisMat,
    );
    coreGroup.add(chassis);

    // Upper & lower illuminated crown frames
    const capGeo = trackGeo(new THREE.BoxGeometry(coreW + 0.55, 0.36, coreW + 0.55));
    const topCap = new THREE.Mesh(capGeo, this.rimGlowMat);
    topCap.position.y = coreH * 0.5 + 0.18;
    const botCap = new THREE.Mesh(capGeo, this.rimGlowMat);
    botCap.position.y = -coreH * 0.5 - 0.18;
    coreGroup.add(topCap, botCap);

    // 4 high-contrast LED screens facing N, S, E, W
    const facePlaneGeo = trackGeo(new THREE.PlaneGeometry(coreW - 0.45, coreH - 0.4));
    const screenOffset = coreW * 0.5 + 0.04;
    const faceConfigs: Array<{ x: number; z: number; rotY: number }> = [
      { x: 0, z: screenOffset, rotY: 0 },
      { x: 0, z: -screenOffset, rotY: Math.PI },
      { x: screenOffset, z: 0, rotY: Math.PI / 2 },
      { x: -screenOffset, z: 0, rotY: -Math.PI / 2 },
    ];
    for (const fc of faceConfigs) {
      const screen = new THREE.Mesh(facePlaneGeo, this.screenMat);
      screen.position.set(fc.x, 0, fc.z);
      screen.rotation.y = fc.rotY;
      coreGroup.add(screen);
    }

    // 3. Mathematically Projected 4D Rotating Hypercube Wireframe Cage (16 vertices, 32 edges)
    this.wireGroup = new THREE.Group();
    this.wireGeo = trackGeo(new THREE.BufferGeometry());
    this.wireGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.wirePositions, 3),
    );
    this.wireMat = trackMat(
      new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.85,
      }),
    );
    const wireSegments = new THREE.LineSegments(this.wireGeo, this.wireMat);
    wireSegments.frustumCulled = false;
    this.wireGroup.add(wireSegments);

    // 16 instanced glowing 4D hypercube vertex nodes
    const nodeGeo = trackGeo(new THREE.OctahedronGeometry(0.28, 0));
    this.nodeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color(0x38bdf8),
        emissiveIntensity: 1.75,
        roughness: 0.15,
        metalness: 0.2,
      }),
    );
    this.nodeInstances = new THREE.InstancedMesh(nodeGeo, this.nodeMat, 16);
    this.nodeInstances.frustumCulled = false;
    this.wireGroup.add(this.nodeInstances);

    coreGroup.add(this.wireGroup);
    this.group.add(coreGroup);

    // 4. Four Slender Tensile Suspension Cables anchoring Jumbotron corners to Inner Cube Top Vertices (12..15)
    const cableGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.11, 1, 6));
    const coreCorners: Array<[number, number, number]> = [
      [-coreW * 0.45, this.worldCenter.y + coreH * 0.5, -coreW * 0.45],
      [coreW * 0.45, this.worldCenter.y + coreH * 0.5, -coreW * 0.45],
      [coreW * 0.45, this.worldCenter.y + coreH * 0.5, coreW * 0.45],
      [-coreW * 0.45, this.worldCenter.y + coreH * 0.5, coreW * 0.45],
    ];
    for (let i = 0; i < 4; i++) {
      const anchorTop = TESSERACT_VERTICES[12 + i];
      const cStart = coreCorners[i];
      _vA.set(cStart[0], cStart[1], cStart[2]);
      _vB.set(anchorTop.x, anchorTop.y, anchorTop.z);
      _vDir.subVectors(_vB, _vA);
      const len = _vDir.length();
      _vDir.divideScalar(len || 1);
      _quat.setFromUnitVectors(_up, _vDir);

      const cable = new THREE.Mesh(cableGeo, cableMat);
      cable.position.addVectors(_vA, _vB).multiplyScalar(0.5);
      cable.quaternion.copy(_quat);
      cable.scale.set(1, len, 1);
      this.group.add(cable);
    }

    // Initialize initial 4D wireframe geometry & standby screen
    this.sync4DWireframe();
    this.drawStandbyScreen();
  }

  public setQualityPreset(quality: BroadcastQualityId): void {
    this.quality = quality;
  }

  public setAccessibility(reducedMotion: boolean, reducedEffects: boolean): void {
    this.reducedMotion = reducedMotion;
    this.reducedEffects = reducedEffects;
  }

  /**
   * Supplies the loaded official Tesseract PNG emblem (loaded via Three.js TextureLoader)
   * and immediately refreshes all 4 Jumbotron displays while preserving aspect ratio & alpha.
   */
  public setEmblemImage(img: HTMLImageElement): void {
    this.emblemImage = img;
    this.lastDrawKey = '';
    if (this.lastSnapshot) {
      this.drawScoreboard(this.lastSnapshot);
    } else {
      this.drawStandbyScreen();
    }
  }

  /**
   * Supplies the loaded official Tesseract PNG stadium logo for Championship Ceremonies.
   */
  public setLogoImage(img: HTMLImageElement): void {
    this.logoImage = img;
    this.lastDrawKey = '';
    if (this.lastSnapshot) {
      this.drawScoreboard(this.lastSnapshot);
    }
  }

  /**
   * Hides the Jumbotron seamlessly during overhead tactical camera shots
   * so the full hexagonal playing field is completely unobstructed.
   */
  public setOverheadHidden(hidden: boolean): void {
    this.group.visible = !hidden;
  }

  /**
   * Syncs architectural Jumbotron rim & wireframe lighting from StadiumLightingDirector.
   */
  public applyLightingColor(color: THREE.Color, intensity: number): void {
    const cap = this.reducedEffects ? 0.75 : 1.0;
    this.rimGlowMat.emissive.copy(color);
    this.rimGlowMat.emissiveIntensity = Math.min(2.1, intensity * cap);
    this.nodeMat.emissive.copy(color);
    this.nodeMat.emissiveIntensity = Math.min(2.2, (intensity + 0.15) * cap);
    this.wireMat.color.copy(color).lerp(new THREE.Color(0xffffff), 0.35);
    this.wireMat.opacity = this.reducedEffects ? 0.55 : 0.85;
  }

  public update(dt: number, snapshot: LiveMatchSnapshot | null): void {
    // 1. Update 4D Hypercube Rotation (slow & majestic during pre-match/intermissions; stabilized during live play)
    if (!this.reducedMotion) {
      const isLive = snapshot?.phase === 'live_match';
      const isChampionship =
        snapshot?.phase === 'post_match' &&
        snapshot?.lastArchive?.week === snapshot?.seasonWeeksTarget &&
        snapshot?.lastArchive?.matchInWeek === 3;

      const speedMult = isChampionship ? 0.85 : isLive ? 0.14 : 0.48;
      this.angleXW += dt * 0.42 * speedMult;
      this.angleYW += dt * 0.27 * speedMult;
      this.angleZW += dt * 0.19 * speedMult;
      this.angleXZ += dt * 0.22 * speedMult;
      this.sync4DWireframe();
    }

    // 2. Throttle scoreboard canvas redraws cleanly for smooth GPU performance
    if (!snapshot) return;
    this.drawCooldown -= dt;
    const minInterval = this.quality === 'low' ? 0.5 : 0.22;
    if (this.drawCooldown > 0) return;

    const clockSec = Math.floor(snapshot.matchClock);
    const key = [
      snapshot.matchId,
      snapshot.phase,
      snapshot.broadcastSegment,
      clockSec,
      snapshot.overtimeActive ? 1 : 0,
      snapshot.counts.rock,
      snapshot.counts.paper,
      snapshot.counts.scissors,
      snapshot.refereeState.signal,
      snapshot.activeFanEvent?.id ?? '',
      snapshot.mikeCheck.active ? `${snapshot.mikeCheck.subjectName}_${snapshot.mikeCheck.stage}` : '',
      snapshot.lastWinner ?? (snapshot.lastMatchWasDraw ? 'draw' : ''),
    ].join('|');

    if (key !== this.lastDrawKey) {
      this.lastDrawKey = key;
      this.lastSnapshot = snapshot;
      this.drawCooldown = minInterval;
      this.drawScoreboard(snapshot);
    }
  }

  private sync4DWireframe(): void {
    project4DHypercube(
      this.angleXW,
      this.angleYW,
      this.angleZW,
      this.angleXZ,
      14.8,
      this.verts3D,
      this.wirePositions,
    );

    const posAttr = this.wireGeo.attributes.position as THREE.BufferAttribute;
    posAttr.needsUpdate = true;

    for (let i = 0; i < 16; i++) {
      _dummy.position.set(
        this.verts3D[i * 3],
        this.verts3D[i * 3 + 1],
        this.verts3D[i * 3 + 2],
      );
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      this.nodeInstances.setMatrixAt(i, _dummy.matrix);
    }
    this.nodeInstances.instanceMatrix.needsUpdate = true;
  }

  private drawStandbyScreen(): void {
    const ctx = this.screenCtx;
    if (!ctx) return;
    const W = this.screenCanvas.width;
    const H = this.screenCanvas.height;
    ctx.fillStyle = '#070d1a';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 8;
    ctx.strokeRect(12, 12, W - 24, H - 24);
    if (this.emblemImage) {
      drawImagePreserveAspect(ctx, this.emblemImage, W / 2, H / 2 - 96, 176, 176);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '900 68px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(CURRENT_VENUE_NAME.toUpperCase(), W / 2, H / 2 + 64);
      ctx.fillStyle = '#38bdf8';
      ctx.font = '700 30px Inter, system-ui, sans-serif';
      ctx.fillText('RPS WARS · THE ETERNAL LEAGUE', W / 2, H / 2 + 118);
    } else {
      ctx.fillStyle = '#f8fafc';
      ctx.font = '900 72px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(CURRENT_VENUE_NAME.toUpperCase(), W / 2, H / 2 - 14);
      ctx.fillStyle = '#38bdf8';
      ctx.font = '700 32px Inter, system-ui, sans-serif';
      ctx.fillText('RPS WARS · THE ETERNAL LEAGUE', W / 2, H / 2 + 44);
    }
    this.screenTexture.needsUpdate = true;
  }

  public setCommercialSlide(
    slide: {
      campaignId: string;
      kind: 'jumbotron_shoutout' | 'jumbotron_intermission';
      brandName: string;
      headlineText: string;
      tagline: string;
      accentHex: string;
      image: HTMLImageElement | null;
    } | null,
  ): void {
    const prevId = this.commercialSlide?.campaignId ?? null;
    const nextId = slide?.campaignId ?? null;
    const prevImg = this.commercialSlide?.image ?? null;
    const nextImg = slide?.image ?? null;
    if (prevId === nextId && prevImg === nextImg) return;
    this.commercialSlide = slide;
    this.lastDrawKey = '';
    if (this.lastSnapshot) {
      this.drawScoreboard(this.lastSnapshot);
    }
  }

  private drawCommercialInterstitial(
    slide: NonNullable<HypercubeJumbotron['commercialSlide']>,
    snap: LiveMatchSnapshot,
  ): void {
    const ctx = this.screenCtx;
    if (!ctx) return;
    const W = this.screenCanvas.width;
    const H = this.screenCanvas.height;

    ctx.fillStyle = '#060c18';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = slide.accentHex || '#38bdf8';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, W - 20, H - 20);

    // Header bar
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(16, 16, W - 32, 68);
    if (this.emblemImage) {
      drawImagePreserveAspect(ctx, this.emblemImage, 58, 50, 46, 46);
    }
    ctx.fillStyle = slide.accentHex || '#38bdf8';
    ctx.font = '900 24px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      slide.kind === 'jumbotron_shoutout'
        ? 'RPSN FAN WALL · JUMBOTRON SHOUTOUT'
        : 'RPSN OFFICIAL COMMERCIAL PARTNER',
      this.emblemImage ? 94 : 36,
      58,
    );
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 22px Inter, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`THE TESSERACT · S${snap.season} W${snap.week}`, W - 36, 58);

    // Artwork panel on left / center
    if (slide.image) {
      drawImagePreserveAspect(ctx, slide.image, 260, 290, 420, 320);
    }

    // Headline + brand typography on right
    const textX = slide.image ? 510 : W / 2;
    ctx.textAlign = slide.image ? 'left' : 'center';
    ctx.fillStyle = slide.accentHex || '#38bdf8';
    ctx.font = '800 28px Inter, system-ui, sans-serif';
    ctx.fillText(slide.brandName.toUpperCase().slice(0, 26), textX, 200);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 44px Inter, system-ui, sans-serif';
    const headline = slide.headlineText.slice(0, 34);
    ctx.fillText(headline, textX, 275);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 26px Inter, system-ui, sans-serif';
    ctx.fillText(
      (slide.tagline || 'LIVE AT THE TESSERACT · RPSN FANZONE').slice(0, 42),
      textX,
      340,
    );

    ctx.fillStyle = '#64748b';
    ctx.font = '700 18px Inter, system-ui, sans-serif';
    ctx.fillText(
      `SCOREBOARD: RCK ${snap.counts.rock} · PAP ${snap.counts.paper} · SCI ${snap.counts.scissors}`,
      textX,
      430,
    );

    this.screenTexture.needsUpdate = true;
  }

  private drawScoreboard(snap: LiveMatchSnapshot): void {
    const ctx = this.screenCtx;
    if (!ctx) return;

    // Between matches or during From The Stands, display approved Jumbotron shoutouts / sponsor cards
    const allowCommercialSlide =
      this.commercialSlide !== null &&
      snap.phase !== 'live_match' &&
      snap.activeFanEvent?.type !== 'kiss_cam' &&
      !snap.mikeCheck.active &&
      snap.broadcastSegment !== 'referee_review';
    if (allowCommercialSlide && this.commercialSlide) {
      this.drawCommercialInterstitial(this.commercialSlide, snap);
      return;
    }

    const W = this.screenCanvas.width;
    const H = this.screenCanvas.height;

    // Determine special feature mode banner
    const isKissCam = snap.activeFanEvent?.type === 'kiss_cam';
    const isMikeCheck = snap.mikeCheck.active;
    const isVar =
      snap.refereeState.signal === 'var_review' ||
      snap.broadcastSegment === 'referee_review';
    const isHighlights =
      snap.broadcastSegment === 'match_highlights' && snap.matchHighlights.length > 0;
    const isChampionship =
      snap.phase === 'post_match' &&
      snap.lastArchive !== null &&
      snap.lastArchive.week === snap.seasonWeeksTarget &&
      snap.lastArchive.matchInWeek === 3;

    // Background
    ctx.fillStyle = '#060c18';
    ctx.fillRect(0, 0, W, H);

    // Accent border color by mode
    let borderHex = '#38bdf8';
    if (isKissCam) borderHex = '#f472b6';
    else if (isVar) borderHex = '#f59e0b';
    else if (snap.overtimeActive && snap.phase === 'live_match') borderHex = '#ef4444';
    else if (isChampionship) borderHex = '#facc15';
    else if (snap.phase === 'post_match' && snap.lastWinner) {
      borderHex = FACTIONS[snap.lastWinner].primaryHex;
    }

    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, W - 20, H - 20);

    // Top Header Bar with Official Tesseract PNG Emblem
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(16, 16, W - 32, 76);

    if (this.emblemImage) {
      drawImagePreserveAspect(ctx, this.emblemImage, 60, 54, 54, 54);
    }

    ctx.fillStyle = '#38bdf8';
    ctx.font = '900 26px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`THE TESSERACT · RPSN`, this.emblemImage ? 98 : 38, 63);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 24px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      `SEASON ${snap.season} · WEEK ${snap.week} · MATCH ${snap.matchInWeek}`,
      W / 2 + 44,
      63,
    );

    // Match Clock / Phase Pill on right
    const clockText =
      snap.phase === 'live_match'
        ? `${snap.overtimeActive ? 'OT ' : ''}${formatClock(snap.matchClock)}`
        : snap.phase === 'pre_match'
          ? 'PRE-MATCH'
          : 'FINAL';
    ctx.fillStyle = snap.overtimeActive && snap.phase === 'live_match' ? '#ef4444' : '#f8fafc';
    ctx.font = '900 32px Inter, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(clockText, W - 38, 65);

    // Three Faction Scoreboard Tiles (Rock / Paper / Scissors)
    const tileY = 112;
    const tileH = 198;
    const tileGap = 18;
    const tileW = (W - 32 - tileGap * 2 - 24) / 3;
    FACTION_LIST.forEach((f: FactionId, idx: number) => {
      const meta = FACTIONS[f];
      const tx = 28 + idx * (tileW + tileGap);
      const count = snap.counts[f];
      const elims = snap.eliminations[f];

      ctx.fillStyle = '#0d1629';
      ctx.fillRect(tx, tileY, tileW, tileH);

      ctx.fillStyle = meta.primaryHex;
      ctx.fillRect(tx, tileY, tileW, 12);

      ctx.fillStyle = meta.primaryHex;
      ctx.font = '900 28px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(meta.name.toUpperCase(), tx + tileW / 2, tileY + 52);

      ctx.fillStyle = count === 0 && snap.phase === 'live_match' ? '#475569' : '#ffffff';
      ctx.font = '900 92px Inter, system-ui, sans-serif';
      ctx.fillText(String(count), tx + tileW / 2, tileY + 144);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 21px Inter, system-ui, sans-serif';
      ctx.fillText(`${elims} ELIMS`, tx + tileW / 2, tileY + 180);
    });

    // Bottom Feature Banner (Contextual: Kiss Cam / Mike Check / VAR / Highlights / Championship / Live Status)
    const bannerY = 330;
    const bannerH = 156;
    ctx.fillStyle = isKissCam
      ? '#3b0724'
      : isVar
        ? '#3b2504'
        : isChampionship
          ? '#2e2405'
          : '#0d1629';
    ctx.fillRect(28, bannerY, W - 56, bannerH);
    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 4;
    ctx.strokeRect(28, bannerY, W - 56, bannerH);

    let badge = 'LIVE COMPETITION · OFFICIAL RULES v1.1';
    let headline = `${CURRENT_VENUE_NAME.toUpperCase()} · HEXAGONAL ARENA`;
    let sub = snap.overtimeActive
      ? 'OVERTIME CONTRACTION ACTIVE — ZERO SAFE ZONES'
      : '33 ATHLETES · 3 EQUAL SECTORS · ONE SURVIVING FACTION';

    if (isKissCam && snap.activeFanEvent) {
      badge = '♥ THE TESSERACT KISS CAM ♥';
      headline = snap.activeFanEvent.featuredFanNames?.join(' & ') || snap.activeFanEvent.title;
      sub = snap.activeFanEvent.subtitle.slice(0, 74);
    } else if (isMikeCheck) {
      badge = `MIKE CHECK · LIVE FROM THE STANDS`;
      headline = `${snap.mikeCheck.subjectName} (${snap.mikeCheck.subjectRole})`;
      sub = (snap.mikeCheck.stage === 'question' ? snap.mikeCheck.question : snap.mikeCheck.answer).slice(0, 78);
    } else if (isVar) {
      badge = 'THE HAND · OFFICIAL VAR REVIEW';
      headline = snap.refereeState.label;
      sub = (snap.refereeState.varSummary ?? snap.refereeState.detail).slice(0, 78);
    } else if (isChampionship && snap.lastArchive) {
      const winLabel = snap.lastArchive.winner
        ? FACTIONS[snap.lastArchive.winner].teamName.toUpperCase()
        : 'SEASON FINALE DRAW';
      badge = `★ SEASON ${snap.lastArchive.season} CHAMPIONSHIP FINALE ★`;
      headline = winLabel;
      sub = `MVP: ${snap.lastArchive.mvp.name} (${snap.lastArchive.mvp.eliminations}K) · ${CURRENT_VENUE_NAME.toUpperCase()}`;
    } else if (isHighlights) {
      const h = snap.matchHighlights[0];
      badge = `REPLAY HIGHLIGHT · ${h.timeSec.toFixed(1)}s`;
      headline = h.title;
      sub = h.detail.slice(0, 78);
    } else if (snap.phase === 'post_match' && snap.lastArchive) {
      badge = 'FINAL RESULT · THE TESSERACT';
      headline =
        snap.lastArchive.isDraw || !snap.lastArchive.winner
          ? 'OFFICIAL DRAW — NO SINGLE SURVIVOR'
          : `${FACTIONS[snap.lastArchive.winner].teamName.toUpperCase()} VICTORY`;
      sub = `MVP ${snap.lastArchive.mvp.name} (${snap.lastArchive.mvp.eliminations}K) · ${snap.lastArchive.durationSeconds}s`;
    }

    const bannerGraphic = isChampionship && this.logoImage ? this.logoImage : this.emblemImage;
    if (bannerGraphic && !isKissCam && !isMikeCheck) {
      const boxW = isChampionship && this.logoImage ? 136 : 104;
      const boxH = isChampionship && this.logoImage ? 104 : 104;
      drawImagePreserveAspect(
        ctx,
        bannerGraphic,
        106,
        bannerY + bannerH * 0.5,
        boxW,
        boxH,
      );
      drawImagePreserveAspect(
        ctx,
        bannerGraphic,
        W - 106,
        bannerY + bannerH * 0.5,
        boxW,
        boxH,
      );
    }

    ctx.fillStyle = borderHex;
    ctx.font = '900 24px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(badge, W / 2, bannerY + 42);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 38px Inter, system-ui, sans-serif';
    ctx.fillText(headline.slice(0, 44), W / 2, bannerY + 94);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 22px Inter, system-ui, sans-serif';
    ctx.fillText(sub, W / 2, bannerY + 134);

    this.screenTexture.needsUpdate = true;
  }

  public dispose(): void {
    this.screenTexture.dispose();
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
  }
}
