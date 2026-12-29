import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BroadcastPhase,
  BroadcastQualityId,
  CameraMode,
  CinematicCameraShotId,
  CommentatorId,
  EliminationEvent,
  FactionId,
  LiveMatchSnapshot,
} from '../../types/league';
import {
  getOvertimeHexState,
  HEX_EDGES,
  HEX_INRADIUS,
} from '../simulation/arenaGeometry';
import { OVERTIME_START_SEC } from '../simulation/battleSim';
import { broadcastHealthMonitor } from '../broadcast/healthMonitor';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { AthleteModelFactory, AthleteRig } from './athleteModels';
import { RpsnCharacterAnimationDirector } from './characterAnimationDirector';
import { CharacterAssetRegistry } from './characterAssetRegistry';
import { FanzoneVisualsController } from './fanzoneVisuals';
import { MikeCheckReporter } from './mikeCheckModel';
import { TheHandReferee } from './refereeModel';
import { buildChampionshipStadium, StadiumResources } from './stadiumBuilder';
import { createContactShadowTexture } from './stadiumTextures';
import type { ActiveBroadcastCommercialFeed } from '../../shared/fanzoneTypes';

interface ParticleItem {
  active: boolean;
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  color: THREE.Color;
}

interface ShockwaveItem {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  life: number;
}

interface TacticalArrowMesh {
  group: THREE.Group;
  shaft: THREE.Mesh;
  tip: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

// Pre-allocated module-scope helpers (zero GC inside render loop)
const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();
const _camLookCurrent = new THREE.Vector3(0, 1, 0);
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

export const CINEMATIC_CAMERA_SHOTS: readonly CinematicCameraShotId[] = [
  'exterior_establishing',
  'outer_cube_orbit',
  'connecting_beam_flight',
  'inner_stadium_reveal',
  'overhead_hex_pitch',
  'grandstand_flythrough',
  'jumbotron_closeup',
  'player_tunnel_shot',
  'commentary_booth_reveal',
  'championship_orbit',
] as const;

export const FANZONE_CAMERA_SHOTS: readonly CinematicCameraShotId[] = [
  'fan_banner_showcase',
] as const;

export class BroadcastEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private stadium: StadiumResources;
  private referee: TheHandReferee;
  private mikeCheck: MikeCheckReporter;
  private disturbancePropGroup: THREE.Group;
  private disturbancePropGeos: THREE.BufferGeometry[] = [];
  private disturbancePropMats: THREE.Material[] = [];
  private tifoBannerMesh: THREE.Mesh;
  private tifoBannerMat: THREE.MeshBasicMaterial;
  private tifoTexture: THREE.CanvasTexture;
  private lastTifoFaction: FactionId | null = null;
  private athleteFactory: AthleteModelFactory;
  private athleteRigs = new Map<string, AthleteRig>();
  private gpuSampleAccum = 0;

  // Pooled particles, shockwaves, and optional 3D tactical arrows
  private particlesMesh: THREE.InstancedMesh;
  private particles: ParticleItem[] = [];
  private shockwaves: ShockwaveItem[] = [];
  private tacticalArrows: TacticalArrowMesh[] = [];
  private tacticalOverlayVisible = false;

  // Camera director state (strictly visual/read-only, never affects simulation)
  private cameraMode: CameraMode = 'auto';
  private autoCutTimer = 0;
  private autoShotIndex = 0;
  private autoSideIndex = 2; // Cycles across all 6 hexagonal stadium sides (0..5)
  private cinematicTimer = 0;
  private cinematicShotIndex = 0;
  private reducedMotion = false;
  private reducedEffects = false;
  private voiceMuted = false;
  private characterAnimationDirector: RpsnCharacterAnimationDirector;
  private characterAssetRegistry: CharacterAssetRegistry;
  private fanzoneVisuals: FanzoneVisualsController;
  private activeCameraShotLabel = 'broadcast_wide';
  private assetManifestPollAccum = 0;
  private orbitYawOffset = 0;
  private dragging = false;
  private lastPointerX = 0;

  // Live state synced from LeagueController
  private latestSnapshot: LiveMatchSnapshot | null = null;
  private fantasyIds = new Set<string>();
  private processedElimIds = new Set<string>();

