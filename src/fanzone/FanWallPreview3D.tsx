import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FAN_WALL_BANNER_TYPES, type FanWallBannerType } from '../shared/fanzoneTypes';

interface FanWallPreview3DProps {
  bannerType: FanWallBannerType;
  artworkUrl: string | null;
  headlineText?: string;
  accentHex?: string;
  className?: string;
}

function buildFallbackCanvasTexture(headline: string, accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 384;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 768, 384);
    ctx.strokeStyle = accentHex || '#38bdf8';
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, 732, 348);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 24px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('THE TESSERACT · FAN WALL PREVIEW', 384, 140);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText((headline || 'UPLOAD YOUR ARTWORK').slice(0, 26), 384, 224);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function FanWallPreview3D({
  bannerType,
  artworkUrl,
  headlineText = 'THE TESSERACT FAN WALL',
  accentHex = '#38bdf8',
  className = '',
}: FanWallPreview3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const stageGroupRef = useRef<THREE.Group | null>(null);
  const bannerMeshRef = useRef<THREE.Mesh | null>(null);
  const bannerMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const activeTypeRef = useRef<FanWallBannerType>(bannerType);
  const orbitRef = useRef({ yaw: 0.24, pitch: 0.16 });
  activeTypeRef.current = bannerType;

  // Build miniature Tesseract grandstand preview once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setWebglError('3D Fan Wall preview is unavailable in this browser context.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(container.clientWidth || 380, container.clientHeight || 280);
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
      38,
      (container.clientWidth || 380) / Math.max(1, container.clientHeight || 280),
      0.1,
      50,
    );

    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x0f172a, 0.95);
    const key = new THREE.DirectionalLight(0xffffff, 1.65);
    key.position.set(3.4, 5.0, 4.5);
    const accent = new THREE.DirectionalLight(0x38bdf8, 0.9);
    accent.position.set(-3.5, 2.5, -2.5);
    scene.add(hemi, key, accent);

    // Architectural Tesseract grandstand backdrop
    const envGroup = new THREE.Group();
    const stepMat = new THREE.MeshStandardMaterial({
      color: 0x111a2e,
      roughness: 0.55,
      metalness: 0.45,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.15,
      metalness: 0.6,
      transparent: true,
      opacity: 0.22,
    });
    const beamMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.3,
      metalness: 0.85,
    });

    for (let i = 0; i < 4; i++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.32, 0.9), stepMat);
      step.position.set(0, -1.1 + i * 0.45, -1.6 - i * 0.72);
      envGroup.add(step);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.55, 0.06), glassMat);
    rail.position.set(0, -0.7, -1.05);
    envGroup.add(rail);

    const leftBeam = new THREE.Mesh(new THREE.BoxGeometry(0.14, 4.4, 0.14), beamMat);
    leftBeam.position.set(-3.7, 0.7, -1.2);
    const rightBeam = leftBeam.clone();
    rightBeam.position.x = 3.7;
    const topBeam = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.14, 0.14), beamMat);
    topBeam.position.set(0, 2.85, -1.2);
    envGroup.add(leftBeam, rightBeam, topBeam);
    scene.add(envGroup);

    const stageGroup = new THREE.Group();
    scene.add(stageGroup);
    stageGroupRef.current = stageGroup;

    let dragging = false;
    let lastX = 0;
    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      orbitRef.current.yaw = Math.max(-0.85, Math.min(0.85, orbitRef.current.yaw - dx * 0.008));
    };
    const onUp = (e: PointerEvent) => {
      dragging = false;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };
    const dom = renderer.domElement;
    dom.style.touchAction = 'none';
    dom.addEventListener('pointerdown', onDown);
    dom.addEventListener('pointermove', onMove);
    dom.addEventListener('pointerup', onUp);

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(container);

    let rafId = 0;
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const t = now * 0.001;

      const mesh = bannerMeshRef.current;
      if (mesh) {
        if (activeTypeRef.current === 'supporter_flag') {
          const pos = mesh.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const normX = (x + 1.15) / 2.3;
            const wave = Math.sin(normX * 4.5 - t * 3.8) * 0.14 * normX;
            pos.setZ(i, wave);
          }
          pos.needsUpdate = true;
          mesh.geometry.computeVertexNormals();
        } else if (activeTypeRef.current === 'handheld_placard') {
          stageGroup.position.y = Math.sin(t * 3.2) * 0.08;
          stageGroup.rotation.z = Math.sin(t * 2.1) * 0.04;
        } else {
          stageGroup.position.y = 0;
          stageGroup.rotation.z = 0;
        }
      }

      const dist = 5.4;
      camera.position.set(
        Math.sin(orbitRef.current.yaw) * dist,
        0.55 + orbitRef.current.pitch * 2.0,
        Math.cos(orbitRef.current.yaw) * dist,
      );
      camera.lookAt(0, 0.2, -0.4);
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerup', onUp);
      stepMat.dispose();
      glassMat.dispose();
      beamMat.dispose();
      envRT.dispose();
      renderer.dispose();
      stageGroupRef.current = null;
      bannerMeshRef.current = null;
      bannerMatRef.current = null;
    };
  }, []);

  // Rebuild banner geometry when bannerType changes
  useEffect(() => {
    const group = stageGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    }

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.35,
      metalness: 0.8,
    });
    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.08,
      emissive: new THREE.Color(bannerType === 'jumbotron_shoutout' ? 0xffffff : 0x111827),
      emissiveIntensity: bannerType === 'jumbotron_shoutout' ? 0.35 : 0.08,
      side: THREE.DoubleSide,
    });
    bannerMatRef.current = bannerMat;

    let mesh: THREE.Mesh;
    if (bannerType === 'handheld_placard') {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.5, 8), frameMat);
      pole.position.set(0, -0.55, -0.04);
      group.add(pole);
      const back = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.48, 0.06), frameMat);
      back.position.set(0, 0.35, -0.03);
      group.add(back);
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.98, 1.36), bannerMat);
      mesh.position.set(0, 0.35, 0.01);
      group.add(mesh);
    } else if (bannerType === 'supporter_flag') {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 2.7, 10), frameMat);
      pole.position.set(-1.18, 0.1, 0);
      group.add(pole);
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.48, 18, 8), bannerMat);
      mesh.position.set(0.0, 0.65, 0);
      group.add(mesh);
    } else if (bannerType === 'stadium_railing_banner') {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(4.55, 1.18, 0.08), frameMat);
      frame.position.set(0, -0.1, -0.82);
      group.add(frame);
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 1.06), bannerMat);
      mesh.position.set(0, -0.1, -0.77);
      group.add(mesh);
    } else if (bannerType === 'large_grandstand_banner') {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(4.8, 1.65, 0.12), frameMat);
      frame.position.set(0, 0.9, -0.9);
      group.add(frame);
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.62, 1.48), bannerMat);
      mesh.position.set(0, 0.9, -0.83);
      group.add(mesh);
    } else {
      // jumbotron_shoutout
      const cube = new THREE.Mesh(new THREE.BoxGeometry(3.85, 2.2, 0.45), frameMat);
      cube.position.set(0, 0.65, -0.35);
      group.add(cube);
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.56, 1.98), bannerMat);
      mesh.position.set(0, 0.65, -0.11);
      group.add(mesh);
    }
    bannerMeshRef.current = mesh;
  }, [bannerType]);

  // Apply texture whenever artworkUrl, headlineText, or bannerType updates
  useEffect(() => {
    const mat = bannerMatRef.current;
    if (!mat) return;

    let disposed = false;
    let activeTex: THREE.Texture | null = null;

    if (artworkUrl) {
      const loader = new THREE.TextureLoader();
      loader.load(
        artworkUrl,
        (tex) => {
          if (disposed) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          activeTex = tex;
          mat.map = tex;
          if (bannerType === 'jumbotron_shoutout') {
            mat.emissiveMap = tex;
          }
          mat.needsUpdate = true;
        },
        undefined,
        () => {
          if (disposed) return;
          const fb = buildFallbackCanvasTexture(headlineText, accentHex);
          activeTex = fb;
          mat.map = fb;
          mat.needsUpdate = true;
        },
      );
    } else {
      const fb = buildFallbackCanvasTexture(headlineText, accentHex);
      activeTex = fb;
      mat.map = fb;
      mat.needsUpdate = true;
    }

    return () => {
      disposed = true;
      if (activeTex) activeTex.dispose();
    };
  }, [artworkUrl, headlineText, accentHex, bannerType]);

  const meta = FAN_WALL_BANNER_TYPES.find((b) => b.id === bannerType);

  return (
    <div
      className={`relative rounded-xl border border-slate-800 bg-gradient-to-b from-[#0b1220] to-[#060912] overflow-hidden ${className}`}
    >
      <div className="absolute top-3 left-3 right-3 z-10 pointer-events-none flex items-center justify-between">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-slate-400">
            The Tesseract Grandstand Preview · Drag to Angle
          </div>
          <div className="font-display text-sm font-extrabold text-white">
            {meta?.label ?? bannerType}
          </div>
        </div>
        <span className="text-[10px] font-mono text-sky-300 bg-slate-900/90 border border-slate-700 px-2 py-0.5 rounded">
          {meta?.aspectHint}
        </span>
      </div>

      {webglError ? (
        <div className="h-[260px] flex items-center justify-center p-6 text-center text-xs text-slate-400">
          {webglError}
        </div>
      ) : (
        <div
          ref={mountRef}
          className="w-full h-[260px] cursor-grab active:cursor-grabbing"
          aria-label="Interactive 3D Fan Wall Banner Preview"
        />
      )}
    </div>
  );
}
