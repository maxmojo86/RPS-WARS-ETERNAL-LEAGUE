import * as THREE from 'three';
import { BroadcastPhase, FactionId } from '../../types/league';
import {
  FACTION_SECTORS,
  getHexVertices,
  HEX_CIRCUMRADIUS,
  HEX_VERTICES,
  SECTOR_DIVIDER_VERTEX_INDICES,
  SPAWN_ANCHOR_DIST,
} from '../simulation/arenaGeometry';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';

/** Half-extent (meters) mapped onto [0, 1] UV range of the hexagonal turf canvas. */
export const TURF_UV_HALF_EXTENT = HEX_CIRCUMRADIUS * 1.03;

/** Official stadium emblem asset path for THE TESSERACT (transparent PNG). */
export const TESSERACT_EMBLEM_URL = '/assets/tesseract-emblem.png';

/** Official stadium logo asset path for THE TESSERACT (2000x1520 transparent PNG). */
export const TESSERACT_LOGO_URL = '/assets/tesseract-logo.png';
export const TESSERACT_LOGO_ASPECT = 2000 / 1520;

function loadTransparentPngTexture(
  url: string,
  maxAnisotropy: number,
  onLoad?: (texture: THREE.Texture, image: HTMLImageElement) => void,
): THREE.Texture | null {
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  const loader = new THREE.TextureLoader();
  const texture = loader.load(url, (loadedTex) => {
    loadedTex.colorSpace = THREE.SRGBColorSpace;
    loadedTex.anisotropy = Math.min(maxAnisotropy, 8);
    loadedTex.needsUpdate = true;
    const img = loadedTex.image as HTMLImageElement | undefined;
    if (img && onLoad) {
      onLoad(loadedTex, img);
    }
  });
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(maxAnisotropy, 8);
  return texture;
}

/**
 * Loads the official transparent PNG emblem using Three.js TextureLoader.
 * Safe in headless/Node environments where DOM Image is unavailable.
 */
export function loadTesseractEmblemTexture(
  maxAnisotropy: number,
  onLoad?: (texture: THREE.Texture, image: HTMLImageElement) => void,
): THREE.Texture | null {
  return loadTransparentPngTexture(TESSERACT_EMBLEM_URL, maxAnisotropy, onLoad);
}

/**
 * Loads the official transparent PNG stadium logo using Three.js TextureLoader.
 * Safe in headless/Node environments where DOM Image is unavailable.
 */
export function loadTesseractLogoTexture(
  maxAnisotropy: number,
  onLoad?: (texture: THREE.Texture, image: HTMLImageElement) => void,
): THREE.Texture | null {
  return loadTransparentPngTexture(TESSERACT_LOGO_URL, maxAnisotropy, onLoad);
}

/**
 * Helper to draw an image centered inside a square/rectangular bounding box
 * while strictly preserving its natural aspect ratio and alpha transparency.
 */
export function drawImagePreserveAspect(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number },
  centerX: number,
  centerY: number,
  maxWidth: number,
  maxHeight: number,
): void {
  const natW = Number(img.naturalWidth || img.width || 1);
  const natH = Number(img.naturalHeight || img.height || 1);
  if (natW <= 0 || natH <= 0) return;
  const scale = Math.min(maxWidth / natW, maxHeight / natH);
  const drawW = natW * scale;
  const drawH = natH * scale;
  ctx.drawImage(img, centerX - drawW * 0.5, centerY - drawH * 0.5, drawW, drawH);
}