  // Loop, OBS FPS cap & WebGL fault recovery
  private running = false;
  private frameId = 0;
  private lastTime = 0;
  private lastRenderTime = 0;
  private targetFps = 60;
  private contextLost = false;
  private elapsed = 0;
  private onFrameTick?: (dt: number) => void;
  private onWebglStatusChange?: (healthy: boolean) => void;
  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    onFrameTick?: (dt: number) => void,
    onWebglStatusChange?: (healthy: boolean) => void,
  ) {
    this.container = container;
    this.onFrameTick = onFrameTick;
    this.onWebglStatusChange = onWebglStatusChange;

    // 1. Software-WebGL probe (GPU renderer string only)
    this.isSoftwareGl = (() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    // 2. Modern Three.js r160+ PBR Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    // 3. Scene, Twilight Atmosphere & Mandatory Procedural RoomEnvironment IBL
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x09101f);
    this.scene.fog = new THREE.FogExp2(0x09101f, 0.0028);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // 4. Broadcast Camera (extended far clip 560m to frame the full monumental outer Tesseract)
    this.camera = new THREE.PerspectiveCamera(44, width / height, 0.2, 560);
    this.camera.position.set(0, 31, 48);
    this.camera.lookAt(0, 1, 0);

    // 5. Balanced 3-Point Stadium Floodlight Rig (same intensities on GPU & software GL)
    const hemiLight = new THREE.HemisphereLight(0x6fa3e8, 0x182b20, 0.95);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.05);
    keyLight.position.set(30, 48, 26);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 5;
    keyLight.shadow.camera.far = 130;
    keyLight.shadow.camera.left = -38;
    keyLight.shadow.camera.right = 38;
    keyLight.shadow.camera.top = 38;
    keyLight.shadow.camera.bottom = -38;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.78);
    rimLight.position.set(-30, 24, -26);
    this.scene.add(rimLight);

    // 6. Build Stadium, Crowd & 3D Commentator Booth
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.stadium = buildChampionshipStadium(maxAniso, this.isSoftwareGl);
    this.scene.add(this.stadium.group);

    // 6a. Feature-flagged Live Commentator Asset Registry & Deterministic Animation Director
    // Disabled by default on server; zero fal calls; procedural rigs stay visible unless approved GLB passes validation
    this.characterAnimationDirector = new RpsnCharacterAnimationDirector();
    this.characterAssetRegistry = new CharacterAssetRegistry(
      this.stadium.commentators,
      this.characterAnimationDirector,
    );
    void this.characterAssetRegistry.refreshFromPublicManifest();

    // 6b. Mount "The Hand" 3D Neutral Referee
    this.referee = new TheHandReferee(maxAniso);
    this.scene.add(this.referee.root);

    // 6b-2. Mount "Mike Check" 3D Stadium Correspondent (blue blazer microphone reporter)
    this.mikeCheck = new MikeCheckReporter();
    this.scene.add(this.mikeCheck.group);

    // 6b-3. Lightweight pooled cosmetic 3D prop for stylised pitch invasions / thrown souvenirs (outer apron only)
    this.disturbancePropGroup = new THREE.Group();
    const foamBodyGeo = new THREE.CapsuleGeometry(0.45, 0.7, 6, 10);
    const foamHatGeo = new THREE.ConeGeometry(0.55, 0.85, 8);
    const foamBodyMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      roughness: 0.55,
      metalness: 0.05,
    });
    const foamHatMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.4,
      metalness: 0.1,
    });
    this.disturbancePropGeos.push(foamBodyGeo, foamHatGeo);
    this.disturbancePropMats.push(foamBodyMat, foamHatMat);
    const bodyMesh = new THREE.Mesh(foamBodyGeo, foamBodyMat);
    bodyMesh.position.y = 0.85;
    const hatMesh = new THREE.Mesh(foamHatGeo, foamHatMat);
    hatMesh.position.y = 1.75;
    this.disturbancePropGroup.add(bodyMesh, hatMesh);
    this.disturbancePropGroup.visible = false;
    this.scene.add(this.disturbancePropGroup);

    // 6c. Cosmetic 3D Stadium Tifo Banner (unfurls during Living Crowd tifo_display events)
    const tifoCanvas = document.createElement('canvas');
    tifoCanvas.width = 512;
    tifoCanvas.height = 192;
    this.tifoTexture = new THREE.CanvasTexture(tifoCanvas);
    this.tifoTexture.colorSpace = THREE.SRGBColorSpace;
    this.tifoBannerMat = new THREE.MeshBasicMaterial({
      map: this.tifoTexture,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });
    this.tifoBannerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 6.4),
      this.tifoBannerMat,
    );
    this.tifoBannerMesh.position.set(0, 15.5, -31.5);
    this.tifoBannerMesh.visible = false;
    this.scene.add(this.tifoBannerMesh);

    // 7. Athlete Factory
    const shadowTex = createContactShadowTexture();
    this.athleteFactory = new AthleteModelFactory(shadowTex);

    // 7b. Mount RPSN FANZONE 3D Visuals (approved athlete sponsors, Fan Wall banners, stadium ads)
    this.fanzoneVisuals = new FanzoneVisualsController(
      this.stadium,
      this.athleteFactory,
      maxAniso,
    );
    this.scene.add(this.fanzoneVisuals.group);
    void this.fanzoneVisuals.refreshFeed();

    // 8. Pooled Elimination Particle Shards (180 instances)
    const shardGeo = new THREE.OctahedronGeometry(0.18, 0);
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.4,
    });
    const maxParticles = 180;
    this.particlesMesh = new THREE.InstancedMesh(shardGeo, shardMat, maxParticles);
    this.particlesMesh.frustumCulled = false;
    for (let i = 0; i < maxParticles; i++) {
      this.particles.push({
        active: false,
        life: 0,
        maxLife: 1,
        x: 0,
        y: -20,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        color: new THREE.Color(0xffffff),
      });
      _dummy.position.set(0, -20, 0);
      _dummy.scale.setScalar(0.001);
      _dummy.updateMatrix();
      this.particlesMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.particlesMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.particlesMesh);

    // Pooled Shockwave Rings (8)
    const ringGeo = new THREE.RingGeometry(0.6, 0.92, 24);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.08;
      mesh.visible = false;
      this.scene.add(mesh);
      this.shockwaves.push({ mesh, mat, active: false, life: 0 });
    }

    // Pooled 3D Tactical Arrows (6 slots, hidden by default until user toggles Tactics overlay)
    const arrowShaftGeo = new THREE.BoxGeometry(0.32, 0.05, 1.0);
    const arrowTipGeo = new THREE.ConeGeometry(0.65, 1.4, 10);
    arrowTipGeo.rotateX(Math.PI / 2); // Point cone tip along +Z
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      const group = new THREE.Group();
      const shaft = new THREE.Mesh(arrowShaftGeo, mat);
      const tip = new THREE.Mesh(arrowTipGeo, mat);
      group.add(shaft, tip);
      group.position.y = 0.14;
      group.visible = false;
      this.scene.add(group);
      this.tacticalArrows.push({ group, shaft, tip, mat });
    }

    // Pre-warm shaders on hardware GPU
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Subtle pointer drag to pan camera orbit offset
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener(
      'webglcontextlost',
      this.onContextLost,
    );
    this.renderer.domElement.addEventListener(
      'webglcontextrestored',
      this.onContextRestored,
    );

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
  }

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    broadcastHealthMonitor.recordWebglLost();
    this.onWebglStatusChange?.(false);
  };

  private onContextRestored = () => {
    this.contextLost = false;
    try {
      this.renderer.compile(this.scene, this.camera);
    } catch {
      // ignore recompile issues during restore
    }
    broadcastHealthMonitor.recordWebglRestored();
    this.onWebglStatusChange?.(true);
  };

  public setTargetFps(fps: number): void {
    this.targetFps = Math.max(15, Math.min(60, fps));
  }

  public setVoiceMuted(muted: boolean): void {
    this.voiceMuted = muted;
  }

  public setBroadcastQuality(quality: BroadcastQualityId): void {
    if (this.isSoftwareGl) {
      this.renderer.setPixelRatio(quality === 'low' ? 0.75 : 1);
      this.renderer.shadowMap.enabled = false;
    } else if (quality === 'low') {
      this.renderer.setPixelRatio(0.85);
      this.renderer.shadowMap.enabled = false;
    } else if (quality === 'medium') {
      this.renderer.setPixelRatio(1);
      this.renderer.shadowMap.enabled = true;
    } else {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.shadowMap.enabled = true;
    }
    this.stadium.tesseract.setQualityPreset(quality);
    this.stadium.jumbotron.setQualityPreset(quality);
    this.handleResize();
  }

  public setAccessibility(reducedMotion: boolean, reducedEffects: boolean): void {
    this.reducedMotion = reducedMotion;
    this.reducedEffects = reducedEffects;
    this.stadium.tesseract.setReducedEffects(reducedEffects);
    this.stadium.jumbotron.setAccessibility(reducedMotion, reducedEffects);
    this.stadium.lightingDirector.setAccessibility(reducedMotion, reducedEffects);
  }

  private drawTifoBanner(faction: FactionId): void {
    const canvas = this.tifoTexture.image as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const meta = FACTIONS[faction];
    ctx.fillStyle = '#090f1c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = meta.primaryHex;
    ctx.fillRect(0, 0, canvas.width, 18);
    ctx.fillRect(0, canvas.height - 18, canvas.width, 18);
    ctx.strokeStyle = meta.accentHex;
    ctx.lineWidth = 5;
    ctx.strokeRect(12, 24, canvas.width - 24, canvas.height - 48);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 44px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(meta.teamName.toUpperCase(), canvas.width / 2, 92);

    ctx.fillStyle = meta.accentHex;
    ctx.font = '700 22px Inter, system-ui, sans-serif';
    ctx.fillText('LIVING CROWD TIFO · RPSN ETERNAL LEAGUE', canvas.width / 2, 138);
    this.tifoTexture.needsUpdate = true;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.dragging = true;
    this.lastPointerX = e.clientX;
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    this.lastPointerX = e.clientX;
    this.orbitYawOffset += dx * 0.0045;
  };

  private onPointerUp = () => {
    this.dragging = false;
  };

  public handleResize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.orbitYawOffset = 0;
  }

  public setFantasyIds(ids: string[]): void {
    this.fantasyIds = new Set(ids);
  }

  public setTacticalOverlayVisible(visible: boolean): void {
    this.tacticalOverlayVisible = visible;
    if (!visible) {
      for (const item of this.tacticalArrows) {
        item.group.visible = false;
      }
    }
  }

  public subscribeCommercialFeed(
    listener: (feed: ActiveBroadcastCommercialFeed) => void,
  ): () => void {
    return this.fanzoneVisuals.subscribeFeed(listener);
  }

  public refreshCommercialFeed(): void {
    void this.fanzoneVisuals.refreshFeed(
      this.latestSnapshot?.season,
      this.latestSnapshot?.matchInWeek,
    );
  }

  public recordProgrammeSponsorAcknowledgement(
    campaignId: string,
    placementId: string | null,
    fixtureId: string,
    season: number,
    programmeId: LiveMatchSnapshot['activeProgramme'],
  ): void {
    this.fanzoneVisuals.recordProgrammeAcknowledgement(
      campaignId,
      placementId,
      fixtureId,
      season,
      programmeId,
    );
  }

  public updateSnapshot(snapshot: LiveMatchSnapshot): void {
    const prevMatchId = this.latestSnapshot?.matchId;
    if (prevMatchId !== snapshot.matchId) {
      this.processedElimIds.clear();
    }
    this.latestSnapshot = snapshot;

    // Trigger VFX for newly occurred eliminations
    for (const ev of snapshot.recentEliminations) {
      if (!this.processedElimIds.has(ev.id)) {
        this.processedElimIds.add(ev.id);
        this.spawnEliminationVfx(ev);
      }
    }

    // Update stadium LED ribbon board
    this.stadium.ribbonBoard.update(
      snapshot.season,
      snapshot.week,
      snapshot.phase,
      snapshot.counts,
      snapshot.lastWinner,
      snapshot.lastMatchWasDraw,
    );

    // Ensure 3D rigs exist for all 33 athletes
    for (const ath of snapshot.athletes) {
      if (!this.athleteRigs.has(ath.id)) {
        const rig = this.athleteFactory.createAthleteRig(
          ath.faction,
          ath.number,
          !this.isSoftwareGl,
        );
        this.athleteRigs.set(ath.id, rig);
        this.scene.add(rig.root);
      }
    }
  }

  private spawnEliminationVfx(ev: EliminationEvent): void {
    // Trigger smooth faction-coloured architectural pulse in The Tesseract
    this.stadium.lightingDirector.triggerEliminationPulse(ev.killerFaction);

    if (this.reducedEffects) return;

    const vColor = _color.set(FACTIONS[ev.victimFaction].primaryHex);
    let spawned = 0;
    for (const p of this.particles) {
      if (!p.active) {
        p.active = true;
        p.life = 0;
        p.maxLife = 0.65 + Math.random() * 0.45;
        p.x = ev.x;
        p.y = 1.05 + Math.random() * 0.4;
        p.z = ev.z;
        const ang = Math.random() * Math.PI * 2;
        const spd = 3.2 + Math.random() * 5.2;
        p.vx = Math.cos(ang) * spd;
        p.vy = 3.6 + Math.random() * 4.2;
        p.vz = Math.sin(ang) * spd;
        p.rx = Math.random() * Math.PI;
        p.ry = Math.random() * Math.PI;
        p.color.copy(vColor);
        spawned += 1;
        if (spawned >= 16) break;
      }
    }

    const wave = this.shockwaves.find((s) => !s.active) ?? this.shockwaves[0];
    wave.active = true;
    wave.life = 0;
    wave.mesh.position.set(ev.x, 0.08, ev.z);
    wave.mesh.scale.setScalar(0.5);
    wave.mat.color.set(FACTIONS[ev.killerFaction].primaryHex);
    wave.mat.opacity = 0.92;
    wave.mesh.visible = true;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.scheduleNext();
  }

  private scheduleNext(): void {
    if (!this.running) return;
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 90);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (!this.running) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = (): void => {
    if (!this.running) return;
    const now = performance.now();
    const rawDeltaMs = now - this.lastTime;
    const dt = Math.min(0.08, Math.max(0.001, rawDeltaMs / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    // Step simulation callback unconditionally so 30Hz simulation stays exact even if WebGL context is restoring
    this.onFrameTick?.(dt);

    // Honor target FPS cap (e.g. 30fps for OBS 720p30 / 1080p30 capture)
    const minFrameIntervalMs = this.targetFps < 55 ? 1000 / this.targetFps - 2 : 0;
    const shouldRender =
      !this.contextLost &&
      (minFrameIntervalMs <= 0 || now - this.lastRenderTime >= minFrameIntervalMs);

    if (shouldRender) {
      const renderDeltaMs = this.lastRenderTime > 0 ? now - this.lastRenderTime : rawDeltaMs;
      this.lastRenderTime = now;
      broadcastHealthMonitor.recordFrameDelta(renderDeltaMs);

      this.updateSceneObjects(dt);
      this.updateCameraDirector(dt);

      try {
        this.renderer.render(this.scene, this.camera);
        this.gpuSampleAccum += dt;
        if (this.gpuSampleAccum >= 2.0) {
          this.gpuSampleAccum = 0;
          broadcastHealthMonitor.recordGpuMemory(
            this.renderer.info.memory.geometries,
            this.renderer.info.memory.textures,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'WebGL render failure';
        broadcastHealthMonitor.recordIncident('render_failure', msg, true);
      }
    }

    this.scheduleNext();
  };

  private updateSceneObjects(dt: number): void {
    const snap = this.latestSnapshot;

    // 1. Sync athletes
    if (snap) {
      for (const ath of snap.athletes) {
        const rig = this.athleteRigs.get(ath.id);
        if (rig) {
          this.athleteFactory.syncAthleteRig(
            rig,
            ath,
            this.fantasyIds.has(ath.id),
            dt,
          );
        }
      }

      // 1a-2. Update approved RPSN FANZONE 3D banners, jersey sponsor decals & stadium ads
      this.fanzoneVisuals.update(
        dt,
        this.elapsed,
        snap,
        this.athleteRigs,
        this.activeCameraShotLabel,
        this.reducedMotion,
      );

      // Hexagonal overtime collapse perimeter + outer warning zone
      if (snap.overtimeActive && snap.phase === 'live_match') {
        const otState = getOvertimeHexState(snap.matchClock, OVERTIME_START_SEC);
        this.stadium.updateOvertimeVisuals(
          true,
          snap.overtimeRadius,
          otState.progress,
        );
      } else {
        this.stadium.updateOvertimeVisuals(false, snap.overtimeRadius, 0);
      }

      // Optional 3D Tactical Arrows on the pitch (only visible when user enables overlay)
      let arrowIdx = 0;
      if (this.tacticalOverlayVisible && snap.phase === 'live_match') {
        for (const f of FACTION_LIST) {
          const strat = snap.strategicStates[f];
          if (!strat) continue;
          for (const aData of strat.arrows) {
            if (arrowIdx >= this.tacticalArrows.length) break;
            const dx = aData.toX - aData.fromX;
            const dz = aData.toZ - aData.fromZ;
            const len = Math.hypot(dx, dz);
            if (len < 1.8) continue;

            const item = this.tacticalArrows[arrowIdx];
            arrowIdx += 1;
            const tipLen = 1.4;
            const shaftLen = Math.max(0.5, len - tipLen);

            item.group.position.set(aData.fromX, 0.14, aData.fromZ);
            item.group.rotation.set(0, Math.atan2(dx, dz), 0);
            item.shaft.scale.set(1, 1, shaftLen);
            item.shaft.position.set(0, 0, shaftLen * 0.5);
            item.tip.position.set(0, 0, shaftLen + tipLen * 0.5);
            item.mat.color.set(FACTIONS[aData.faction].primaryHex);
            item.mat.opacity =
              aData.kind === 'execute' ? 0.88 : aData.kind === 'retreat' ? 0.62 : 0.78;
            item.group.visible = true;
          }
        }
      }
      for (let i = arrowIdx; i < this.tacticalArrows.length; i++) {
        this.tacticalArrows[i].group.visible = false;
      }

      // 1b. Update "The Hand" 3D Neutral Referee
      this.referee.update(
        dt,
        snap.refereeState,
        this.camera.position,
        snap.matchClock,
        snap.overtimeActive,
      );

      // 1b-2. Update "Mike Check" 3D Stadium Correspondent
      this.mikeCheck.update(dt, snap.mikeCheck, this.camera.position);

      // 1b-3. Cosmetic 3D prop for stylised pitch invasions / thrown souvenirs (outer touchline apron only, zero sim impact)
      const dist = snap.activeDisturbance;
      if (dist && (dist.type === 'pitch_invasion' || dist.type === 'objects_thrown')) {
        this.disturbancePropGroup.visible = true;
        const apronRadius = HEX_INRADIUS + 1.4;
        const speed = dist.type === 'pitch_invasion' ? 1.35 : 0.7;
        const ang = this.elapsed * speed;
        const hop =
          dist.type === 'pitch_invasion'
            ? Math.abs(Math.sin(this.elapsed * 9.5)) * 0.65
            : Math.abs(Math.sin(this.elapsed * 5.2)) * 1.45;
        this.disturbancePropGroup.position.set(
          Math.cos(ang) * apronRadius,
          hop,
          Math.sin(ang) * apronRadius,
        );
        this.disturbancePropGroup.rotation.y = -ang;
        this.disturbancePropGroup.rotation.z =
          dist.type === 'objects_thrown' ? this.elapsed * 4.5 : Math.sin(this.elapsed * 9.5) * 0.25;
      } else {
        this.disturbancePropGroup.visible = false;
      }

      // 1c. Cosmetic Stadium Tifo Banner (unfurls during Living Crowd tifo_display events)
      const isTifo = snap.activeFanEvent?.type === 'tifo_display';
      if (isTifo && snap.activeFanEvent?.faction) {
        if (this.lastTifoFaction !== snap.activeFanEvent.faction) {
          this.lastTifoFaction = snap.activeFanEvent.faction;
          this.drawTifoBanner(snap.activeFanEvent.faction);
        }
        this.tifoBannerMesh.visible = true;
        this.tifoBannerMat.opacity = THREE.MathUtils.damp(
          this.tifoBannerMat.opacity,
          0.95,
          5,
          dt,
        );
        this.tifoBannerMesh.position.y = 15.2 + Math.sin(this.elapsed * 2.2) * 0.35;
      } else {
        this.tifoBannerMat.opacity = THREE.MathUtils.damp(
          this.tifoBannerMat.opacity,
          0,
          6,
          dt,
        );
        if (this.tifoBannerMat.opacity < 0.02) {
          this.tifoBannerMesh.visible = false;
        }
      }
    }

    // 2. Scroll LED ribbon board slowly & update Hypercube Jumbotron + Event-Driven Lighting Director
    if (!this.reducedMotion) {
      this.stadium.ribbonBoard.texture.offset.x = (this.elapsed * 0.045) % 1;
    }
    this.stadium.jumbotron.update(dt, snap);
    this.stadium.lightingDirector.update(dt, this.elapsed, snap);

    // 3. Animate Instanced Stadium Crowd (stadium wave & hype bounce)
    const hypeNorm = snap ? snap.crowdHype / 100 : 0.35;
    const basePos = this.stadium.crowdBasePositions;
    const phases = this.stadium.crowdPhases;
    const count = this.stadium.crowdMesh.count;
    const jumpAmp = this.reducedMotion ? 0.02 : 0.06 + hypeNorm * 0.34;
    const freq = 3.2 + hypeNorm * 4.5;

    for (let i = 0; i < count; i++) {
      const bx = basePos[i * 3];
      const by = basePos[i * 3 + 1];
      const bz = basePos[i * 3 + 2];
      const hop = Math.max(0, Math.sin(this.elapsed * freq + phases[i])) * jumpAmp;
      _dummy.position.set(bx, by + hop, bz);
      _dummy.rotation.set(0, Math.atan2(-bx, -bz), 0);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      this.stadium.crowdMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.stadium.crowdMesh.instanceMatrix.needsUpdate = true;

    // 4. Animate the 3 Commentators in the 3D Broadcast Booth
    // Periodically check public read-only approved commentator manifest & apply swaps ONLY at safe phase boundaries
    this.assetManifestPollAccum += dt;
    if (this.assetManifestPollAccum >= 45) {
      this.assetManifestPollAccum = 0;
      void this.characterAssetRegistry.refreshFromPublicManifest();
    }
    if (snap) {
      this.characterAssetRegistry.applySafePhaseBoundarySwaps(snap.phase);
    }

    // Drive deterministic 12-state RPSN Character Animation Director for any active imported commentator GLBs
    this.characterAnimationDirector.updateFromSnapshot(dt, snap, {
      voiceMuted: this.voiceMuted,
      reducedMotion: this.reducedMotion,
      reducedEffects: this.reducedEffects,
    });

    const activeSpeaker: CommentatorId | null = snap?.activeSpeaker ?? null;
    (['vance', 'mara', 'brix'] as CommentatorId[]).forEach((cid) => {
      const rig = this.stadium.commentators[cid];
      const isSpeaking = activeSpeaker === cid;
      rig.tallyMat.emissiveIntensity = isSpeaking ? 2.4 : 0.12;

      // Keep existing procedural animation when commentator is in procedural fallback mode
      if (this.characterAssetRegistry.isImportedActive(cid)) {
        return;
      }

      const t = this.elapsed;
      if (isSpeaking) {
        rig.upperBody.rotation.x = THREE.MathUtils.damp(
          rig.upperBody.rotation.x,
          0.14 + Math.sin(t * 4.2) * 0.06,
          6,
          dt,
        );
        rig.head.rotation.y = Math.sin(t * 2.8) * 0.24;
        rig.head.rotation.x = Math.sin(t * 7.5) * 0.09;
        rig.leftArm.rotation.x = -0.95 + Math.sin(t * 6.0) * 0.38;
        rig.rightArm.rotation.x = -0.95 + Math.cos(t * 5.2) * 0.42;
      } else {
        // Subtle listening nods & glances toward active speaker
        const lookYaw =
          activeSpeaker === 'mara'
            ? -0.25
            : activeSpeaker === 'brix'
              ? 0.25
              : 0;
        rig.upperBody.rotation.x = THREE.MathUtils.damp(
          rig.upperBody.rotation.x,
          0.02,
          5,
          dt,
        );
        rig.head.rotation.y = THREE.MathUtils.damp(
          rig.head.rotation.y,
          cid === 'mara' ? Math.max(0, lookYaw + 0.15) : cid === 'brix' ? Math.min(0, lookYaw - 0.15) : lookYaw,
          4,
          dt,
        );
        rig.head.rotation.x = Math.sin(t * 1.6 + rig.baseX) * 0.04;
        rig.leftArm.rotation.x = THREE.MathUtils.damp(rig.leftArm.rotation.x, -0.72, 5, dt);
        rig.rightArm.rotation.x = THREE.MathUtils.damp(rig.rightArm.rotation.x, -0.72, 5, dt);
      }
    });

    // 5. Update Elimination Particles
    let particlesDirty = false;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      particlesDirty = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _dummy.position.set(0, -25, 0);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.particlesMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      p.vy -= 14 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.12, p.y + p.vy * dt);
      p.z += p.vz * dt;
      p.rx += dt * 7;
      p.ry += dt * 5;
      const scale = Math.max(0.05, 1 - p.life / p.maxLife);
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(p.rx, p.ry, 0);
      _dummy.scale.setScalar(scale);
      _dummy.updateMatrix();
      this.particlesMesh.setMatrixAt(i, _dummy.matrix);
      this.particlesMesh.setColorAt(i, p.color);
    }
    if (particlesDirty) {
      this.particlesMesh.instanceMatrix.needsUpdate = true;
      if (this.particlesMesh.instanceColor) {
        this.particlesMesh.instanceColor.needsUpdate = true;
      }
    }

    // 6. Update Elimination Shockwaves
    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.life += dt * 2.2;
      if (sw.life >= 1) {
        sw.active = false;
        sw.mesh.visible = false;
      } else {
        sw.mesh.scale.setScalar(0.6 + sw.life * 3.4);
        sw.mat.opacity = (1 - sw.life) * 0.85;
      }
    }
  }

  private updateCameraDirector(dt: number): void {
    const snap = this.latestSnapshot;
    const phase: BroadcastPhase = snap?.phase ?? 'pre_match';
    const seg = snap?.broadcastSegment ?? 'pre_match_analysis';
    const motionScale = this.reducedMotion ? 0.0 : 1.0;

    let framingMikeCheck = false;
    let activeCinematic: CinematicCameraShotId | null = null;

    // Decide effective camera shot (programme-aware in Auto mode)
    let effectiveMode: Exclude<CameraMode, 'auto'> = 'broadcast_wide';

    const isChampionshipPostMatch =
      phase === 'post_match' &&
      snap?.lastArchive !== null &&
      snap?.lastArchive !== undefined &&
      snap.lastArchive.week === snap.seasonWeeksTarget &&
      snap.lastArchive.matchInWeek === 3;

    if (this.cameraMode !== 'auto') {
      effectiveMode = this.cameraMode;
    } else if (seg === 'from_the_stands_feature' && snap?.mikeCheck?.active) {
      framingMikeCheck = true;
      effectiveMode = 'sideline_low';
    } else if (
      seg === 'the_final_cut_debate' ||
      seg === 'post_match_discussion' ||
      (phase === 'post_match' &&
        !isChampionshipPostMatch &&
        seg !== 'rpsn_legends_feature' &&
        seg !== 'league_standings' &&
        seg !== 'historical_statistics' &&
        seg !== 'next_fixture_preview' &&
        seg !== 'match_highlights' &&
        seg !== 'referee_review')
    ) {
      effectiveMode = 'analyst_booth';
    } else if (phase !== 'live_match') {
      // Pre-match, intermissions & post-match showcase all 10 cinematic Tesseract camera sequences
      this.cinematicTimer += dt;
      if (this.cinematicTimer > 6.5) {
        this.cinematicTimer = 0;
        this.cinematicShotIndex =
          (this.cinematicShotIndex + 1) % CINEMATIC_CAMERA_SHOTS.length;
        this.fanzoneVisuals.advanceBannerShowcase();
      }

      if (isChampionshipPostMatch) {
        activeCinematic = 'championship_orbit';
      } else if (seg === 'from_the_stands_feature') {
        activeCinematic = 'fan_banner_showcase';
      } else if (seg === 'sportscenter_desk' || seg === 'intermission_slate') {
        const exteriorShots: CinematicCameraShotId[] = [
          'exterior_establishing',
          'outer_cube_orbit',
          'connecting_beam_flight',
          'fan_banner_showcase',
          'inner_stadium_reveal',
        ];
        activeCinematic = exteriorShots[this.cinematicShotIndex % exteriorShots.length];
      } else if (seg === 'team_introductions') {
        const introShots: CinematicCameraShotId[] = [
          'player_tunnel_shot',
          'fan_banner_showcase',
          'grandstand_flythrough',
        ];
        activeCinematic = introShots[this.cinematicShotIndex % introShots.length];
      } else if (seg === 'pre_match_analysis') {
        const preShots: CinematicCameraShotId[] = [
          'exterior_establishing',
          'fan_banner_showcase',
          'connecting_beam_flight',
          'jumbotron_closeup',
          'commentary_booth_reveal',
          'overhead_hex_pitch',
        ];
        activeCinematic = preShots[this.cinematicShotIndex % preShots.length];
      } else if (seg === 'referee_review' || seg === 'match_highlights') {
        activeCinematic =
          this.cinematicShotIndex % 2 === 0
            ? 'jumbotron_closeup'
            : 'overhead_hex_pitch';
      } else if (seg === 'rpsn_legends_feature' || seg === 'historical_statistics') {
        const docShots: CinematicCameraShotId[] = [
          'outer_cube_orbit',
          'grandstand_flythrough',
          'fan_banner_showcase',
          'inner_stadium_reveal',
          'championship_orbit',
        ];
        activeCinematic = docShots[this.cinematicShotIndex % docShots.length];
      } else {
        activeCinematic = CINEMATIC_CAMERA_SHOTS[this.cinematicShotIndex];
      }
    } else {
      // Live match: prioritize clear, unobstructed action & tactical cameras
      this.autoCutTimer += dt;
      if (this.autoCutTimer > 7.5) {
        this.autoCutTimer = 0;
        this.autoShotIndex = (this.autoShotIndex + 1) % 4;
        this.autoSideIndex = (this.autoSideIndex + 1) % HEX_EDGES.length;
      }
      if (snap?.overtimeActive) {
        effectiveMode =
          this.autoShotIndex % 2 === 0 ? 'broadcast_wide' : 'overhead_tactical';
      } else {
        const rotation: Array<Exclude<CameraMode, 'auto'>> = [
          'broadcast_wide',
          'action_follow',
          'sideline_low',
          'overhead_tactical',
        ];
        effectiveMode = rotation[this.autoShotIndex];
      }
    }

    // Compute live action centroid & hot athlete target
    let avgX = 0;
    let avgZ = 0;
    let aliveCount = 0;
    let hotAthlete = snap?.athletes[0] ?? null;
    let bestScore = -1;

    if (snap) {
      for (const a of snap.athletes) {
        if (!a.alive) continue;
        avgX += a.x;
        avgZ += a.z;
        aliveCount += 1;
        const score =
          a.matchElims * 3 + (a.sprinting ? 1.5 : 0) + (a.attackAnim > 0 ? 4 : 0);
        if (score > bestScore) {
          bestScore = score;
          hotAthlete = a;
        }
      }
      if (aliveCount > 0) {
        avgX /= aliveCount;
        avgZ /= aliveCount;
      }
    }

    const yaw = this.orbitYawOffset;
    const t = this.elapsed * motionScale;
    const activeEdge = HEX_EDGES[this.autoSideIndex % HEX_EDGES.length];

    this.activeCameraShotLabel = activeCinematic ?? effectiveMode;

    if (activeCinematic) {
      this.applyCinematicShot(activeCinematic, t, yaw, snap);
    } else if (framingMikeCheck) {
      this.mikeCheck.getWorldFocusPoint(_camTargetLook);
      _camTargetPos.set(
        _camTargetLook.x - 4.8 + Math.sin(t * 0.4) * 0.6,
        _camTargetLook.y + 1.15,
        _camTargetLook.z - 5.2,
      );
    } else if (effectiveMode === 'analyst_booth') {
      const bc = this.stadium.boothWorldCenter;
      const speaker = snap?.activeSpeaker ?? 'vance';
      const speakerOffsetX = speaker === 'mara' ? -1.45 : speaker === 'brix' ? 1.45 : 0;
      _camTargetPos.set(
        bc.x + speakerOffsetX * 0.45 + Math.sin(t * 0.45) * 0.55,
        bc.y + 2.05,
        bc.z + 5.15,
      );
      _camTargetLook.set(bc.x + speakerOffsetX * 0.72, bc.y + 1.65, bc.z - 0.35);
    } else if (effectiveMode === 'broadcast_wide') {
      const sideBaseAngle =
        this.cameraMode === 'auto' && phase === 'live_match'
          ? Math.atan2(activeEdge.outwardNormal.x, activeEdge.outwardNormal.z)
          : 0;
      const orbitAngle =
        phase === 'pre_match'
          ? Math.sin(t * 0.22) * 0.42 + yaw
          : sideBaseAngle + yaw;
      const radius = 48.5;
      _camTargetPos.set(
        avgX * 0.16 + Math.sin(orbitAngle) * radius,
        31.5,
        avgZ * 0.16 + Math.cos(orbitAngle) * radius,
      );
      _camTargetLook.set(avgX * 0.25, 0.8, avgZ * 0.25);
    } else if (effectiveMode === 'action_follow' && hotAthlete) {
      const angle = t * 0.22 + yaw;
      _camTargetPos.set(
        hotAthlete.x + Math.sin(angle) * 15.0,
        9.4,
        hotAthlete.z + Math.cos(angle) * 15.0,
      );
      _camTargetLook.set(hotAthlete.x, 1.4, hotAthlete.z);
    } else if (effectiveMode === 'overhead_tactical') {
      const panAngle = yaw;
      const slightTilt = 4.5;
      _camTargetPos.set(
        avgX * 0.08 + Math.sin(panAngle) * slightTilt,
        74,
        avgZ * 0.08 + Math.cos(panAngle) * slightTilt,
      );
      _camTargetLook.set(avgX * 0.1, 0, avgZ * 0.1);
    } else {
      // sideline_low positioned along the active hexagonal stadium side looking across turf
      const edgeIdx =
        this.cameraMode === 'auto'
          ? this.autoSideIndex % HEX_EDGES.length
          : (((Math.round((yaw / (Math.PI / 3)) % 6) + 2) % 6) + 6) % 6;
      const sideEdge = HEX_EDGES[edgeIdx];
      const sidelineDist = HEX_INRADIUS + 2.6;
      const swayAlongEdge = Math.sin(t * 0.32) * 7.5;
      _camTargetPos.set(
        sideEdge.outwardNormal.x * sidelineDist + sideEdge.tangent.x * swayAlongEdge,
        5.5,
        sideEdge.outwardNormal.z * sidelineDist + sideEdge.tangent.z * swayAlongEdge,
      );
      _camTargetLook.set(avgX * 0.55, 1.4, avgZ * 0.55);
    }

    const dampLambda =
      effectiveMode === 'analyst_booth'
        ? 3.8
        : activeCinematic
          ? 2.1
          : 2.9;
    this.camera.position.x = THREE.MathUtils.damp(
      this.camera.position.x,
      _camTargetPos.x,
      dampLambda,
      dt,
    );
    this.camera.position.y = THREE.MathUtils.damp(
      this.camera.position.y,
      _camTargetPos.y,
      dampLambda,
      dt,
    );
    this.camera.position.z = THREE.MathUtils.damp(
      this.camera.position.z,
      _camTargetPos.z,
      dampLambda,
      dt,
    );

    _camLookCurrent.x = THREE.MathUtils.damp(
      _camLookCurrent.x,
      _camTargetLook.x,
      dampLambda + 0.8,
      dt,
    );
    _camLookCurrent.y = THREE.MathUtils.damp(
      _camLookCurrent.y,
      _camTargetLook.y,
      dampLambda + 0.8,
      dt,
    );
    _camLookCurrent.z = THREE.MathUtils.damp(
      _camLookCurrent.z,
      _camTargetLook.z,
      dampLambda + 0.8,
      dt,
    );

    this.camera.lookAt(_camLookCurrent);

    // Camera-dependent Tesseract occlusion fading & overhead Jumbotron hiding
    const isOverheadView =
      effectiveMode === 'overhead_tactical' ||
      activeCinematic === 'overhead_hex_pitch';
    this.stadium.tesseract.updateCameraOcclusion(
      this.camera.position,
      _camLookCurrent,
      isOverheadView,
      dt,
    );
    const hideJumbotron =
      isOverheadView ||
      (this.camera.position.y > 50 &&
        Math.hypot(this.camera.position.x, this.camera.position.z) < 26);
    this.stadium.jumbotron.setOverheadHidden(hideJumbotron);
  }

  /**
   * Computes camera position & look-at target for all 10 cinematic stadium sequences
   * of THE TESSERACT during pre-match, intermissions, and post-match broadcasts.
   */
  private applyCinematicShot(
    shot: CinematicCameraShotId,
    t: number,
    yaw: number,
    snap: LiveMatchSnapshot | null,
  ): void {
    switch (shot) {
      case 'exterior_establishing': {
        const ang = 0.62 + Math.sin(t * 0.14) * 0.18 + yaw;
        _camTargetPos.set(Math.sin(ang) * 148, 56, Math.cos(ang) * 148);
        _camTargetLook.set(0, 26, 0);
        break;
      }
      case 'outer_cube_orbit': {
        const ang = t * 0.14 + 0.4 + yaw;
        _camTargetPos.set(Math.sin(ang) * 126, 46 + Math.sin(t * 0.25) * 6, Math.cos(ang) * 126);
        _camTargetLook.set(0, 22, 0);
        break;
      }
      case 'connecting_beam_flight': {
        // Glide cleanly alongside connecting beam #6 (SE upper diagonal beam) toward the inner cube
        const beamMid = this.stadium.tesseract.connectingBeamMidpoints[6];
        const sweep = 0.5 + 0.5 * Math.sin(t * 0.45);
        _camTargetPos.set(
          beamMid.x * (1.28 - sweep * 0.42) + 6,
          beamMid.y * (1.06 - sweep * 0.22) - 4,
          beamMid.z * (1.28 - sweep * 0.42) - 6,
        );
        _camTargetLook.set(0, 14, 0);
        break;
      }
      case 'inner_stadium_reveal': {
        const ang = 0.25 + Math.sin(t * 0.22) * 0.25 + yaw;
        const descent = 0.5 + 0.5 * Math.cos(t * 0.35);
        _camTargetPos.set(
          Math.sin(ang) * (54 - descent * 14),
          38 - descent * 20,
          Math.cos(ang) * (54 - descent * 14),
        );
        _camTargetLook.set(0, 4, 0);
        break;
      }
      case 'overhead_hex_pitch': {
        _camTargetPos.set(Math.sin(yaw) * 4, 76, Math.cos(yaw) * 4);
        _camTargetLook.set(0, 0, 0);
        break;
      }
      case 'grandstand_flythrough': {
        const stands = this.stadium.grandstandFocusPoints;
        const standIdx = Math.floor((t * 0.18) % stands.length + stands.length) % stands.length;
        const focus = stands[standIdx] ?? stands[0];
        const ang = Math.atan2(focus.x, focus.z) + Math.sin(t * 0.35) * 0.22;
        _camTargetPos.set(Math.sin(ang) * 20.5, 11.5, Math.cos(ang) * 20.5);
        _camTargetLook.set(focus.x, focus.y + 1.2, focus.z);
        break;
      }
      case 'jumbotron_closeup': {
        const jc = this.stadium.jumbotron.worldCenter;
        const ang = t * 0.22 + 0.42 + yaw;
        _camTargetPos.set(
          jc.x + Math.sin(ang) * 20.5,
          jc.y - 2.2 + Math.sin(t * 0.3) * 1.4,
          jc.z + Math.cos(ang) * 20.5,
        );
        _camTargetLook.set(jc.x, jc.y, jc.z);
        break;
      }
      case 'player_tunnel_shot': {
        const factions: FactionId[] = ['rock', 'paper', 'scissors'];
        const f = factions[Math.floor(this.cinematicShotIndex) % 3];
        const tPt = this.stadium.tunnelFocusPoints[f];
        const dirX = -tPt.x;
        const dirZ = -tPt.z;
        const len = Math.hypot(dirX, dirZ) || 1;
        const nx = dirX / len;
        const nz = dirZ / len;
        const push = 12.5 - Math.sin(t * 0.35) * 2.5;
        _camTargetPos.set(tPt.x + nx * push, 3.6, tPt.z + nz * push);
        _camTargetLook.set(tPt.x, 2.3, tPt.z);
        break;
      }
      case 'commentary_booth_reveal': {
        const bc = this.stadium.boothWorldCenter;
        _camTargetPos.set(
          bc.x + Math.sin(t * 0.35) * 3.8,
          bc.y + 2.4,
          bc.z + 9.5,
        );
        _camTargetLook.set(bc.x, bc.y + 1.8, bc.z);
        break;
      }
      case 'championship_orbit': {
        const ang = t * 0.24 + yaw;
        const pulseR = 62 + Math.sin(t * 0.35) * 12;
        _camTargetPos.set(
          Math.sin(ang) * pulseR,
          34 + Math.cos(t * 0.28) * 10,
          Math.cos(ang) * pulseR,
        );
        _camTargetLook.set(0, snap?.phase === 'post_match' ? 16 : 12, 0);
        break;
      }
      case 'fan_banner_showcase': {
        const bannerTarget = this.fanzoneVisuals.getActiveBannerShowcaseTarget();
        if (bannerTarget) {
          _camTargetPos.set(
            bannerTarget.cameraPos.x + Math.sin(t * 0.45) * 1.4,
            bannerTarget.cameraPos.y + Math.cos(t * 0.35) * 0.5,
            bannerTarget.cameraPos.z + Math.cos(t * 0.45) * 1.4,
          );
          _camTargetLook.copy(bannerTarget.lookAt);
        } else {
          const stands = this.stadium.grandstandFocusPoints;
          const focus = stands[0] ?? new THREE.Vector3(0, 5, -24);
          _camTargetPos.set(focus.x * 0.45, 9.5, focus.z * 0.45);
          _camTargetLook.copy(focus);
        }
        break;
      }
    }
  }

  public dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.removeEventListener(
      'webglcontextlost',
      this.onContextLost,
    );
    this.renderer.domElement.removeEventListener(
      'webglcontextrestored',
      this.onContextRestored,
    );
    this.characterAssetRegistry.dispose();
    this.characterAnimationDirector.dispose();
    this.fanzoneVisuals.dispose();
    this.referee.dispose();
    this.mikeCheck.dispose();
    this.disturbancePropGeos.forEach((g) => g.dispose());
    this.disturbancePropMats.forEach((m) => m.dispose());
    this.tifoTexture.dispose();
    this.tifoBannerMesh.geometry.dispose();
    this.tifoBannerMat.dispose();
    this.stadium.dispose();
    this.athleteFactory.dispose();
    this.particlesMesh.geometry.dispose();
    (this.particlesMesh.material as THREE.Material).dispose();
    this.shockwaves.forEach((s) => {
      s.mesh.geometry.dispose();
      s.mat.dispose();
    });
    if (this.tacticalArrows.length > 0) {
      this.tacticalArrows[0].shaft.geometry.dispose();
      this.tacticalArrows[0].tip.geometry.dispose();
      this.tacticalArrows.forEach((a) => a.mat.dispose());
    }
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
