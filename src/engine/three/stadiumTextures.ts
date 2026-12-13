import * as THREE from 'three';
import { BroadcastPhase, FactionId } from '../../types/league';
import { FACTIONS } from '../simulation/leagueData';

export function createTurfTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  // Rich championship stadium mowed turf stripes
  const stripeCount = 16;
  const stripeW = canvas.width / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#184a2c' : '#1d5634';
    ctx.fillRect(i * stripeW, 0, stripeW + 1, canvas.height);
  }

  // Subtle organic turf grain
  for (let i = 0; i < 9000; i++) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    ctx.fillStyle =
      Math.random() > 0.5
        ? 'rgba(255, 255, 255, 0.035)'
        : 'rgba(0, 0, 0, 0.05)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Crisp white pitch boundary & tactical grid lines
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.85)';
  ctx.lineWidth = 5;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);

  // Subtle midfield divisions
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.25)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, 28);
  ctx.lineTo(canvas.width / 2, canvas.height - 28);
  ctx.moveTo(28, canvas.height / 2);
  ctx.lineTo(canvas.width - 28, canvas.height / 2);
  ctx.stroke();

  // Center Eternal League Arena Ring
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(canvas.width / 2, canvas.height / 2, 132, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.22)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(canvas.width / 2, canvas.height / 2, 235, 0, Math.PI * 2);
  ctx.stroke();

  // Triad center emblem (Rock / Paper / Scissors colored arcs)
  const arcColors = ['#F59E0B', '#38BDF8', '#F43F5E'];
  arcColors.forEach((col, i) => {
    const start = (i * Math.PI * 2) / 3 - Math.PI / 2;
    const end = start + (Math.PI * 2) / 3 - 0.18;
    ctx.strokeStyle = col;
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(canvas.width / 2, canvas.height / 2, 92, start, end);
    ctx.stroke();
  });

  // Three Faction Starting Zone Rings
  const zones: Array<{ x: number; y: number; color: string }> = [
    { x: canvas.width * 0.2, y: canvas.height * 0.75, color: 'rgba(245, 158, 11, 0.45)' }, // Rock
    { x: canvas.width * 0.8, y: canvas.height * 0.75, color: 'rgba(56, 189, 248, 0.45)' }, // Paper
    { x: canvas.width * 0.5, y: canvas.height * 0.18, color: 'rgba(244, 63, 94, 0.45)' },  // Scissors
  ];
  zones.forEach((z) => {
    ctx.strokeStyle = z.color;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(z.x, z.y, 76, 0, Math.PI * 2);
    ctx.stroke();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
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

export class DynamicRibbonBoard {
  public canvas: HTMLCanvasElement;
  public ctx: CanvasRenderingContext2D;
  public texture: THREE.CanvasTexture;
  private lastSignature = '';

  constructor(maxAnisotropy: number) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.repeat.set(4, 1);
    this.texture.anisotropy = maxAnisotropy;
    this.update(1, 1, 'pre_match', { rock: 11, paper: 11, scissors: 11 }, null);
  }

  public update(
    season: number,
    week: number,
    phase: BroadcastPhase,
    counts: Record<FactionId, number>,
    winner: FactionId | null,
    isDraw = false,
  ): void {
    const sig = `${season}_${week}_${phase}_${counts.rock}_${counts.paper}_${counts.scissors}_${winner}_${isDraw}`;
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const { ctx, canvas } = this;
    ctx.fillStyle = '#090e1a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Top & bottom glowing trim
    const accent = isDraw
      ? '#94A3B8'
      : winner
        ? FACTIONS[winner].primaryHex
        : '#38BDF8';
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, canvas.width, 8);
    ctx.fillRect(0, canvas.height - 8, canvas.width, 8);

    ctx.font = '700 44px "Barlow Condensed", sans-serif';
    ctx.textBaseline = 'middle';

    if (phase === 'post_match' && (isDraw || winner === null)) {
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText('OFFICIAL DRAW · POINTS SPLIT', 28, 66);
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
      ctx.fillText(`SEASON ${season} WEEK ${week} FINAL`, 590, 66);
    } else {
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText(`RPS WARS · S${season} W${week}`, 24, 66);

      // Faction live counts
      ctx.fillStyle = FACTIONS.rock.primaryHex;
      ctx.fillText(`RCK ${counts.rock}`, 420, 66);
      ctx.fillStyle = FACTIONS.paper.primaryHex;
      ctx.fillText(`PAP ${counts.paper}`, 620, 66);
      ctx.fillStyle = FACTIONS.scissors.primaryHex;
      ctx.fillText(`SCI ${counts.scissors}`, 820, 66);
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
  ctx.font = '800 50px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ESN · ETERNAL LEAGUE', 256, 66);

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