function drawHexPath(
  ctx: CanvasRenderingContext2D,
  circumradius: number,
  toCanvas: (wx: number, wz: number) => { x: number; y: number },
): void {
  const verts = getHexVertices(circumradius);
  ctx.beginPath();
  verts.forEach((v, i) => {
    const p = toCanvas(v.x, v.z);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
}

function drawFactionEmblem(
  ctx: CanvasRenderingContext2D,
  faction: FactionId,
  scalePx: number,
  accentHex: string,
): void {
  ctx.save();

  // Subtle dark-turf circular emblem backing plate
  ctx.fillStyle = 'rgba(10, 22, 17, 0.42)';
  ctx.beginPath();
  ctx.arc(0, 0, scalePx * 1.05, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.52)';
  ctx.lineWidth = Math.max(2, scalePx * 0.08);
  ctx.beginPath();
  ctx.arc(0, 0, scalePx * 1.05, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = Math.max(2.5, scalePx * 0.11);
  ctx.beginPath();
  ctx.arc(0, 0, scalePx * 0.88, 0, Math.PI * 2);
  ctx.stroke();

  if (faction === 'rock') {
    // Faceted monolith / hexagonal boulder shield
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 3;
      const r = scalePx * 0.56;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.88)';
    ctx.lineWidth = Math.max(2, scalePx * 0.08);
    ctx.stroke();

    // Inner facet lines
    ctx.beginPath();
    ctx.moveTo(0, -scalePx * 0.56);
    ctx.lineTo(0, scalePx * 0.12);
    ctx.lineTo(-scalePx * 0.48, scalePx * 0.28);
    ctx.moveTo(0, scalePx * 0.12);
    ctx.lineTo(scalePx * 0.48, scalePx * 0.28);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.48)';
    ctx.lineWidth = Math.max(1.5, scalePx * 0.055);
    ctx.stroke();
  } else if (faction === 'paper') {
    // Crisp layered geometric sheet emblem
    const w = scalePx * 0.68;
    const h = scalePx * 0.84;
    ctx.fillStyle = 'rgba(248, 250, 252, 0.22)';
    ctx.fillRect(-w * 0.42, -h * 0.42, w, h);

    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.moveTo(-w * 0.5, -h * 0.5);
    ctx.lineTo(w * 0.18, -h * 0.5);
    ctx.lineTo(w * 0.5, -h * 0.18);
    ctx.lineTo(w * 0.5, h * 0.5);
    ctx.lineTo(-w * 0.5, h * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.9)';
    ctx.lineWidth = Math.max(2, scalePx * 0.075);
    ctx.stroke();

    // Folded corner & crisp line marks
    ctx.beginPath();
    ctx.moveTo(w * 0.18, -h * 0.5);
    ctx.lineTo(w * 0.18, -h * 0.18);
    ctx.lineTo(w * 0.5, -h * 0.18);
    ctx.stroke();
  } else {
    // Crossed twin-blade emblem
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
    ctx.lineWidth = Math.max(3, scalePx * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-scalePx * 0.46, -scalePx * 0.44);
    ctx.lineTo(scalePx * 0.44, scalePx * 0.36);
    ctx.moveTo(scalePx * 0.46, -scalePx * 0.44);
    ctx.lineTo(-scalePx * 0.44, scalePx * 0.36);
    ctx.stroke();

    // Accent rings at blade handles
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = Math.max(2.5, scalePx * 0.1);
    ctx.beginPath();
    ctx.arc(-scalePx * 0.34, scalePx * 0.42, scalePx * 0.16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(scalePx * 0.34, scalePx * 0.42, scalePx * 0.16, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

export interface TurfTextureHandle {
  texture: THREE.CanvasTexture;
  applyCenterEmblem: (img: HTMLImageElement) => void;
}

export function createTurfTexture(maxAnisotropy: number): TurfTextureHandle {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const worldToPx = size / (TURF_UV_HALF_EXTENT * 2);
  const toCanvas = (wx: number, wz: number) => ({
    x: (wx + TURF_UV_HALF_EXTENT) * worldToPx,
    y: (wz + TURF_UV_HALF_EXTENT) * worldToPx,
  });
  const center = toCanvas(0, 0);

  // Base deep stadium turf fill outside hexagon border bleed
  ctx.fillStyle = '#153f25';
  ctx.fillRect(0, 0, size, size);

  // Clip interior turf styling cleanly to the exact hexagonal pitch perimeter
  ctx.save();
  drawHexPath(ctx, HEX_CIRCUMRADIUS, toCanvas);
  ctx.clip();

  // 1. Subtle alternating turf mowing stripes (professional stadium grass bands)
  const bandWidthMeters = 3.2;
  const bandPx = bandWidthMeters * worldToPx;
  const bandCount = Math.ceil(size / bandPx) + 2;
  for (let i = 0; i < bandCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#184b2c' : '#1d5634';
    ctx.fillRect(0, i * bandPx, size, bandPx + 1);
  }

  // Subtle diagonal cross-mow sheen for three-way broadcast depth
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(Math.PI / 6);
  const crossPx = bandPx * 1.5;
  for (let y = -size; y < size; y += crossPx * 2) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.022)';
    ctx.fillRect(-size, y, size * 2, crossPx);
  }
  ctx.restore();

  // Fine organic turf micro-grain (deterministic LCG for crisp repeatable look)
  let rng = 13374209;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  for (let i = 0; i < 16000; i++) {
    const gx = nextRand() * size;
    const gy = nextRand() * size;
    ctx.fillStyle =
      nextRand() > 0.5
        ? 'rgba(255, 255, 255, 0.03)'
        : 'rgba(0, 0, 0, 0.045)';
    ctx.fillRect(gx, gy, 2.2, 2.2);
  }

  // 2. Subtle restrained 120-degree faction territory washes (outer zone only)
  for (const faction of FACTION_LIST) {
    const sec = FACTION_SECTORS[faction];
    const [eA, eB] = sec.edgeIndices;
    const vStart = HEX_VERTICES[eA];
    const vApex = HEX_VERTICES[sec.apexVertexIndex];
    const vEnd = HEX_VERTICES[(eB + 1) % 6];

    const p0 = center;
    const p1 = toCanvas(vStart.x, vStart.z);
    const p2 = toCanvas(vApex.x, vApex.z);
    const p3 = toCanvas(vEnd.x, vEnd.z);

    const grad = ctx.createRadialGradient(
      center.x,
      center.y,
      5.5 * worldToPx,
      center.x,
      center.y,
      HEX_CIRCUMRADIUS * worldToPx,
    );
    const rgb =
      faction === 'rock'
        ? '100, 116, 139' // Slate grey
        : faction === 'paper'
          ? '37, 99, 235' // Stadium blue
          : '220, 38, 38'; // Stadium red
    grad.addColorStop(0, `rgba(${rgb}, 0.0)`);
    grad.addColorStop(0.55, `rgba(${rgb}, 0.035)`);
    grad.addColorStop(1, `rgba(${rgb}, 0.13)`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    ctx.fill();

    // Restrained accent touchline inside the white perimeter along each faction's 2 edges
    ctx.strokeStyle = `rgba(${rgb}, 0.62)`;
    ctx.lineWidth = 0.34 * worldToPx;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    const insetScale = (HEX_CIRCUMRADIUS - 0.62) / HEX_CIRCUMRADIUS;
    const ip1 = toCanvas(vStart.x * insetScale, vStart.z * insetScale);
    const ip2 = toCanvas(vApex.x * insetScale, vApex.z * insetScale);
    const ip3 = toCanvas(vEnd.x * insetScale, vEnd.z * insetScale);
    ctx.beginPath();
    ctx.moveTo(ip1.x, ip1.y);
    ctx.lineTo(ip2.x, ip2.y);
    ctx.lineTo(ip3.x, ip3.y);
    ctx.stroke();
  }

  // 3. Threefold-Symmetric Projected Hypercube (Tesseract) Geometric Field Markings
  ctx.save();
  // Outer projected hypercube nested hexagon ring
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.34)';
  ctx.lineWidth = 0.17 * worldToPx;
  ctx.setLineDash([]);
  drawHexPath(ctx, HEX_CIRCUMRADIUS * 0.76, toCanvas);
  ctx.stroke();

  // Inner projected cube ring
  ctx.strokeStyle = 'rgba(224, 242, 254, 0.42)';
  ctx.lineWidth = 0.18 * worldToPx;
  drawHexPath(ctx, HEX_CIRCUMRADIUS * 0.44, toCanvas);
  ctx.stroke();

  // Connecting diagonal projection lines linking outer hex vertices to inner hex ring
  // (reproduces an isometric projected 4D hypercube in exact 3-fold symmetry)
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.30)';
  ctx.lineWidth = 0.14 * worldToPx;
  for (let k = 0; k < 6; k++) {
    const vOuter = HEX_VERTICES[k];
    const pOut = toCanvas(vOuter.x * 0.76, vOuter.z * 0.76);
    const pIn = toCanvas(vOuter.x * 0.44, vOuter.z * 0.44);
    ctx.beginPath();
    ctx.moveTo(pOut.x, pOut.y);
    ctx.lineTo(pIn.x, pIn.y);
    ctx.stroke();
  }

  // Inscribed threefold hypercube projection chords connecting alternating outer vertices (0-2-4 and 1-3-5)
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.16)';
  ctx.lineWidth = 0.12 * worldToPx;
  ctx.setLineDash([0.7 * worldToPx, 0.55 * worldToPx]);
  for (const offset of [0, 1]) {
    ctx.beginPath();
    for (let step = 0; step <= 3; step++) {
      const v = HEX_VERTICES[(offset + step * 2) % 6];
      const pt = toCanvas(v.x * 0.76, v.z * 0.76);
      if (step === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // 4. Three radial sector dividing lines (center circle -> vertices 1, 3, 5)
  //    plus three subtle radial hypercube spine lines (center circle -> apex vertices 0, 2, 4)
  const centerCircleR = 4.65;
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.80)';
  ctx.lineWidth = 0.21 * worldToPx;
  for (const vIdx of SECTOR_DIVIDER_VERTEX_INDICES) {
    const v = HEX_VERTICES[vIdx];
    const len = Math.hypot(v.x, v.z) || 1;
    const startX = (v.x / len) * centerCircleR;
    const startZ = (v.z / len) * centerCircleR;
    const pStart = toCanvas(startX, startZ);
    const pEnd = toCanvas(v.x, v.z);
    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);
    ctx.lineTo(pEnd.x, pEnd.y);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(224, 242, 254, 0.24)';
  ctx.lineWidth = 0.13 * worldToPx;
  for (const vIdx of [0, 2, 4]) {
    const v = HEX_VERTICES[vIdx];
    const len = Math.hypot(v.x, v.z) || 1;
    const pStart = toCanvas((v.x / len) * centerCircleR, (v.z / len) * centerCircleR);
    const pEnd = toCanvas(v.x * 0.44, v.z * 0.44);
    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);
    ctx.lineTo(pEnd.x, pEnd.y);
    ctx.stroke();
  }

  // 5. Three identical rotated formation boxes + home sector faction emblems
  for (const faction of FACTION_LIST) {
    const sec = FACTION_SECTORS[faction];
    const anchorPx = toCanvas(sec.anchor.x, sec.anchor.z);
    const boxW = 9.4 * worldToPx;
    const boxD = 6.6 * worldToPx;

    // Rotation in canvas 2D so local +Y aligns with outwardDir (away from center)
    // and local -Y aligns with forward (toward center)
    const canvasRot = sec.centerAngle - Math.PI / 2;

    ctx.save();
    ctx.translate(anchorPx.x, anchorPx.y);
    ctx.rotate(canvasRot);

    // Subtle interior fill inside formation box
    ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
    ctx.fillRect(-boxW / 2, -boxD / 2, boxW, boxD);

    // Crisp white formation box outline
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
    ctx.lineWidth = 0.17 * worldToPx;
    ctx.strokeRect(-boxW / 2, -boxD / 2, boxW, boxD);

    // Subtle midline tick & front tactical arc on formation box
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.32)';
    ctx.lineWidth = 0.12 * worldToPx;
    ctx.beginPath();
    ctx.moveTo(-boxW * 0.22, -boxD / 2);
    ctx.lineTo(-boxW * 0.22, -boxD / 2 + 0.55 * worldToPx);
    ctx.moveTo(boxW * 0.22, -boxD / 2);
    ctx.lineTo(boxW * 0.22, -boxD / 2 + 0.55 * worldToPx);
    ctx.stroke();

    // Subtle restrained faction accent bar along back baseline of formation box
    ctx.fillStyle = sec.turfAccentHex;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(-boxW * 0.35, boxD / 2 - 0.28 * worldToPx, boxW * 0.7, 0.28 * worldToPx);
    ctx.globalAlpha = 1;
    ctx.restore();

    // Small faction emblem placed identically in each home sector at 22.1m from center
    const emblemDist = SPAWN_ANCHOR_DIST + 5.7;
    const emblemPos = toCanvas(
      sec.outwardDir.x * emblemDist,
      sec.outwardDir.z * emblemDist,
    );
    ctx.save();
    ctx.translate(emblemPos.x, emblemPos.y);
    ctx.rotate(canvasRot + Math.PI);
    drawFactionEmblem(ctx, faction, 1.55 * worldToPx, sec.turfAccentHex);
    ctx.restore();
  }

  // 6. Central circle, tactical inner ring, RPS WARS center pitch logo & center spot
  const circleRpx = centerCircleR * worldToPx;

  // Clean subtle shaded circle interior for broadcast contrast
  ctx.fillStyle = 'rgba(13, 35, 22, 0.42)';
  ctx.beginPath();
  ctx.arc(center.x, center.y, circleRpx, 0, Math.PI * 2);
  ctx.fill();

  // Three restrained faction collar arcs inside center circle (aligned to each 120-deg sector!)
  for (const faction of FACTION_LIST) {
    const sec = FACTION_SECTORS[faction];
    ctx.strokeStyle = sec.turfAccentHex;
    ctx.lineWidth = 0.36 * worldToPx;
    ctx.beginPath();
    ctx.arc(
      center.x,
      center.y,
      (centerCircleR - 0.55) * worldToPx,
      sec.startAngle + 0.08,
      sec.endAngle - 0.08,
    );
    ctx.stroke();
  }

  // Thick white outer center circle
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.88)';
  ctx.lineWidth = 0.24 * worldToPx;
  ctx.beginPath();
  ctx.arc(center.x, center.y, circleRpx, 0, Math.PI * 2);
  ctx.stroke();

  // Inner concentric logo ring
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.36)';
  ctx.lineWidth = 0.12 * worldToPx;
  ctx.beginPath();
  ctx.arc(center.x, center.y, (centerCircleR - 1.05) * worldToPx, 0, Math.PI * 2);
  ctx.stroke();

  // Center circle remains clean so the official Tesseract PNG emblem sits crisply at pitch center
  ctx.restore(); // End interior hexagon clip

  // 7. Thick white hexagonal perimeter boundary line
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.95)';
  ctx.lineWidth = 0.42 * worldToPx;
  ctx.lineJoin = 'miter';
  drawHexPath(ctx, HEX_CIRCUMRADIUS - 0.18, toCanvas);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;

  const applyCenterEmblem = (img: HTMLImageElement): void => {
    const emblemSpanPx = 6.25 * worldToPx;
    ctx.save();
    ctx.globalAlpha = 0.94;
    drawImagePreserveAspect(ctx, img, center.x, center.y, emblemSpanPx, emblemSpanPx);
    ctx.restore();
    tex.needsUpdate = true;
  };

  return { texture: tex, applyCenterEmblem };
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.32)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export interface RibbonSponsorSlide {
  campaignId: string;
  brandName: string;
  headlineText: string;
  accentHex: string;
}

