import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RotateCw } from 'lucide-react';
import type { FactionId } from '../types/league';
import { JERSEY_SLOTS, type JerseySlot } from '../shared/fanzoneTypes';
import { AthleteModelFactory, type AthleteRig } from '../engine/three/athleteModels';
import { FACTIONS } from '../engine/simulation/leagueData';

interface JerseyPreview3DProps {
  faction: FactionId;
  jerseyNumber: number;
  athleteName?: string;
  activeSlot: JerseySlot;
  logoUrl: string | null;
  existingSlotUrls?: Partial<Record<JerseySlot, string>>;
  onSelectSlot?: (slot: JerseySlot) => void;
  className?: string;
}

const SLOT_CAMERA_PRESETS: Record<
  JerseySlot,
  { yaw: number; pitch: number; dist: number; targetY: number }
> = {
  jersey_front: { yaw: 0.0, pitch: 0.12, dist: 2.85, targetY: 1.18 },
  jersey_back: { yaw: Math.PI, pitch: 0.14, dist: 2.85, targetY: 1.18 },
  left_sleeve: { yaw: -Math.PI / 2, pitch: 0.14, dist: 2.55, targetY: 1.25 },
  right_sleeve: { yaw: Math.PI / 2, pitch: 0.14, dist: 2.55, targetY: 1.25 },
  shorts: { yaw: 0.42, pitch: -0.04, dist: 2.35, targetY: 0.68 },
};

function makeShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
    grad.addColorStop(0, 'rgba(2, 6, 23, 0.72)');
    grad.addColorStop(0.55, 'rgba(2, 6, 23, 0.28)');
    grad.addColorStop(1, 'rgba(2, 6, 23, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function JerseyPreview3D({
  faction,
  jerseyNumber,
  athleteName,
  activeSlot,
  logoUrl,
  existingSlotUrls,
  onSelectSlot,
  className = '',
}: JerseyPreview3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [autoSpin, setAutoSpin] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);

  const factoryRef = useRef<AthleteModelFactory | null>(null);
  const rigRef = useRef<AthleteRig | null>(null);
  const rigContainerRef = useRef<THREE.Group | null>(null);
  const texturesRef = useRef<Map<string, { tex: THREE.Texture; aspect: number }>>(new Map());

  const targetOrbitRef = useRef({ ...SLOT_CAMERA_PRESETS[activeSlot] });
  const currentOrbitRef = useRef({ ...SLOT_CAMERA_PRESETS[activeSlot] });
  const autoSpinRef = useRef(autoSpin);
  autoSpinRef.current = autoSpin;

  // Snap camera smoothly when selected slot changes
  useEffect(() => {
    targetOrbitRef.current = { ...SLOT_CAMERA_PRESETS[activeSlot] };
  }, [activeSlot]);

  // Initialize Three.js scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('3D WebGL preview is unavailable in this browser context.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(container.clientWidth || 380, container.clientHeight || 360);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      36,
      (container.clientWidth || 380) / Math.max(1, container.clientHeight || 360),
      0.1,
      40,
    );

    // Architectural studio lighting
    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x0f172a, 0.9);
    const key = new THREE.DirectionalLight(0xffffff, 1.85);
    key.position.set(2.8, 4.2, 3.6);
    const rim = new THREE.DirectionalLight(0x38bdf8, 1.1);
    rim.position.set(-3.2, 2.4, -2.8);
    scene.add(hemi, key, rim);

    // Subtle hexagonal studio plinth matching The Tesseract
    const plinthGroup = new THREE.Group();
    const plinthGeo = new THREE.CylinderGeometry(1.12, 1.24, 0.12, 6);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.38,
      metalness: 0.78,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = -0.06;
    plinthGroup.add(plinth);

    const ringGeo = new THREE.RingGeometry(0.95, 1.03, 6);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.008;
    plinthGroup.add(ring);
    scene.add(plinthGroup);

    const rigContainer = new THREE.Group();
    scene.add(rigContainer);
    rigContainerRef.current = rigContainer;

    const shadowTex = makeShadowTexture();
    const factory = new AthleteModelFactory(shadowTex);
    factoryRef.current = factory;

    // Pointer drag orbit
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      setAutoSpin(false);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      targetOrbitRef.current.yaw -= dx * 0.011;
      targetOrbitRef.current.pitch = Math.max(
        -0.3,
        Math.min(0.65, targetOrbitRef.current.pitch + dy * 0.008),
      );
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const dom = renderer.domElement;
    dom.style.touchAction = 'none';
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    let rafId = 0;
    let lastTime = performance.now();
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      if (autoSpinRef.current && !dragging) {
        targetOrbitRef.current.yaw += dt * 0.55;
      }

      const cur = currentOrbitRef.current;
      const tgt = targetOrbitRef.current;
      const alpha = Math.min(1, dt * 7.5);
      // Shortest angular interpolation
      let dyaw = tgt.yaw - cur.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      cur.yaw += dyaw * alpha;
      cur.pitch += (tgt.pitch - cur.pitch) * alpha;
      cur.dist += (tgt.dist - cur.dist) * alpha;
      cur.targetY += (tgt.targetY - cur.targetY) * alpha;

      // Subtle idle breathing on athlete body
      if (rigRef.current) {
        rigRef.current.bodyGroup.position.y = Math.sin(now * 0.0022) * 0.018;
      }

      const cosP = Math.cos(cur.pitch);
      camera.position.set(
        Math.sin(cur.yaw) * cur.dist * cosP,
        cur.targetY + Math.sin(cur.pitch) * cur.dist,
        Math.cos(cur.yaw) * cur.dist * cosP,
      );
      camera.lookAt(0, cur.targetY, 0);
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      texturesRef.current.forEach((entry) => entry.tex.dispose());
      texturesRef.current.clear();
      factory.dispose();
      shadowTex.dispose();
      plinthGeo.dispose();
      plinthMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      envRT.dispose();
      renderer.dispose();
      factoryRef.current = null;
      rigRef.current = null;
      rigContainerRef.current = null;
    };
  }, []);

  // Rebuild athlete rig when faction or jerseyNumber changes
  useEffect(() => {
    const factory = factoryRef.current;
    const container = rigContainerRef.current;
    if (!factory || !container) return;

    if (rigRef.current) {
      container.remove(rigRef.current.root);
      rigRef.current = null;
    }

    const rig = factory.createAthleteRig(faction, jerseyNumber, false);
    rig.leftArm.rotation.x = -0.18;
    rig.rightArm.rotation.x = -0.18;
    container.add(rig.root);
    rigRef.current = rig;
  }, [faction, jerseyNumber]);

  // Apply sponsor textures (both existing approved slots and the active draft upload)
  useEffect(() => {
    const factory = factoryRef.current;
    const rig = rigRef.current;
    if (!factory || !rig) return;

    let cancelled = false;
    const loader = new THREE.TextureLoader();

    const applyUrlToSlot = (slot: JerseySlot, url: string | null) => {
      if (!url) {
        factory.applySponsorTexture(rig, slot, null, null, 2.0);
        return;
      }
      const cached = texturesRef.current.get(url);
      if (cached) {
        factory.applySponsorTexture(rig, slot, cached.tex, url, cached.aspect);
        return;
      }
      loader.load(
        url,
        (tex) => {
          if (cancelled) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          const img = tex.image as { width?: number; height?: number } | undefined;
          const aspect =
            img && img.width && img.height ? img.width / Math.max(1, img.height) : 2.0;
          texturesRef.current.set(url, { tex, aspect });
          if (rigRef.current && factoryRef.current) {
            factoryRef.current.applySponsorTexture(rigRef.current, slot, tex, url, aspect);
          }
        },
        undefined,
        () => {
          // ignore broken URL silently
        },
      );
    };

    for (const slotMeta of JERSEY_SLOTS) {
      const slot = slotMeta.id;
      const desiredUrl =
        slot === activeSlot
          ? logoUrl ?? existingSlotUrls?.[slot] ?? null
          : existingSlotUrls?.[slot] ?? null;
      applyUrlToSlot(slot, desiredUrl);
    }

    return () => {
      cancelled = true;
    };
  }, [faction, jerseyNumber, activeSlot, logoUrl, existingSlotUrls]);

  const factionMeta = FACTIONS[faction];

  return (
    <div
      className={`relative rounded-xl border border-slate-800 bg-gradient-to-b from-[#0c1322] via-[#090f1c] to-[#060a12] overflow-hidden ${className}`}
    >
      {/* Top overlay bar */}
      <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between pointer-events-none">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-slate-400">
            Live 3D Kit Preview · Drag to Orbit
          </div>
          <div className="font-display text-sm font-extrabold tracking-wide text-white flex items-center gap-2">
            <span style={{ color: factionMeta.primaryHex }}>#{jerseyNumber}</span>
            <span>{athleteName ?? factionMeta.teamName}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setAutoSpin((v) => !v)}
          className={`pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
            autoSpin
              ? 'bg-sky-500 text-slate-950 border-sky-400'
              : 'bg-slate-900/85 text-slate-200 border-slate-700 hover:border-slate-500'
          }`}
        >
          <RotateCw className={`w-3 h-3 ${autoSpin ? 'animate-spin' : ''}`} />
          <span>360°</span>
        </button>
      </div>

      {/* 3D Canvas Viewport */}
      {webglError ? (
        <div className="h-[340px] flex items-center justify-center p-6 text-center text-xs text-slate-400">
          {webglError}
        </div>
      ) : (
        <div
          ref={mountRef}
          className="w-full h-[340px] cursor-grab active:cursor-grabbing"
          aria-label="Interactive 3D Athlete Jersey Sponsorship Preview"
        />
      )}

      {/* Bottom Camera Angle Preset Strip */}
      <div className="border-t border-slate-800/90 bg-[#080d18]/95 px-2.5 py-2 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {JERSEY_SLOTS.map((slot) => {
            const selected = slot.id === activeSlot;
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => {
                  targetOrbitRef.current = { ...SLOT_CAMERA_PRESETS[slot.id] };
                  setAutoSpin(false);
                  onSelectSlot?.(slot.id);
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  selected
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {slot.shortLabel}
              </button>
            );
          })}
        </div>
        <span className="text-[10px] font-mono text-slate-400">
          {JERSEY_SLOTS.find((s) => s.id === activeSlot)?.aspectHint}
        </span>
      </div>
    </div>
  );
}
