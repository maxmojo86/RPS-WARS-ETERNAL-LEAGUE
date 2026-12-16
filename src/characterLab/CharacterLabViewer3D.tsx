import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type {
  CharacterAssetClassification,
  GlbInspectionReport,
} from '../shared/characterLabTypes';
import {
  classifyCharacterCapabilities,
  inspectGlbBinary,
} from '../shared/glbInspector';

export type ViewerCameraPreset = 'front' | 'side' | 'rear' | 'studio';

export interface LiveMaterialSummary {
  name: string;
  type: string;
  maps: string[];
  metalness: number | null;
  roughness: number | null;
}

export interface LiveSceneInspection extends GlbInspectionReport {
  materialsDetail: LiveMaterialSummary[];
  morphTargetNames: string[];
  normalizedScale: number;
}

interface CharacterLabViewer3DProps {
  glbBuffer: ArrayBuffer | null;
  sourceLabel: string | null;
  loading?: boolean;
  onInspectionReady?: (report: LiveSceneInspection | null) => void;
  onLoadError?: (message: string) => void;
}

function disposeObjectHierarchy(root: THREE.Object3D): void {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      const matList = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of matList) {
        materials.add(mat);
        const rec = mat as unknown as Record<string, unknown>;
        for (const val of Object.values(rec)) {
          if (val && (val as THREE.Texture).isTexture) {
            textures.add(val as THREE.Texture);
          }
        }
      }
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}

