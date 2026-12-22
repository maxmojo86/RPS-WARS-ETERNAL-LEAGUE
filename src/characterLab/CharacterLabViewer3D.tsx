import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  CharacterAnimationController,
  type CommentatorAnimationCapabilities,
  type RpsnAnimationState,
} from '../engine/three/characterAnimationDirector';
import type { GlbInspectionReport } from '../shared/characterLabTypes';
import { inspectGlbBinary } from '../shared/glbInspector';

export type StudioLightingPreset = 'studio' | 'broadcast' | 'tesseract';

export interface CharacterLabViewer3DProps {
  glbBuffer: ArrayBuffer | null;
  label?: string;
  lighting?: StudioLightingPreset;
  activeState?: RpsnAnimationState;
  activeClipName?: string | null;
  reducedMotion?: boolean;
  voiceMuted?: boolean;
  heightClass?: string;
  onInspected?: (
    report: GlbInspectionReport,
    capabilities: CommentatorAnimationCapabilities,
  ) => void;
}

function disposeSceneSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) {
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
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

export const CharacterLabViewer3D: React.FC<CharacterLabViewer3DProps> = ({
  glbBuffer,
  label = 'GLB Viewport',
  lighting = 'studio',
  activeState = 'SeatedIdle',
  activeClipName = null,
  reducedMotion = false,
  voiceMuted = false,
  heightClass = 'h-[400px]',
  onInspected,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [showBounds, setShowBounds] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [turntable, setTurntable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [report, setReport] = useState<GlbInspectionReport | null>(null);
  const [capabilities, setCapabilities] =
    useState<CommentatorAnimationCapabilities | null>(null);

  const stateRef = useRef({
    wireframe,
    showGrid,
    showBounds,
    showSkeleton,
    turntable,
    activeState,
    activeClipName,
    reducedMotion,
    voiceMuted,
  });
  stateRef.current = {
    wireframe,
    showGrid,
    showBounds,
    showSkeleton,
    turntable,
    activeState,
    activeClipName,
    reducedMotion,
    voiceMuted,
  };

  const sceneRefs = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    grid: THREE.GridHelper;
    keyLight: THREE.DirectionalLight;
    rimLight: THREE.DirectionalLight;
    hemiLight: THREE.HemisphereLight;
    modelGroup: THREE.Group;
    boxHelper: THREE.BoxHelper | null;
    skeletonHelper: THREE.SkeletonHelper | null;
    animController: CharacterAnimationController | null;
  } | null>(null);

  // Initialize Three.js renderer once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth || 640, container.clientHeight || 400);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1220);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      40,
      (container.clientWidth || 640) / (container.clientHeight || 400),
      0.05,
      120,
    );
    camera.position.set(0, 1.35, 3.1);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.9, 0);
    controls.update();

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95);
    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.9);
    keyLight.position.set(3.2, 5.2, 3.8);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.95);
    rimLight.position.set(-3.4, 3.0, -3.2);
    scene.add(hemiLight, keyLight, rimLight);

    const grid = new THREE.GridHelper(6, 18, 0x334155, 0x1e293b);
    scene.add(grid);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);

    sceneRefs.current = {
      scene,
      camera,
      controls,
      grid,
      keyLight,
      rimLight,
      hemiLight,
      modelGroup,
      boxHelper: null,
      skeletonHelper: null,
      animController: null,
    };

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth || 640;
      const h = container.clientHeight || 400;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const refs = sceneRefs.current;
      if (!refs) return;

      refs.grid.visible = stateRef.current.showGrid;
      if (refs.boxHelper) {
        refs.boxHelper.visible = stateRef.current.showBounds;
      }
      if (refs.skeletonHelper) {
        refs.skeletonHelper.visible = stateRef.current.showSkeleton;
      }
      if (stateRef.current.turntable && !stateRef.current.reducedMotion) {
        refs.modelGroup.rotation.y += dt * 0.55;
      }
      if (refs.animController) {
        refs.animController.setState(stateRef.current.activeState);
        refs.animController.update(dt, {
          reducedMotion: stateRef.current.reducedMotion,
          voiceMuted: stateRef.current.voiceMuted,
        });
      }

      controls.update();
      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      const refs = sceneRefs.current;
      if (refs?.animController) refs.animController.dispose();
      if (refs?.boxHelper) refs.boxHelper.dispose();
      if (refs?.skeletonHelper) refs.skeletonHelper.dispose();
      disposeSceneSubtree(modelGroup);
      envTex.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneRefs.current = null;
    };
  }, []);

  // Lighting preset switcher
  useEffect(() => {
    const refs = sceneRefs.current;
    if (!refs) return;
    if (lighting === 'broadcast') {
      refs.scene.background = new THREE.Color(0x0c1324);
      refs.keyLight.color.setHex(0xffeed4);
      refs.keyLight.intensity = 2.2;
      refs.rimLight.color.setHex(0x60a5fa);
      refs.rimLight.intensity = 1.1;
    } else if (lighting === 'tesseract') {
      refs.scene.background = new THREE.Color(0x060b16);
      refs.keyLight.color.setHex(0xe0f2fe);
      refs.keyLight.intensity = 1.85;
      refs.rimLight.color.setHex(0x22d3ee);
      refs.rimLight.intensity = 1.65;
    } else {
      refs.scene.background = new THREE.Color(0x0b1220);
      refs.keyLight.color.setHex(0xfff7ed);
      refs.keyLight.intensity = 1.9;
      refs.rimLight.color.setHex(0x38bdf8);
      refs.rimLight.intensity = 0.95;
    }
  }, [lighting]);

  // Wireframe toggle
  useEffect(() => {
    const refs = sceneRefs.current;
    if (!refs) return;
    refs.modelGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const m of mats) {
        if ('wireframe' in m) {
          (m as THREE.MeshStandardMaterial).wireframe = wireframe;
        }
      }
    });
  }, [wireframe]);

  // Clip switching
  useEffect(() => {
    const refs = sceneRefs.current;
    if (refs?.animController && activeClipName) {
      refs.animController.playClipByName(activeClipName, 0.2);
    }
  }, [activeClipName]);

  // Load GLB buffer
  useEffect(() => {
    const refs = sceneRefs.current;
    if (!refs) return;

    // Cleanup previous model
    if (refs.animController) {
      refs.animController.dispose();
      refs.animController = null;
    }
    if (refs.boxHelper) {
      refs.scene.remove(refs.boxHelper);
      refs.boxHelper.dispose();
      refs.boxHelper = null;
    }
    if (refs.skeletonHelper) {
      refs.scene.remove(refs.skeletonHelper);
      refs.skeletonHelper.dispose();
      refs.skeletonHelper = null;
    }
    while (refs.modelGroup.children.length > 0) {
      const child = refs.modelGroup.children[0];
      refs.modelGroup.remove(child);
      disposeSceneSubtree(child);
    }
    refs.modelGroup.rotation.set(0, 0, 0);

    if (!glbBuffer) {
      setReport(null);
      setCapabilities(null);
      setLoadError(null);
      return;
    }

    const bytes = new Uint8Array(glbBuffer);
    const inspected = inspectGlbBinary(bytes);
    setReport(inspected);

    if (!inspected.validGlb) {
      setLoadError(
        inspected.validatorErrors.join(' | ') || 'Invalid binary GLB asset.',
      );
      setCapabilities(null);
      return;
    }

    setLoadError(null);
    const loader = new GLTFLoader();
    let cancelled = false;

    loader.parse(
      glbBuffer.slice(0),
      '',
      (gltf) => {
        if (cancelled || !sceneRefs.current) {
          disposeSceneSubtree(gltf.scene);
          return;
        }
        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxDim = Math.max(size.x, size.y, size.z, 0.01);
        const targetHeight = 1.75;
        const scale = size.y > 0.01 ? targetHeight / size.y : 1.75 / maxDim;
        root.scale.setScalar(scale);
        root.updateMatrixWorld(true);

        const scaledBox = new THREE.Box3().setFromObject(root);
        const scaledCenter = new THREE.Vector3();
        scaledBox.getCenter(scaledCenter);
        root.position.x -= scaledCenter.x;
        root.position.z -= scaledCenter.z;
        root.position.y -= scaledBox.min.y;

        refs.modelGroup.add(root);

        const boxHelper = new THREE.BoxHelper(root, 0x38bdf8);
        boxHelper.visible = stateRef.current.showBounds;
        refs.scene.add(boxHelper);
        refs.boxHelper = boxHelper;

        let hasBone = false;
        root.traverse((o) => {
          if ((o as THREE.Bone).isBone) hasBone = true;
        });
        if (hasBone) {
          const skelHelper = new THREE.SkeletonHelper(root);
          skelHelper.visible = stateRef.current.showSkeleton;
          refs.scene.add(skelHelper);
          refs.skeletonHelper = skelHelper;
        }

        const ctrl = new CharacterAnimationController(
          root,
          gltf.animations ?? [],
        );
        refs.animController = ctrl;
        setCapabilities(ctrl.capabilities);
        onInspected?.(inspected, ctrl.capabilities);

        refs.controls.target.set(0, 0.9, 0);
        refs.camera.position.set(0, 1.35, 3.1);
        refs.controls.update();
      },
      (err) => {
        if (cancelled) return;
        setLoadError(
          `Three.js GLTFLoader error: ${err instanceof Error ? err.message : String(err)}`,
        );
      },
    );

    return () => {
      cancelled = true;
    };
  }, [glbBuffer]);

  const hasSkeleton = Boolean(report?.hasSkeleton || capabilities?.hasSkeleton);

  return (
    <div className="flex flex-col border border-slate-800 bg-slate-950 rounded-lg overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800 bg-slate-900/90 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-200 tracking-wide uppercase">
            {label}
          </span>
          {report && (
            <span
              className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                report.classification === 'ANIMATED CHARACTER'
                  ? 'bg-emerald-950 text-emerald-300 border border-emerald-700/60'
                  : report.classification === 'RIGGED CHARACTER'
                    ? 'bg-sky-950 text-sky-300 border border-sky-700/60'
                    : 'bg-amber-950 text-amber-300 border border-amber-700/60'
              }`}
            >
              {report.classification}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWireframe((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              wireframe
                ? 'bg-sky-600 text-white border-sky-500'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            Wireframe
          </button>
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              showGrid
                ? 'bg-sky-600 text-white border-sky-500'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            Grid
          </button>
          <button
            type="button"
            onClick={() => setShowBounds((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              showBounds
                ? 'bg-sky-600 text-white border-sky-500'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            Bounds
          </button>
          <button
            type="button"
            disabled={!hasSkeleton}
            title={
              hasSkeleton
                ? 'Toggle SkeletonHelper bones overlay'
                : 'Disabled: this GLB contains no skeletal rig'
            }
            onClick={() => setShowSkeleton((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              !hasSkeleton
                ? 'bg-slate-900 text-slate-600 border-slate-800 cursor-not-allowed'
                : showSkeleton
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            Skeleton
          </button>
          <button
            type="button"
            onClick={() => setTurntable((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              turntable
                ? 'bg-sky-600 text-white border-sky-500'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            Turntable
          </button>
        </div>
      </div>

      <div className={`relative w-full ${heightClass} bg-slate-950`}>
        <div ref={containerRef} className="w-full h-full" />
        {!glbBuffer && !loadError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="text-center px-4 py-3 rounded bg-slate-900/95 border border-slate-800 text-slate-400 text-xs">
              Select a completed job or approved immutable version to inspect GLB geometry.
            </div>
          </div>
        )}
        {loadError && (
          <div className="absolute inset-0 flex items-center justify-center p-4 bg-slate-950/95">
            <div className="max-w-md rounded border border-rose-700 bg-rose-950/90 p-3 text-xs text-rose-200">
              <div className="font-semibold mb-1">GLB Load / Validation Error</div>
              <div className="font-mono break-words">{loadError}</div>
            </div>
          </div>
        )}
      </div>

      {report && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 px-3 py-2 border-t border-slate-800 bg-slate-900/80 text-[11px] font-mono">
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Triangles</div>
            <div className="text-slate-200 font-semibold">
              {report.triangleCount.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Vertices</div>
            <div className="text-slate-200 font-semibold">
              {report.vertexCount.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Tex VRAM</div>
            <div className="text-slate-200 font-semibold">
              {report.estimatedTextureMemoryMB.toFixed(1)} MB
            </div>
          </div>
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Bones</div>
            <div className="text-slate-200 font-semibold">
              {report.boneCount} ({report.hasValidSkinWeights ? 'skinned' : 'static'})
            </div>
          </div>
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Clips</div>
            <div className="text-slate-200 font-semibold">
              {report.animationClipCount}
            </div>
          </div>
          <div>
            <div className="text-slate-500 uppercase text-[10px]">Budget</div>
            <div
              className={`font-semibold ${
                report.budgetPassed ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {report.budgetPassed ? 'PASS' : 'EXCEEDED'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