export class DynamicRibbonBoard {
  public canvas: HTMLCanvasElement;
  public ctx: CanvasRenderingContext2D;
  public texture: THREE.CanvasTexture;
  private lastSignature = '';
  private sponsors: RibbonSponsorSlide[] = [];
  private activeSponsorIdx = -1;

  constructor(maxAnisotropy: number) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.repeat.set(2, 1);
    this.texture.anisotropy = maxAnisotropy;
    this.update(1, 1, 'pre_match', { rock: 11, paper: 11, scissors: 11 }, null);
  }

  public setSponsorMessages(slides: RibbonSponsorSlide[]): void {
    this.sponsors = slides;
    if (slides.length === 0) {
      this.activeSponsorIdx = -1;
    }
    this.lastSignature = '';
  }

  public setActiveSponsorSlot(elapsedSec: number): RibbonSponsorSlide | null {
    if (this.sponsors.length === 0) {
      this.activeSponsorIdx = -1;
      return null;
    }
    // Alternate between live stadium telemetry (slot 0) and approved pitchside LED sponsors every 9 seconds
    const cycleSlots = this.sponsors.length + 1;
    const slot = Math.floor(elapsedSec / 9) % cycleSlots;
    this.activeSponsorIdx = slot === 0 ? -1 : slot - 1;
    return this.activeSponsorIdx >= 0 ? this.sponsors[this.activeSponsorIdx] : null;
  }

  public update(
    season: number,
    week: number,
    phase: BroadcastPhase,
    counts: Record<FactionId, number>,
    winner: FactionId | null,
    isDraw = false,
  ): void {
    const sponsor =
      this.activeSponsorIdx >= 0 && this.activeSponsorIdx < this.sponsors.length
        ? this.sponsors[this.activeSponsorIdx]
        : null;
    const sig = `${season}_${week}_${phase}_${counts.rock}_${counts.paper}_${counts.scissors}_${winner}_${isDraw}_${sponsor?.campaignId ?? 'none'}`;
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const { ctx, canvas } = this;
    ctx.fillStyle = '#090e1a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Top & bottom glowing trim
    const accent = sponsor
      ? sponsor.accentHex
      : isDraw
        ? '#94A3B8'
        : winner
          ? FACTIONS[winner].primaryHex
          : '#38BDF8';
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, canvas.width, 8);
    ctx.fillRect(0, canvas.height - 8, canvas.width, 8);

    ctx.font = '700 44px "Barlow Condensed", sans-serif';
    ctx.textBaseline = 'middle';

    if (sponsor) {
      ctx.fillStyle = sponsor.accentHex;
      ctx.fillText(sponsor.brandName.toUpperCase().slice(0, 24), 28, 66);
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '600 32px "Barlow Condensed", sans-serif';
      ctx.fillText(sponsor.headlineText.toUpperCase().slice(0, 38), 420, 66);
    } else if (phase === 'post_match' && (isDraw || winner === null)) {
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText('THE TESSERACT · OFFICIAL DRAW', 28, 66);
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(`SEASON ${season} WEEK ${week} FINAL`, 590, 66);
    } else if (phase === 'post_match' && winner) {
      ctx.fillStyle = FACTIONS[winner].primaryHex;
      ctx.fillText(
        `VICTORY · ${FACTIONS[winner].teamName.toUpperCase()}`,
        28,
        66,
      );
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(`THE TESSERACT · S${season} W${week}`, 590, 66);
    } else {
      ctx.fillStyle = '#38BDF8';
      ctx.fillText(`THE TESSERACT · S${season} W${week}`, 24, 66);

      // Faction live counts
      ctx.fillStyle = FACTIONS.rock.primaryHex;
      ctx.fillText(`RCK ${counts.rock}`, 460, 66);
      ctx.fillStyle = FACTIONS.paper.primaryHex;
      ctx.fillText(`PAP ${counts.paper}`, 650, 66);
      ctx.fillStyle = FACTIONS.scissors.primaryHex;
      ctx.fillText(`SCI ${counts.scissors}`, 835, 66);
    }

    this.texture.needsUpdate = true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}

export function createDeskLogoTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0d1526';
  ctx.fillRect(0, 0, 512, 128);

  const grad = ctx.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, '#F59E0B');
  grad.addColorStop(0.5, '#38BDF8');
  grad.addColorStop(1, '#F43F5E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 10);
  ctx.fillRect(0, 118, 512, 10);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '800 48px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('RPSN · THE TESSERACT', 256, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

const jerseyCache = new Map<string, THREE.CanvasTexture>();

export function getJerseyBadgeTexture(
  faction: FactionId,
  number: number,
): THREE.CanvasTexture {
  const key = `${faction}_${number}`;
  const cached = jerseyCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  const meta = FACTIONS[faction];
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 128, 128);

  ctx.strokeStyle = meta.primaryHex;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 112, 112);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '800 66px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), 64, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  jerseyCache.set(key, tex);
  return tex;
}

export function disposeJerseyCache(): void {
  jerseyCache.forEach((t) => t.dispose());
  jerseyCache.clear();
}