export function CharacterLabViewer3D({
  glbBuffer,
  sourceLabel,
  loading = false,
  onInspectionReady,
  onLoadError,
}: CharacterLabViewer3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onInspectionReadyRef = useRef(onInspectionReady);
  const onLoadErrorRef = useRef(onLoadError);
  onInspectionReadyRef.current = onInspectionReady;
  onLoadErrorRef.current = onLoadError;

  const [wireframe, setWireframe] = useState(false);
  const [showBounds, setShowBounds] = useState(true);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [activePreset, setActivePreset] =
    useState<ViewerCameraPreset>('studio');
  const [playingAnimation, setPlayingAnimation] = useState(false);
  const [selectedClipIdx, setSelectedClipIdx] = useState(0);
  const [webglLost, setWebglLost] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<LiveSceneInspection | null>(
    null,
  );

  const sceneRefs = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    modelHolder: THREE.Group;
    loadedRoot: THREE.Object3D | null;
    boxHelper: THREE.Box3Helper | null;
    skeletonHelper: THREE.SkeletonHelper | null;
    mixer: THREE.AnimationMixer | null;
    clips: THREE.AnimationClip[];
    fitRadius: number;
    targetHeight: number;
    requestRender: () => void;
    syncLoopState: () => void;
  } | null>(null);

  const playingRef = useRef(playingAnimation);
  playingRef.current = playingAnimation;

  // Initialize Three.js Studio Scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpuName = dbg ? String(gl?.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoftwareGl = /SwiftShader|llvmpipe|Software/i.test(gpuName);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(260, container.clientHeight);
    renderer.setSize(width, height);
    renderer.domElement.className = 'block w-full h-full outline-none';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b101b);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.05, 100);
    camera.position.set(1.9, 1.35, 2.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 0.4;
    controls.maxDistance = 18;
    controls.target.set(0, 0.85, 0);

    // Calibrated 3-point neutral studio lighting
    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x1e293b, 0.55);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.65);
    keyLight.position.set(3.2, 4.6, 3.8);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 16;
    const d = 2.6;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.75);
    fillLight.position.set(-3.4, 2.4, 2.2);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xbae6fd, 0.9);
    rimLight.position.set(0, 3.2, -3.8);
    scene.add(rimLight);

    // Studio calibration floor & subtle shadow catcher
    const grid = new THREE.GridHelper(4, 16, 0x334155, 0x1e293b);
    grid.position.y = 0;
    scene.add(grid);

    const shadowFloorGeo = new THREE.CircleGeometry(2.0, 48);
    const shadowFloorMat = new THREE.ShadowMaterial({ opacity: 0.32 });
    const shadowFloor = new THREE.Mesh(shadowFloorGeo, shadowFloorMat);
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.position.y = 0.001;
    shadowFloor.receiveShadow = !isSoftwareGl;
    scene.add(shadowFloor);

    const modelHolder = new THREE.Group();
    scene.add(modelHolder);

    const clock = new THREE.Clock();
    let rafId = 0;
    let dampingFramesRemaining = 0;

    const renderSingleFrame = () => {
      rafId = 0;
      const dt = Math.min(clock.getDelta(), 0.05);
      const state = sceneRefs.current;
      const controlsMoved = controls.update();

      if (state?.mixer && playingRef.current) {
        state.mixer.update(dt);
        if (state.skeletonHelper) {
          state.skeletonHelper.updateMatrixWorld(true);
        }
      }

      renderer.render(scene, camera);

      if ((state?.mixer && playingRef.current) || controlsMoved || dampingFramesRemaining > 0) {
        if (dampingFramesRemaining > 0) dampingFramesRemaining -= 1;
        rafId = requestAnimationFrame(renderSingleFrame);
      }
    };

    const requestRender = () => {
      dampingFramesRemaining = Math.max(dampingFramesRemaining, 18);
      if (!rafId) {
        clock.getDelta();
        rafId = requestAnimationFrame(renderSingleFrame);
      }
    };

    const syncLoopState = () => {
      requestRender();
    };

    controls.addEventListener('change', requestRender);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setWebglLost(true);
    };

    const onContextRestored = () => {
      setWebglLost(false);
      requestRender();
    };

    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener(
      'webglcontextrestored',
      onContextRestored,
    );

    const resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      camera.aspect = rect.width / rect.height;
      camera.updateProjectionMatrix();
      renderer.setSize(rect.width, rect.height);
      requestRender();
    });
    resizeObserver.observe(container);

    sceneRefs.current = {
      renderer,
      scene,
      camera,
      controls,
      modelHolder,
      loadedRoot: null,
      boxHelper: null,
      skeletonHelper: null,
      mixer: null,
      clips: [],
      fitRadius: 1.2,
      targetHeight: 0.85,
      requestRender,
      syncLoopState,
    };

    requestRender();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('change', requestRender);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener(
        'webglcontextrestored',
        onContextRestored,
      );

      const cur = sceneRefs.current;
      if (cur?.loadedRoot) {
        disposeObjectHierarchy(cur.loadedRoot);
      }
      if (cur?.boxHelper) {
        cur.boxHelper.dispose();
      }
      if (cur?.skeletonHelper) {
        cur.skeletonHelper.dispose();
      }
      shadowFloorGeo.dispose();
      shadowFloorMat.dispose();
      grid.geometry.dispose();
      if (Array.isArray(grid.material)) {
        grid.material.forEach((m) => m.dispose());
      } else {
        grid.material.dispose();
      }
      envTex.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneRefs.current = null;
    };
  }, []);

  // Apply Camera Preset helper
  const applyCameraPreset = (preset: ViewerCameraPreset) => {
    const state = sceneRefs.current;
    if (!state) return;
    setActivePreset(preset);

    const r = Math.max(0.75, state.fitRadius);
    const dist = r * 2.35;
    const centerY = state.targetHeight;

    state.controls.target.set(0, centerY, 0);
    if (preset === 'front') {
      state.camera.position.set(0, centerY + r * 0.15, dist);
    } else if (preset === 'side') {
      state.camera.position.set(dist, centerY + r * 0.15, 0);
    } else if (preset === 'rear') {
      state.camera.position.set(0, centerY + r * 0.15, -dist);
    } else {
      state.camera.position.set(dist * 0.72, centerY + r * 0.42, dist * 0.82);
    }
    state.controls.update();
    state.requestRender();
  };

  // Parse & inspect GLB buffer whenever glbBuffer changes
  useEffect(() => {
    const state = sceneRefs.current;
    if (!state) return;

    // Clear previous model & helpers cleanly
    const clearExistingModel = () => {
      if (state.mixer) {
        state.mixer.stopAllAction();
        state.mixer = null;
      }
      state.clips = [];
      if (state.boxHelper) {
        state.scene.remove(state.boxHelper);
        state.boxHelper.dispose();
        state.boxHelper = null;
      }
      if (state.skeletonHelper) {
        state.scene.remove(state.skeletonHelper);
        state.skeletonHelper.dispose();
        state.skeletonHelper = null;
      }
      if (state.loadedRoot) {
        state.modelHolder.remove(state.loadedRoot);
        disposeObjectHierarchy(state.loadedRoot);
        state.loadedRoot = null;
      }
    };

    clearExistingModel();
    setViewerError(null);
    setPlayingAnimation(false);
    setSelectedClipIdx(0);

    if (!glbBuffer) {
      setInspection(null);
      onInspectionReadyRef.current?.(null);
      state.requestRender();
      return;
    }

    let binaryReport: GlbInspectionReport;
    try {
      binaryReport = inspectGlbBinary(glbBuffer);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Invalid or corrupted GLB binary container.';
      setViewerError(msg);
      setInspection(null);
      onInspectionReadyRef.current?.(null);
      onLoadErrorRef.current?.(msg);
      state.requestRender();
      return;
    }

    let cancelled = false;
    const loader = new GLTFLoader();

    loader.parse(
      glbBuffer.slice(0),
      '',
      (gltf: GLTF) => {
        if (cancelled || !sceneRefs.current) {
          disposeObjectHierarchy(gltf.scene);
          return;
        }

        const root = gltf.scene;
        let liveTriangles = 0;
        let liveVertices = 0;
        let liveMeshCount = 0;
        let hasSkinnedMesh = false;
        const uniqueBones = new Set<THREE.Bone>();
        const uniqueMaterials = new Map<string, THREE.Material>();
        const uniqueTextures = new Set<THREE.Texture>();
        const morphTargetNames = new Set<string>();
        let morphCount = 0;

        root.traverse((obj) => {
          if ((obj as THREE.Bone).isBone) {
            uniqueBones.add(obj as THREE.Bone);
          }
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            liveMeshCount += 1;
            mesh.castShadow = true;
            mesh.receiveShadow = true;

            const geo = mesh.geometry;
            if (geo) {
              const posAttr = geo.attributes.position;
              if (posAttr) liveVertices += posAttr.count;
              if (geo.index) {
                liveTriangles += Math.floor(geo.index.count / 3);
              } else if (posAttr) {
                liveTriangles += Math.floor(posAttr.count / 3);
              }
            }

            if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
              hasSkinnedMesh = true;
              const skel = (mesh as THREE.SkinnedMesh).skeleton;
              if (skel?.bones) {
                for (const b of skel.bones) uniqueBones.add(b);
              }
            }

            if (mesh.morphTargetDictionary) {
              const keys = Object.keys(mesh.morphTargetDictionary);
              morphCount += keys.length;
              for (const k of keys) morphTargetNames.add(k);
            } else if (
              Array.isArray(mesh.morphTargetInfluences) &&
              mesh.morphTargetInfluences.length > 0
            ) {
              morphCount += mesh.morphTargetInfluences.length;
            }

            const mats = Array.isArray(mesh.material)
              ? mesh.material
              : mesh.material
                ? [mesh.material]
                : [];
            for (const mat of mats) {
              uniqueMaterials.set(mat.uuid, mat);
              const std = mat as THREE.MeshStandardMaterial;
              if ('wireframe' in std) {
                std.wireframe = wireframe;
              }
              const mapSlots: Array<[string, THREE.Texture | null | undefined]> = [
                ['BaseColor', std.map],
                ['Normal', std.normalMap],
                ['Roughness', std.roughnessMap],
                ['Metalness', std.metalnessMap],
                ['AO', std.aoMap],
                ['Emissive', std.emissiveMap],
              ];
              for (const [, tex] of mapSlots) {
                if (tex && tex.isTexture) {
                  uniqueTextures.add(tex);
                }
              }
            }
          }
        });

        // Measure raw physical bounding box before centering/fitting
        root.updateMatrixWorld(true);
        const rawBox = new THREE.Box3().setFromObject(root);
        const rawSize = new THREE.Vector3();
        const rawCenter = new THREE.Vector3();
        if (!rawBox.isEmpty()) {
          rawBox.getSize(rawSize);
          rawBox.getCenter(rawCenter);
        } else {
          rawSize.set(1, 1, 1);
        }

        // Normalize model display scale smoothly to fit studio pedestal (~1.7m tall)
        // while reporting exact raw physical dimensions in the inspection telemetry.
        const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.001);
        const displayScale = maxDim > 3.5 || maxDim < 0.35 ? 1.7 / maxDim : 1.0;
        root.scale.setScalar(displayScale);
        root.updateMatrixWorld(true);

        const fittedBox = new THREE.Box3().setFromObject(root);
        const fittedCenter = fittedBox.getCenter(new THREE.Vector3());
        const fittedSize = fittedBox.getSize(new THREE.Vector3());
        root.position.x -= fittedCenter.x;
        root.position.z -= fittedCenter.z;
        root.position.y -= fittedBox.min.y;
        root.updateMatrixWorld(true);

        state.modelHolder.add(root);
        state.loadedRoot = root;

        const finalBox = new THREE.Box3().setFromObject(root);
        const sphere = finalBox.getBoundingSphere(new THREE.Sphere());
        state.fitRadius = Math.max(0.45, sphere.radius);
        state.targetHeight = Math.max(0.35, fittedSize.y * 0.52);

        const boxHelper = new THREE.Box3Helper(
          finalBox,
          new THREE.Color(0x38bdf8),
        );
        boxHelper.visible = showBounds;
        state.scene.add(boxHelper);
        state.boxHelper = boxHelper;

        const hasSkeleton =
          hasSkinnedMesh || uniqueBones.size > 0 || binaryReport.hasSkeleton;
        if (hasSkeleton) {
          const skelHelper = new THREE.SkeletonHelper(root);
          skelHelper.visible = showSkeleton;
          state.scene.add(skelHelper);
          state.skeletonHelper = skelHelper;
        }

        const clips = Array.isArray(gltf.animations) ? gltf.animations : [];
        state.clips = clips;
        if (clips.length > 0) {
          const mixer = new THREE.AnimationMixer(root);
          mixer.clipAction(clips[0]).play();
          state.mixer = mixer;
          setPlayingAnimation(true);
        }

        const materialsDetail: LiveMaterialSummary[] = [];
        let idx = 1;
        for (const mat of uniqueMaterials.values()) {
          const std = mat as THREE.MeshStandardMaterial;
          const maps: string[] = [];
          if (std.map) maps.push('BaseColor');
          if (std.normalMap) maps.push('Normal');
          if (std.roughnessMap) maps.push('Roughness');
          if (std.metalnessMap) maps.push('Metalness');
          if (std.aoMap) maps.push('AO');
          if (std.emissiveMap) maps.push('Emissive');
          materialsDetail.push({
            name: mat.name?.trim() || `Material_${idx}`,
            type: mat.type,
            maps,
            metalness:
              typeof std.metalness === 'number'
                ? Number(std.metalness.toFixed(2))
                : null,
            roughness:
              typeof std.roughness === 'number'
                ? Number(std.roughness.toFixed(2))
                : null,
          });
          idx += 1;
        }

        const classification: CharacterAssetClassification =
          classifyCharacterCapabilities({
            hasSkeleton,
            animationClipCount: clips.length,
          });

        const warnings: string[] = [];
        if (!hasSkeleton) {
          warnings.push(
            'Unrigged static mesh: no skeleton or bones detected. Rodin v2.5 outputs static meshes; rigging requires a downstream skeletal pipeline.',
          );
        }
        if (uniqueTextures.size === 0) {
          warnings.push(
            'No PBR texture maps detected on loaded materials.',
          );
        }
        if (liveTriangles > 250_000) {
          warnings.push(
            `High polygon density (${liveTriangles.toLocaleString()} triangles): consider decimation or 20K/50K Triangle tier before live stadium deployment.`,
          );
        }

        const fullReport: LiveSceneInspection = {
          ...binaryReport,
          triangleCount: liveTriangles || binaryReport.triangleCount,
          vertexCount: liveVertices || binaryReport.vertexCount,
          meshCount: liveMeshCount || binaryReport.meshCount,
          materialCount: uniqueMaterials.size || binaryReport.materialCount,
          materialNames: materialsDetail.map((m) => m.name),
          textureCount: Math.max(uniqueTextures.size, binaryReport.textureCount),
          hasPbrMaterials:
            materialsDetail.some(
              (m) =>
                m.type === 'MeshStandardMaterial' ||
                m.type === 'MeshPhysicalMaterial',
            ) || binaryReport.hasPbrMaterials,
          hasSkeleton,
          boneCount: Math.max(uniqueBones.size, binaryReport.boneCount),
          animationClipCount: clips.length,
          animationClipNames: clips.map(
            (c, i) =>
              `${c.name?.trim() || `Clip_${i + 1}`} (${c.duration.toFixed(2)}s)`,
          ),
          hasMorphTargets: morphCount > 0 || binaryReport.hasMorphTargets,
          morphTargetCount: Math.max(morphCount, binaryReport.morphTargetCount),
          morphTargetNames: [...morphTargetNames],
          boundingBox: {
            width: Number(rawSize.x.toFixed(3)),
            height: Number(rawSize.y.toFixed(3)),
            depth: Number(rawSize.z.toFixed(3)),
          },
          classification,
          warnings,
          materialsDetail,
          normalizedScale: Number(displayScale.toFixed(3)),
        };

        setInspection(fullReport);
        onInspectionReadyRef.current?.(fullReport);
        applyCameraPreset('studio');
      },
      (err: unknown) => {
        if (cancelled) return;
        const msg =
          err instanceof Error
            ? `GLTFLoader parse failed: ${err.message}`
            : 'GLTFLoader failed to parse binary GLB file.';
        setViewerError(msg);
        setInspection(null);
        onInspectionReadyRef.current?.(null);
        onLoadErrorRef.current?.(msg);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [glbBuffer]);

  // Toggle wireframe without reloading GLB
  useEffect(() => {
    const state = sceneRefs.current;
    if (!state?.loadedRoot) return;
    state.loadedRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.material) {
        const list = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material];
        for (const mat of list) {
          if ('wireframe' in mat) {
            (mat as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });
    state.requestRender();
  }, [wireframe]);

  // Toggle bounding box helper
  useEffect(() => {
    const state = sceneRefs.current;
    if (!state?.boxHelper) return;
    state.boxHelper.visible = showBounds;
    state.requestRender();
  }, [showBounds]);

  // Toggle skeleton helper
  useEffect(() => {
    const state = sceneRefs.current;
    if (!state?.skeletonHelper) return;
    state.skeletonHelper.visible = showSkeleton;
    state.requestRender();
  }, [showSkeleton]);

  // Switch animation clip or play/pause
  useEffect(() => {
    const state = sceneRefs.current;
    if (!state?.mixer || state.clips.length === 0) return;
    state.mixer.stopAllAction();
    const clip = state.clips[selectedClipIdx] ?? state.clips[0];
    if (clip && playingAnimation) {
      state.mixer.clipAction(clip).reset().play();
    }
    state.syncLoopState();
  }, [selectedClipIdx, playingAnimation]);

  const classificationColor =
    inspection?.classification === 'ANIMATED CHARACTER'
      ? 'border-emerald-500/70 bg-emerald-950/85 text-emerald-300'
      : inspection?.classification === 'RIGGED CHARACTER'
        ? 'border-sky-500/70 bg-sky-950/85 text-sky-300'
        : 'border-amber-500/70 bg-amber-950/85 text-amber-200';

  return (
    <div className="flex flex-col h-full bg-[#0b101b] border border-slate-800 rounded-md overflow-hidden">
      {/* Top Studio Viewport Toolbar (Zero backdrop-filter over WebGL) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#0e1524] border-b border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-slate-200 truncate">
            3D Inspection Studio
          </span>
          {sourceLabel && (
            <span className="text-[11px] font-mono text-slate-400 truncate max-w-[220px]">
              · {sourceLabel}
            </span>
          )}
        </div>

        {/* Camera Presets + Wireframe / Bounds / Skeleton Controls */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: 'front', label: 'Front' },
              { id: 'side', label: 'Side' },
              { id: 'rear', label: 'Rear' },
              { id: 'studio', label: '3/4 Reset' },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyCameraPreset(preset.id)}
              disabled={!inspection}
              className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                activePreset === preset.id && inspection
                  ? 'bg-sky-500/20 border-sky-400/70 text-sky-200'
                  : 'bg-[#131c2e] border-slate-700/80 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {preset.label}
            </button>
          ))}

          <div className="w-px h-4 bg-slate-700 mx-1" />

          <button
            type="button"
            onClick={() => setWireframe((w) => !w)}
            disabled={!inspection}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              wireframe
                ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                : 'bg-[#131c2e] border-slate-700/80 text-slate-300 hover:bg-slate-800'
            }`}
          >
            Wireframe
          </button>

          <button
            type="button"
            onClick={() => setShowBounds((b) => !b)}
            disabled={!inspection}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              showBounds
                ? 'bg-sky-500/20 border-sky-400/70 text-sky-200'
                : 'bg-[#131c2e] border-slate-700/80 text-slate-300 hover:bg-slate-800'
            }`}
          >
            Bounds
          </button>

          {inspection?.hasSkeleton && (
            <button
              type="button"
              onClick={() => setShowSkeleton((s) => !s)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                showSkeleton
                  ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-200'
                  : 'bg-[#131c2e] border-slate-700/80 text-slate-300 hover:bg-slate-800'
              }`}
            >
              Skeleton
            </button>
          )}
        </div>
      </div>

      {/* Main WebGL Viewport Container */}
      <div className="relative flex-1 min-h-[300px] w-full">
        <div
          ref={containerRef}
          className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing"
          aria-label="Three.js 3D Character Asset Inspection Viewport"
        />

        {/* Classification Status Overlay (Opaque surface — zero backdrop-filter) */}
        {inspection && (
          <div className="absolute top-3 left-3 z-10 pointer-events-none flex flex-col gap-1.5">
            <div
              className={`inline-flex items-center gap-2 px-2.5 py-1 rounded border text-xs font-bold tracking-wider uppercase ${classificationColor}`}
            >
              <span>{inspection.classification}</span>
            </div>
            {inspection.boundingBox && (
              <div className="px-2.5 py-1 rounded bg-[#0e1524]/95 border border-slate-800 text-[11px] font-mono tabular-nums text-slate-300">
                BBox: {inspection.boundingBox.width}m ×{' '}
                {inspection.boundingBox.height}m ×{' '}
                {inspection.boundingBox.depth}m
              </div>
            )}
          </div>
        )}

        {/* Animation Clip Playback Bar (Rendered ONLY when real animation clips exist) */}
        {inspection && inspection.animationClipCount > 0 && (
          <div className="absolute bottom-3 left-3 z-10 flex items-center gap-2 px-2.5 py-1.5 rounded bg-[#0e1524]/95 border border-slate-700">
            <button
              type="button"
              onClick={() => setPlayingAnimation((p) => !p)}
              className="px-2 py-0.5 text-[11px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer"
            >
              {playingAnimation ? 'Pause Clip' : 'Play Clip'}
            </button>
            <select
              value={selectedClipIdx}
              onChange={(e) => setSelectedClipIdx(Number(e.target.value))}
              aria-label="Select Animation Clip"
              className="bg-[#090d16] border border-slate-700 rounded px-2 py-0.5 text-[11px] font-mono text-slate-200"
            >
              {inspection.animationClipNames.map((name, idx) => (
                <option key={name} value={idx}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Empty / Loading / Error Overlay States */}
        {!glbBuffer && !loading && !viewerError && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-6">
            <div className="max-w-sm text-center px-5 py-4 rounded-md bg-[#0e1524]/95 border border-slate-800">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
                No GLB Loaded
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Load a completed Rodin v2.5 job, inspect an existing approved
                commentator asset, or import a local <code className="font-mono text-sky-300">.glb</code> file to inspect
                geometry, PBR textures, rig bones, and morph targets.
              </p>
            </div>
          </div>
        )}

        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#090d16]/85 z-20">
            <div className="px-4 py-3 rounded bg-[#0e1524] border border-slate-700 text-xs font-mono text-sky-300">
              Loading and validating binary GLB 2.0 mesh...
            </div>
          </div>
        )}

        {(viewerError || webglLost) && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#090d16]/92 z-20 p-6">
            <div className="max-w-md px-4 py-3 rounded bg-red-950/95 border border-red-500/70 text-xs text-red-100">
              <div className="font-bold uppercase tracking-wider text-red-300 mb-1">
                {webglLost ? 'WebGL Context Interrupted' : 'GLB Validation Failed'}
              </div>
              <p className="leading-relaxed">
                {webglLost
                  ? 'The browser suspended the WebGL context. Waiting for automatic restoration.'
                  : viewerError}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Structured Mesh & Material Telemetry Grid */}
      {inspection && (
        <div className="bg-[#0e1524] border-t border-slate-800 px-3 py-2.5 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 pb-2 border-b border-slate-800/80">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Triangles
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.triangleCount.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Vertices
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.vertexCount.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Materials / PBR
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.materialCount} ({inspection.hasPbrMaterials ? 'PBR' : 'Unlit'})
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Textures
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.textureCount}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Skeleton
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.hasSkeleton
                  ? `${inspection.boneCount} Bones`
                  : 'None (Static)'}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Anim Clips
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.animationClipCount}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Morph Targets
              </div>
              <div className="font-mono tabular-nums font-semibold text-slate-100">
                {inspection.hasMorphTargets
                  ? inspection.morphTargetCount
                  : 'None'}
              </div>
            </div>
          </div>

          {/* Material Channels & Capability Warnings */}
          <div className="mt-2 flex flex-col gap-1.5">
            {inspection.materialsDetail.length > 0 && (
              <div className="text-[11px] text-slate-300 font-mono truncate">
                Materials:{' '}
                {inspection.materialsDetail
                  .map(
                    (m) =>
                      `${m.name} [${m.maps.length > 0 ? m.maps.join(', ') : 'No Texture Maps'}]`,
                  )
                  .join(' · ')}
              </div>
            )}
            {inspection.warnings.map((w) => (
              <div
                key={w}
                className="text-[11px] text-amber-300/95 bg-amber-950/40 border border-amber-500/30 rounded px-2 py-1"
              >
                {w}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
