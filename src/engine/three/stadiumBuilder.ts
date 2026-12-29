import * as THREE from 'three';
import { CommentatorId, FactionId } from '../../types/league';
import {
  FACTION_SECTORS,
  getHexVertices,
  HEX_CIRCUMRADIUS,
  HEX_EDGES,
  HEX_SIDE_LENGTH,
  HEX_VERTICES,
} from '../simulation/arenaGeometry';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import {
  createDeskLogoTexture,
  createTurfTexture,
  DynamicRibbonBoard,
  loadTesseractEmblemTexture,
  loadTesseractLogoTexture,
  TESSERACT_LOGO_ASPECT,
  TURF_UV_HALF_EXTENT,
} from './stadiumTextures';
import { HypercubeJumbotron } from './hypercubeJumbotron';
import { StadiumLightingDirector } from './stadiumLightingDirector';
import {
  buildTesseractArchitecture,
  TESSERACT_DIMENSIONS,
  TesseractArchitectureResources,
} from './tesseractArchitecture';

export interface CommentatorRig {
  id: CommentatorId;
  root: THREE.Group;
  upperBody: THREE.Group;
  importedSlot: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  tallyLight: THREE.Mesh;
  tallyMat: THREE.MeshStandardMaterial;
  baseX: number;
}

export interface CommercialBannerAnchor {
  position: THREE.Vector3;
  rotationY: number;
  width: number;
  height: number;
  faction: FactionId;
  standIndex: number;
  inwardNormal: THREE.Vector3;
}

export interface CrowdSeatAnchor {
  position: THREE.Vector3;
  rotationY: number;
  faction: FactionId;
  standIndex: number;
}

export interface StadiumResources {
  group: THREE.Group;
  ribbonBoard: DynamicRibbonBoard;
  crowdMesh: THREE.InstancedMesh;
  crowdBasePositions: Float32Array;
  crowdPhases: Float32Array;
  overtimeHexBorder: THREE.Mesh;
  overtimeHexBorderMat: THREE.MeshBasicMaterial;
  overtimeWarningZone: THREE.Mesh;
  overtimeWarningMat: THREE.MeshBasicMaterial;
  updateOvertimeVisuals: (
    active: boolean,
    circumradius: number,
    progress: number,
  ) => void;
  commentators: Record<CommentatorId, CommentatorRig>;
  boothWorldCenter: THREE.Vector3;
  boothBackdropMat: THREE.MeshStandardMaterial;
  tesseract: TesseractArchitectureResources;
  jumbotron: HypercubeJumbotron;
  lightingDirector: StadiumLightingDirector;
  grandstandFocusPoints: THREE.Vector3[];
  grandstandRailingAnchors: CommercialBannerAnchor[];
  grandstandUpperAnchors: CommercialBannerAnchor[];
  crowdSeatAnchors: CrowdSeatAnchor[];
  tunnelFocusPoints: Record<FactionId, THREE.Vector3>;
  dispose: () => void;
}

const _dummy = new THREE.Object3D();
const _otAmber = new THREE.Color(0xf59e0b);
const _otRed = new THREE.Color(0xef4444);
const _otZoneAmber = new THREE.Color(0xd97706);
const _otZoneRed = new THREE.Color(0xdc2626);

/**
 * Builds an exact regular hexagonal planar mesh in the XZ plane (y = 0, +Y normal)
 * with UVs aligned identically to `createTurfTexture`.
 */
function createHexPitchGeometry(circumradius: number): THREE.BufferGeometry {
  const verts = getHexVertices(circumradius);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const span = TURF_UV_HALF_EXTENT * 2;

  const pushVertex = (wx: number, wz: number) => {
    positions.push(wx, 0, wz);
    normals.push(0, 1, 0);
    uvs.push(
      (wx + TURF_UV_HALF_EXTENT) / span,
      1 - (wz + TURF_UV_HALF_EXTENT) / span,
    );
  };

  // Upward +Y winding: (center, v_{k+1}, v_k)
  for (let k = 0; k < 6; k++) {
    const vCurr = verts[k];
    const vNext = verts[(k + 1) % 6];
    pushVertex(0, 0);
    pushVertex(vNext.x, vNext.z);
    pushVertex(vCurr.x, vCurr.z);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a flat hexagonal ring mesh in the XZ plane between `innerRadius` and `outerRadius`.
 * Used for both the glowing overtime hexagonal perimeter and the dynamic outer warning zone.
 */
function createHexRingGeometry(
  innerRadius: number,
  outerRadius: number,
): THREE.BufferGeometry {
  const innerVerts = getHexVertices(innerRadius);
  const outerVerts = getHexVertices(outerRadius);

  // 12 vertices: 0..5 = outer hexagon, 6..11 = inner hexagon
  const positions = new Float32Array(12 * 3);
  const normals = new Float32Array(12 * 3);
  for (let k = 0; k < 6; k++) {
    positions[k * 3] = outerVerts[k].x;
    positions[k * 3 + 1] = 0;
    positions[k * 3 + 2] = outerVerts[k].z;
    normals[k * 3 + 1] = 1;

    const ik = k + 6;
    positions[ik * 3] = innerVerts[k].x;
    positions[ik * 3 + 1] = 0;
    positions[ik * 3 + 2] = innerVerts[k].z;
    normals[ik * 3 + 1] = 1;
  }

  const indices: number[] = [];
  for (let k = 0; k < 6; k++) {
    const kn = (k + 1) % 6;
    const o0 = k;
    const o1 = kn;
    const i0 = k + 6;
    const i1 = kn + 6;
    // Upward +Y winding
    indices.push(o0, i0, o1);
    indices.push(i0, i1, o1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds an extruded regular hexagonal prism matching `HEX_VERTICES` in XZ.
 */
function createHexPrismGeometry(
  circumradius: number,
  height: number,
): THREE.BufferGeometry {
  const verts = getHexVertices(circumradius);
  const shape = new THREE.Shape();
  // When rotated by rotation.x = -Math.PI/2, shape (x, y) maps to world (x, 0, -y)
  verts.forEach((v, i) => {
    if (i === 0) shape.moveTo(v.x, -v.z);
    else shape.lineTo(v.x, -v.z);
  });
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function buildChampionshipStadium(
  maxAnisotropy: number,
  isSoftwareGl: boolean,
): StadiumResources {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Vast outer twilight stadium plaza ground
  const outerGroundGeo = new THREE.CircleGeometry(225, 48);
  const outerGroundMat = new THREE.MeshStandardMaterial({
    color: 0x0a111f,
    roughness: 0.94,
    metalness: 0.05,
  });
  const outerGround = new THREE.Mesh(outerGroundGeo, outerGroundMat);
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.22;
  outerGround.receiveShadow = true;
  group.add(outerGround);
  disposables.push(outerGroundGeo, outerGroundMat);

  // Hexagonal concrete pitch apron surrounding all 6 sides cleanly
  const apronGeo = createHexPrismGeometry(HEX_CIRCUMRADIUS + 7.2, 0.22);
  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x1a2436,
    roughness: 0.86,
    metalness: 0.12,
  });
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.position.y = -0.23;
  apron.receiveShadow = true;
  group.add(apron);
  disposables.push(apronGeo, apronMat);

  // 2. Regular Hexagonal Championship Turf Pitch (y = 0)
  const turfHandle = createTurfTexture(maxAnisotropy);
  const turfTex = turfHandle.texture;
  const turfGeo = createHexPitchGeometry(HEX_CIRCUMRADIUS);
  const turfMat = new THREE.MeshStandardMaterial({
    map: turfTex,
    roughness: 0.86,
    metalness: 0.04,
  });
  const turf = new THREE.Mesh(turfGeo, turfMat);
  turf.position.y = 0.0;
  turf.receiveShadow = true;
  group.add(turf);
  disposables.push(turfTex, turfGeo, turfMat);

  // 3. Hexagonal Overtime Collapse Visuals (glowing amber->red perimeter + outer warning zone)
  const otBorderGeo = createHexRingGeometry(0.968, 1.0);
  const overtimeHexBorderMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const overtimeHexBorder = new THREE.Mesh(otBorderGeo, overtimeHexBorderMat);
  overtimeHexBorder.position.y = 0.06;
  overtimeHexBorder.visible = false;
  group.add(overtimeHexBorder);
  disposables.push(otBorderGeo, overtimeHexBorderMat);

  const otWarningGeo = createHexRingGeometry(
    HEX_CIRCUMRADIUS * 0.99,
    HEX_CIRCUMRADIUS,
  );
  const overtimeWarningMat = new THREE.MeshBasicMaterial({
    color: 0xd97706,
    transparent: true,
    opacity: 0.18,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const overtimeWarningZone = new THREE.Mesh(otWarningGeo, overtimeWarningMat);
  overtimeWarningZone.position.y = 0.03;
  overtimeWarningZone.visible = false;
  group.add(overtimeWarningZone);
  disposables.push(otWarningGeo, overtimeWarningMat);

  const updateOvertimeVisuals = (
    active: boolean,
    circumradius: number,
    progress: number,
  ): void => {
    if (!active) {
      overtimeHexBorder.visible = false;
      overtimeWarningZone.visible = false;
      return;
    }

    const clampedR = Math.max(1.2, Math.min(HEX_CIRCUMRADIUS, circumradius));
    const p = Math.max(0, Math.min(1, progress));

    // Scale glowing hexagonal border to exact simulation overtime circumradius
    overtimeHexBorder.visible = true;
    overtimeHexBorder.scale.set(clampedR, 1, clampedR);
    overtimeHexBorderMat.color.lerpColors(_otAmber, _otRed, p);
    overtimeHexBorderMat.opacity = 0.82 + p * 0.15;

    // Update inner 6 vertices of outer warning zone in-place (zero allocations)
    const showZone = clampedR < HEX_CIRCUMRADIUS - 0.15;
    overtimeWarningZone.visible = showZone;
    if (showZone) {
      const posAttr = otWarningGeo.getAttribute(
        'position',
      ) as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const scale = clampedR / HEX_CIRCUMRADIUS;
      for (let k = 0; k < 6; k++) {
        const idx = (k + 6) * 3;
        arr[idx] = HEX_VERTICES[k].x * scale;
        arr[idx + 2] = HEX_VERTICES[k].z * scale;
      }
      posAttr.needsUpdate = true;
      overtimeWarningMat.color.lerpColors(_otZoneAmber, _otZoneRed, p);
      overtimeWarningMat.opacity = 0.12 + p * 0.16;
    }
  };

  // 4. Shared Architectural Materials
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.88,
    metalness: 0.14,
  });
  const darkConcreteMat = new THREE.MeshStandardMaterial({
    color: 0x121a29,
    roughness: 0.9,
    metalness: 0.1,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.36,
    metalness: 0.78,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x162032,
    roughness: 0.54,
    metalness: 0.45,
  });
  const tunnelInteriorMat = new THREE.MeshStandardMaterial({
    color: 0x05080f,
    roughness: 0.96,
    metalness: 0.02,
  });
  const factionTrimMats: Record<FactionId, THREE.MeshStandardMaterial> = {
    rock: new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.45,
      metalness: 0.35,
    }),
    paper: new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.42,
      metalness: 0.3,
    }),
    scissors: new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.42,
      metalness: 0.3,
    }),
  };
  disposables.push(
    concreteMat,
    darkConcreteMat,
    steelMat,
    roofMat,
    tunnelInteriorMat,
    factionTrimMats.rock,
    factionTrimMats.paper,
    factionTrimMats.scissors,
  );

  // 5. Six-Sided LED Perimeter Ribbon Boards
  const ribbonBoard = new DynamicRibbonBoard(maxAnisotropy);
  const ribbonMat = new THREE.MeshStandardMaterial({
    map: ribbonBoard.texture,
    emissive: 0xffffff,
    emissiveMap: ribbonBoard.texture,
    emissiveIntensity: 0.7,
    roughness: 0.3,
    metalness: 0.1,
  });
  const ribbonH = 1.42;
  const ribbonW = HEX_SIDE_LENGTH - 1.2;
  const ribbonGeo = new THREE.BoxGeometry(ribbonW, ribbonH, 0.42);
  const ribbonBackingGeo = new THREE.BoxGeometry(ribbonW + 0.4, 0.22, 0.6);
  disposables.push(ribbonMat, ribbonGeo, ribbonBackingGeo);

  for (const edge of HEX_EDGES) {
    const boardGroup = new THREE.Group();
    boardGroup.position.set(
      edge.midpoint.x + edge.outwardNormal.x * 1.55,
      0,
      edge.midpoint.z + edge.outwardNormal.z * 1.55,
    );
    boardGroup.rotation.y = edge.meshRotationY;

    const boardMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
    boardMesh.position.y = ribbonH * 0.5 + 0.08;
    const baseCurb = new THREE.Mesh(ribbonBackingGeo, darkConcreteMat);
    baseCurb.position.y = 0.08;
    boardGroup.add(boardMesh, baseCurb);
    group.add(boardGroup);
  }

  // 6. Six Identical Multi-Level Geometric Spectator Grandstands integrated into The Tesseract's Inner Cube
  // Equal seating capacity (6 stands x 6 tiers x 14 seats = 504 total, 168 per faction) & unobstructed sightlines.
  const tierCount = 6;
  const seatsPerRow = 14;
  const crowdSlots: Array<{ x: number; y: number; z: number; faction: FactionId }> =
    [];
  const grandstandFocusPoints: THREE.Vector3[] = [];

  // Shared materials for glass walkways, railings, banners & illuminated vomitory entrances
  const standGlassRailMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc,
    roughness: 0.14,
    metalness: 0.28,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const stairStepMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.78,
    metalness: 0.22,
  });
  const entranceGlowMats: Record<FactionId, THREE.MeshStandardMaterial> = {
    rock: new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: new THREE.Color(0x94a3b8),
      emissiveIntensity: 1.1,
      roughness: 0.25,
    }),
    paper: new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.25,
      roughness: 0.25,
    }),
    scissors: new THREE.MeshStandardMaterial({
      color: 0xffe4e6,
      emissive: new THREE.Color(0xf43f5e),
      emissiveIntensity: 1.25,
      roughness: 0.25,
    }),
  };
  disposables.push(
    standGlassRailMat,
    stairStepMat,
    entranceGlowMats.rock,
    entranceGlowMats.paper,
    entranceGlowMats.scissors,
  );

  // Pre-build shared geometries for all 6 identical stands
  const tierStepH = 1.24;
  const tierDepth = 2.08;
  const baseStandDist = 3.45;
  const tierGeos: THREE.BoxGeometry[] = [];
  for (let t = 0; t < tierCount; t++) {
    const tierW = HEX_SIDE_LENGTH - 4.2 + t * 1.02;
    const g = new THREE.BoxGeometry(tierW, tierStepH, tierDepth);
    tierGeos.push(g);
    disposables.push(g);
  }

  const fasciaTrimGeo = new THREE.BoxGeometry(HEX_SIDE_LENGTH - 4.4, 0.22, 0.18);
  const frontGlassRailGeo = new THREE.BoxGeometry(HEX_SIDE_LENGTH - 4.4, 0.85, 0.08);
  const midWalkwayGeo = new THREE.BoxGeometry(HEX_SIDE_LENGTH - 0.6, 0.34, 1.85);
  const midRailGeo = new THREE.BoxGeometry(HEX_SIDE_LENGTH - 0.8, 0.92, 0.08);
  const stairBlockGeo = new THREE.BoxGeometry(1.45, tierStepH * 0.55, tierDepth * 0.96);
  const bannerGeo = new THREE.BoxGeometry(4.4, 1.55, 0.08);
  const vomitoryFrameGeo = new THREE.BoxGeometry(3.4, 2.35, 0.55);
  const vomitoryVoidGeo = new THREE.BoxGeometry(2.5, 1.95, 0.62);
  const vomitoryGlowGeo = new THREE.BoxGeometry(3.55, 0.18, 0.64);
  const backWallW = HEX_SIDE_LENGTH + 2.8;
  const backWallH = tierCount * tierStepH + 5.2;
  const backWallGeo = new THREE.BoxGeometry(backWallW, backWallH, 0.85);
  const upperDeckSoffitGeo = new THREE.BoxGeometry(backWallW + 1.0, 0.42, 6.2);
  const roofTrimGeo = new THREE.BoxGeometry(backWallW + 1.0, 0.22, 0.26);
  const backPillarGeo = new THREE.BoxGeometry(0.62, backWallH + 0.8, 0.8);
  const tieStrutGeo = new THREE.BoxGeometry(0.42, 0.42, 5.4);
  disposables.push(
    fasciaTrimGeo,
    frontGlassRailGeo,
    midWalkwayGeo,
    midRailGeo,
    stairBlockGeo,
    bannerGeo,
    vomitoryFrameGeo,
    vomitoryVoidGeo,
    vomitoryGlowGeo,
    backWallGeo,
    upperDeckSoffitGeo,
    roofTrimGeo,
    backPillarGeo,
    tieStrutGeo,
  );

  // Deterministic PRNG for crowd color & jitter (keeps visual state clean & reproducible)
  let crowdRng = 9021077;
  const nextCrowdRand = () => {
    crowdRng = (crowdRng * 1664525 + 1013904223) >>> 0;
    return crowdRng / 4294967296;
  };

  const grandstandRailingAnchors: CommercialBannerAnchor[] = [];
  const grandstandUpperAnchors: CommercialBannerAnchor[] = [];
  const crowdSeatAnchors: CrowdSeatAnchor[] = [];

  for (let standIdx = 0; standIdx < HEX_EDGES.length; standIdx++) {
    const edge = HEX_EDGES[standIdx];
    const standGroup = new THREE.Group();
    standGroup.position.set(edge.midpoint.x, 0, edge.midpoint.z);
    standGroup.rotation.y = edge.meshRotationY;

    const accentMat = factionTrimMats[edge.faction];
    const glowMat = entranceGlowMats[edge.faction];

    // Record world-space focus point for grandstand fly-through & fan camera targeting
    grandstandFocusPoints.push(
      new THREE.Vector3(
        edge.midpoint.x + edge.outwardNormal.x * 8.5,
        5.4,
        edge.midpoint.z + edge.outwardNormal.z * 8.5,
      ),
    );

    // Record physically flush lower-concourse railing banner anchor facing inward toward the pitch
    const railLocalZ = baseStandDist - tierDepth * 0.54;
    const railLocalY = tierStepH * 0.5 + 0.28 + tierStepH * 0.85;
    grandstandRailingAnchors.push({
      position: new THREE.Vector3(
        edge.midpoint.x + edge.outwardNormal.x * railLocalZ,
        railLocalY,
        edge.midpoint.z + edge.outwardNormal.z * railLocalZ,
      ),
      rotationY: Math.atan2(-edge.outwardNormal.x, -edge.outwardNormal.z),
      width: 9.2,
      height: 1.55,
      faction: edge.faction,
      standIndex: standIdx,
      inwardNormal: new THREE.Vector3(-edge.outwardNormal.x, 0, -edge.outwardNormal.z),
    });

    for (let t = 0; t < tierCount; t++) {
      // Split seating into Lower Bowl (t = 0..2) and Upper Geometric Deck (t = 3..5) separated by mid-concourse walkway
      const upperDeckOffsetZ = t >= 3 ? 1.35 : 0;
      const upperDeckOffsetY = t >= 3 ? 0.45 : 0;
      const localZ = baseStandDist + t * tierDepth + upperDeckOffsetZ;
      const y = tierStepH * (t + 0.5) + 0.28 + upperDeckOffsetY;
      const tierW = HEX_SIDE_LENGTH - 4.2 + t * 1.02;

      const tierMesh = new THREE.Mesh(tierGeos[t], concreteMat);
      tierMesh.position.set(0, y, localZ);
      tierMesh.receiveShadow = true;
      standGroup.add(tierMesh);

      // Two symmetric vertical geometric staircases ascending each stand
      for (const stairSide of [-1, 1]) {
        const stairX = stairSide * (tierW * 0.26);
        const stairStep = new THREE.Mesh(stairBlockGeo, stairStepMat);
        stairStep.position.set(stairX, y + tierStepH * 0.28, localZ - 0.08);
        standGroup.add(stairStep);
      }

      if (t === 0) {
        const frontTrim = new THREE.Mesh(fasciaTrimGeo, accentMat);
        frontTrim.position.set(0, y + tierStepH * 0.35, localZ - tierDepth * 0.52);
        const frontGlass = new THREE.Mesh(frontGlassRailGeo, standGlassRailMat);
        frontGlass.position.set(0, y + tierStepH * 0.85, localZ - tierDepth * 0.5);
        standGroup.add(frontTrim, frontGlass);
      }

      // Populate equal seating slots on every tier of every stand
      const usableW = tierW - 2.6;
      for (let s = 0; s < seatsPerRow; s++) {
        const frac = (s + 0.5) / seatsPerRow - 0.5;
        const localX = frac * usableW;
        const localY = y + tierStepH * 0.5 + 0.42;

        // Transform local (localX along edge.tangent, localZ along edge.outwardNormal) to world
        const worldX =
          edge.midpoint.x +
          edge.tangent.x * localX +
          edge.outwardNormal.x * localZ;
        const worldZ =
          edge.midpoint.z +
          edge.tangent.z * localX +
          edge.outwardNormal.z * localZ;

        const fPick: FactionId =
          nextCrowdRand() < 0.74
            ? edge.faction
            : FACTION_LIST[Math.floor(nextCrowdRand() * 3)];
        crowdSlots.push({ x: worldX, y: localY, z: worldZ, faction: fPick });

        // Capture a distributed set of real spectator seat anchors for Fan Wall placards & flags
        if ((t === 1 || t === 4) && (s === 3 || s === 7 || s === 10)) {
          crowdSeatAnchors.push({
            position: new THREE.Vector3(worldX, localY, worldZ),
            rotationY: Math.atan2(-edge.outwardNormal.x, -edge.outwardNormal.z),
            faction: edge.faction,
            standIndex: standIdx,
          });
        }
      }
    }

    // Mid-level geometric glass concourse walkway + railing + illuminated vomitory entrance
    const midWalkZ = baseStandDist + 3 * tierDepth + 0.2;
    const midWalkY = tierStepH * 3.1 + 0.35;
    const midWalkway = new THREE.Mesh(midWalkwayGeo, darkConcreteMat);
    midWalkway.position.set(0, midWalkY, midWalkZ);
    const midRail = new THREE.Mesh(midRailGeo, standGlassRailMat);
    midRail.position.set(0, midWalkY + 0.62, midWalkZ - 0.88);
    standGroup.add(midWalkway, midRail);

    // Back structural wall integrated with illuminated geometric spectator entrances & supporter banners
    const backZ = baseStandDist + tierCount * tierDepth + 2.0;
    const backWall = new THREE.Mesh(backWallGeo, roofMat);
    backWall.position.set(0, backWallH * 0.5, backZ);
    standGroup.add(backWall);

    // Two illuminated spectator concourse entrances on the upper back concourse
    for (const portalX of [-5.8, 5.8]) {
      const vFrame = new THREE.Mesh(vomitoryFrameGeo, steelMat);
      vFrame.position.set(portalX, backWallH - 3.0, backZ - 0.42);
      const vVoid = new THREE.Mesh(vomitoryVoidGeo, tunnelInteriorMat);
      vVoid.position.set(portalX, backWallH - 3.15, backZ - 0.45);
      const vGlow = new THREE.Mesh(vomitoryGlowGeo, glowMat);
      vGlow.position.set(portalX, backWallH - 1.82, backZ - 0.46);
      standGroup.add(vFrame, vVoid, vGlow);
    }

    // Compact geometric upper gallery soffit (leaves open vertical sightlines up into The Tesseract!)
    const soffitZ = backZ - 2.4;
    const soffitY = backWallH + 0.15;
    const soffit = new THREE.Mesh(upperDeckSoffitGeo, roofMat);
    soffit.position.set(0, soffitY, soffitZ);
    standGroup.add(soffit);

    const roofTrim = new THREE.Mesh(roofTrimGeo, glowMat);
    roofTrim.position.set(0, soffitY - 0.14, soffitZ - 3.05);
    standGroup.add(roofTrim);

    // Supporter banners hung symmetrically beneath the upper gallery fascia + record world anchors
    for (const bx of [-7.8, 0, 7.8]) {
      const banner = new THREE.Mesh(bannerGeo, accentMat);
      banner.position.set(bx, soffitY - 1.12, soffitZ - 2.6);
      standGroup.add(banner);

      const bLocalZ = soffitZ - 2.75;
      grandstandUpperAnchors.push({
        position: new THREE.Vector3(
          edge.midpoint.x + edge.tangent.x * bx + edge.outwardNormal.x * bLocalZ,
          soffitY - 1.12,
          edge.midpoint.z + edge.tangent.z * bx + edge.outwardNormal.z * bLocalZ,
        ),
        rotationY: Math.atan2(-edge.outwardNormal.x, -edge.outwardNormal.z),
        width: 5.8,
        height: 2.05,
        faction: edge.faction,
        standIndex: standIdx,
        inwardNormal: new THREE.Vector3(-edge.outwardNormal.x, 0, -edge.outwardNormal.z),
      });
    }

    // 4 structural steel rear columns + outward tie-in struts linking stands toward the inner cube frame
    [-0.39, -0.13, 0.13, 0.39].forEach((f) => {
      const rx = f * backWallW;
      const pillar = new THREE.Mesh(backPillarGeo, steelMat);
      pillar.position.set(rx, backWallH * 0.5, backZ + 0.35);
      standGroup.add(pillar);

      const tie = new THREE.Mesh(tieStrutGeo, steelMat);
      tie.position.set(rx, soffitY - 0.2, backZ + 2.7);
      standGroup.add(tie);
    });

    group.add(standGroup);
  }

  // 7. Three Symmetric Illuminated Geometric Player Entrance Tunnels (Rock N, Paper SE, Scissors SW)
  const tunnelArchTopGeo = new THREE.BoxGeometry(5.6, 0.95, 3.8);
  const tunnelWallGeo = new THREE.BoxGeometry(0.85, 3.4, 3.8);
  const tunnelVoidGeo = new THREE.BoxGeometry(3.8, 2.95, 3.0);
  const tunnelAccentGeo = new THREE.BoxGeometry(4.8, 0.28, 0.24);
  const tunnelPillarGlowGeo = new THREE.BoxGeometry(0.22, 3.1, 0.22);
  disposables.push(
    tunnelArchTopGeo,
    tunnelWallGeo,
    tunnelVoidGeo,
    tunnelAccentGeo,
    tunnelPillarGlowGeo,
  );

  const tunnelFocusPoints: Record<FactionId, THREE.Vector3> = {
    rock: new THREE.Vector3(),
    paper: new THREE.Vector3(),
    scissors: new THREE.Vector3(),
  };

  for (const faction of FACTION_LIST) {
    const sec = FACTION_SECTORS[faction];
    const tunnelDist = HEX_CIRCUMRADIUS + 4.4;
    const tunnelGroup = new THREE.Group();
    const tx = sec.outwardDir.x * tunnelDist;
    const tz = sec.outwardDir.z * tunnelDist;
    tunnelGroup.position.set(tx, 0, tz);
    // Align local +Z along outwardDir so local -Z opens directly onto the pitch
    tunnelGroup.rotation.y = Math.atan2(sec.outwardDir.x, sec.outwardDir.z);

    tunnelFocusPoints[faction].set(tx, 2.1, tz);

    const leftWall = new THREE.Mesh(tunnelWallGeo, darkConcreteMat);
    leftWall.position.set(-2.3, 1.7, 0);
    const rightWall = new THREE.Mesh(tunnelWallGeo, darkConcreteMat);
    rightWall.position.set(2.3, 1.7, 0);
    const lintel = new THREE.Mesh(tunnelArchTopGeo, concreteMat);
    lintel.position.set(0, 3.65, 0);
    const cavity = new THREE.Mesh(tunnelVoidGeo, tunnelInteriorMat);
    cavity.position.set(0, 1.48, 0.35);
    const trim = new THREE.Mesh(tunnelAccentGeo, entranceGlowMats[faction]);
    trim.position.set(0, 3.65, -1.92);
    const sideGlowL = new THREE.Mesh(tunnelPillarGlowGeo, entranceGlowMats[faction]);
    sideGlowL.position.set(-1.95, 1.65, -1.92);
    const sideGlowR = new THREE.Mesh(tunnelPillarGlowGeo, entranceGlowMats[faction]);
    sideGlowR.position.set(1.95, 1.65, -1.92);

    tunnelGroup.add(leftWall, rightWall, lintel, cavity, trim, sideGlowL, sideGlowR);
    group.add(tunnelGroup);
  }

  // 8. THE TESSERACT — Projected 4D Hypercube Architectural Exoskeleton, Suspended Hypercube Jumbotron & Lighting Director
  const tesseract = buildTesseractArchitecture(isSoftwareGl);
  group.add(tesseract.group);

  const jumbotron = new HypercubeJumbotron(maxAnisotropy);
  group.add(jumbotron.group);

  const lightingDirector = new StadiumLightingDirector(
    tesseract.lightingTargets,
    jumbotron,
  );

  // 8b. Official Tesseract PNG Emblem & Stadium Logo loaded via Three.js TextureLoader
  // Emblem: hexagonal pitch center + Jumbotron scoreboard screens.
  // Stadium Logo (2000x1520): 4-sided stadium exterior signage + Jumbotron Championship Ceremonies.
  let stadiumDisposed = false;
  const emblemTex = loadTesseractEmblemTexture(maxAnisotropy, (_tex, img) => {
    if (stadiumDisposed) return;
    turfHandle.applyCenterEmblem(img);
    jumbotron.setEmblemImage(img);
  });
  if (emblemTex) {
    disposables.push(emblemTex);
  }

  const logoTex = loadTesseractLogoTexture(maxAnisotropy, (_tex, img) => {
    if (stadiumDisposed) return;
    jumbotron.setLogoImage(img);
  });
  if (logoTex) {
    const signWidth = 28.0;
    const signHeight = signWidth / TESSERACT_LOGO_ASPECT; // Exact 2000:1520 proportions preserved
    const exteriorSignGeo = new THREE.PlaneGeometry(signWidth, signHeight);
    const exteriorSignMat = new THREE.MeshStandardMaterial({
      map: logoTex,
      emissive: 0xffffff,
      emissiveMap: logoTex,
      emissiveIntensity: 0.44,
      roughness: 0.25,
      metalness: 0.08,
      transparent: true,
      alphaTest: 0.02,
      depthWrite: false,
      side: THREE.FrontSide, // Outward-facing only so interior live cameras are never obstructed
    });
    const signOffset = TESSERACT_DIMENSIONS.outerHalfXZ + 1.35;
    const signY = (TESSERACT_DIMENSIONS.outerMinY + TESSERACT_DIMENSIONS.outerMaxY) * 0.5;
    const exteriorSignFaces: Array<{ x: number; z: number; rotY: number }> = [
      { x: 0, z: signOffset, rotY: 0 }, // South exterior facade (+Z)
      { x: 0, z: -signOffset, rotY: Math.PI }, // North exterior facade (-Z)
      { x: signOffset, z: 0, rotY: Math.PI / 2 }, // East exterior facade (+X)
      { x: -signOffset, z: 0, rotY: -Math.PI / 2 }, // West exterior facade (-X)
    ];
    for (const face of exteriorSignFaces) {
      const signMesh = new THREE.Mesh(exteriorSignGeo, exteriorSignMat);
      signMesh.position.set(face.x, signY, face.z);
      signMesh.rotation.y = face.rotY;
      group.add(signMesh);
    }
    disposables.push(logoTex, exteriorSignGeo, exteriorSignMat);
  }

  // 9. Instanced Animated Stadium Crowd (equal capacity across all 6 stands / 3 factions)
  const crowdGeo = new THREE.CapsuleGeometry(0.28, 0.42, 3, 6);
  const crowdMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.08,
  });
  disposables.push(crowdGeo, crowdMat);

  const crowdCount = crowdSlots.length;
  const crowdMesh = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdCount);
  crowdMesh.frustumCulled = false;

  const crowdBasePositions = new Float32Array(crowdCount * 3);
  const crowdPhases = new Float32Array(crowdCount);
  const tempColor = new THREE.Color();

  for (let i = 0; i < crowdCount; i++) {
    const slot = crowdSlots[i];
    crowdBasePositions[i * 3] = slot.x;
    crowdBasePositions[i * 3 + 1] = slot.y;
    crowdBasePositions[i * 3 + 2] = slot.z;
    crowdPhases[i] = Math.atan2(slot.z, slot.x) * 2.5 + nextCrowdRand() * 1.2;

    _dummy.position.set(slot.x, slot.y, slot.z);
    _dummy.scale.setScalar(0.88 + nextCrowdRand() * 0.22);
    _dummy.rotation.set(0, Math.atan2(-slot.x, -slot.z), 0);
    _dummy.updateMatrix();
    crowdMesh.setMatrixAt(i, _dummy.matrix);

    tempColor.set(FACTIONS[slot.faction].primaryHex);
    tempColor.offsetHSL(
      0,
      -0.1 + nextCrowdRand() * 0.12,
      -0.12 + nextCrowdRand() * 0.16,
    );
    crowdMesh.setColorAt(i, tempColor);
  }
  crowdMesh.instanceMatrix.needsUpdate = true;
  if (crowdMesh.instanceColor) crowdMesh.instanceColor.needsUpdate = true;
  group.add(crowdMesh);

  // 10. Preserved Elevated 3D Broadcast Commentator Booth (North Apex Overlook)
  // Perched symmetrically above the North player entrance so all 6 grandstands keep equal seating.
  const boothWorldCenter = new THREE.Vector3(0, 9.6, -(HEX_CIRCUMRADIUS + 9.2));
  const boothGroup = new THREE.Group();
  boothGroup.position.copy(boothWorldCenter);
  group.add(boothGroup);

  const boothFloorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.5,
    metalness: 0.35,
  });
  const boothWallMat = new THREE.MeshStandardMaterial({
    color: 0x131d31,
    roughness: 0.62,
    metalness: 0.25,
  });
  const boothTrimMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 1.0,
    roughness: 0.2,
    metalness: 0.6,
  });
  disposables.push(boothFloorMat, boothWallMat, boothTrimMat);

  // Grounded structural steel gantry columns supporting the elevated broadcast booth
  const boothLegGeo = new THREE.BoxGeometry(0.75, 9.8, 0.85);
  const boothLegL = new THREE.Mesh(boothLegGeo, steelMat);
  boothLegL.position.set(-4.6, -5.05, -0.8);
  const boothLegR = new THREE.Mesh(boothLegGeo, steelMat);
  boothLegR.position.set(4.6, -5.05, -0.8);
  boothGroup.add(boothLegL, boothLegR);
  disposables.push(boothLegGeo);

  // Booth structure: floor, back studio wall, ceiling, illuminated trim
  const bFloorGeo = new THREE.BoxGeometry(11.6, 0.35, 5.2);
  const bBackGeo = new THREE.BoxGeometry(11.6, 4.2, 0.35);
  const bRoofGeo = new THREE.BoxGeometry(12.0, 0.35, 5.6);
  const bTrimGeo = new THREE.BoxGeometry(11.4, 0.14, 0.18);
  disposables.push(bFloorGeo, bBackGeo, bRoofGeo, bTrimGeo);

  const bFloor = new THREE.Mesh(bFloorGeo, boothFloorMat);
  bFloor.position.y = -0.18;
  const bBack = new THREE.Mesh(bBackGeo, boothWallMat);
  bBack.position.set(0, 2.0, -2.45);
  const bRoof = new THREE.Mesh(bRoofGeo, boothFloorMat);
  bRoof.position.set(0, 4.1, 0);
  const bTrim = new THREE.Mesh(bTrimGeo, boothTrimMat);
  bTrim.position.set(0, 3.85, 2.45);
  boothGroup.add(bFloor, bBack, bRoof, bTrim);

  // Illuminated studio backdrop screen behind commentators
  const backdropTex = createDeskLogoTexture(maxAnisotropy);
  const backdropMat = new THREE.MeshStandardMaterial({
    map: backdropTex,
    emissive: 0xffffff,
    emissiveMap: backdropTex,
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });
  const backdropGeo = new THREE.PlaneGeometry(8.2, 2.0);
  const backdropMesh = new THREE.Mesh(backdropGeo, backdropMat);
  backdropMesh.position.set(0, 2.35, -2.24);
  boothGroup.add(backdropMesh);
  disposables.push(backdropTex, backdropMat, backdropGeo);

  // Broadcast Anchor Desk (facing +Z toward the hexagonal stadium pitch)
  const deskMainGeo = new THREE.BoxGeometry(7.2, 1.05, 1.35);
  const deskTopGeo = new THREE.BoxGeometry(7.5, 0.12, 1.55);
  const deskFrontGeo = new THREE.PlaneGeometry(6.8, 0.85);
  disposables.push(deskMainGeo, deskTopGeo, deskFrontGeo);

  const deskMain = new THREE.Mesh(deskMainGeo, boothFloorMat);
  deskMain.position.set(0, 0.52, 0.72);
  const deskTop = new THREE.Mesh(deskTopGeo, steelMat);
  deskTop.position.set(0, 1.08, 0.72);
  const deskFrontGraphic = new THREE.Mesh(deskFrontGeo, backdropMat);
  deskFrontGraphic.position.set(0, 0.52, 1.41);
  boothGroup.add(deskMain, deskTop, deskFrontGraphic);

  // Side glass dividers
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xbae6fd,
    roughness: 0.08,
    metalness: 0.05,
    transparent: true,
    opacity: isSoftwareGl ? 0.2 : 0.26,
    depthWrite: false,
  });
  const sideGlassGeo = new THREE.BoxGeometry(0.12, 3.8, 4.8);
  const sideGlassL = new THREE.Mesh(sideGlassGeo, glassMat);
  sideGlassL.position.set(-5.7, 1.9, 0);
  const sideGlassR = new THREE.Mesh(sideGlassGeo, glassMat);
  sideGlassR.position.set(5.7, 1.9, 0);
  boothGroup.add(sideGlassL, sideGlassR);
  disposables.push(glassMat, sideGlassGeo);

  // Dedicated warm studio key light inside the broadcast booth
  const boothLight = new THREE.PointLight(0xfff5e4, 10, 14, 1.6);
  boothLight.position.set(0, 3.4, 2.1);
  boothGroup.add(boothLight);

  // 11. Build the 3 Preserved Animated 3D Commentators inside the Booth
  const mara = buildCommentatorRig(
    'mara',
    -2.15,
    0x3b2c59,
    0xa78bfa,
    0xdeb89b,
    true,
    disposables,
  );
  const vance = buildCommentatorRig(
    'vance',
    0,
    0x1e3a5f,
    0x38bdf8,
    0xe8be9e,
    false,
    disposables,
  );
  const brix = buildCommentatorRig(
    'brix',
    2.15,
    0x5c222a,
    0xf59e0b,
    0xd8a382,
    false,
    disposables,
  );
  boothGroup.add(mara.root, vance.root, brix.root);

  // Studio microphones & desk monitors for each commentator
  const micMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.3,
    metalness: 0.85,
  });
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x0284c7,
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });
  const micStemGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.36, 6);
  const micHeadGeo = new THREE.SphereGeometry(0.06, 8, 8);
  const monitorGeo = new THREE.BoxGeometry(0.72, 0.42, 0.05);
  disposables.push(micMat, screenMat, micStemGeo, micHeadGeo, monitorGeo);

  [-2.15, 0, 2.15].forEach((cx) => {
    const micStem = new THREE.Mesh(micStemGeo, micMat);
    micStem.position.set(cx + 0.24, 1.3, 0.42);
    micStem.rotation.x = -0.35;
    const micHead = new THREE.Mesh(micHeadGeo, micMat);
    micHead.position.set(cx + 0.24, 1.46, 0.3);
    const monitor = new THREE.Mesh(monitorGeo, screenMat);
    monitor.position.set(cx - 0.36, 1.32, 0.82);
    monitor.rotation.x = -0.25;
    boothGroup.add(micStem, micHead, monitor);
  });

  return {
    group,
    ribbonBoard,
    crowdMesh,
    crowdBasePositions,
    crowdPhases,
    overtimeHexBorder,
    overtimeHexBorderMat,
    overtimeWarningZone,
    overtimeWarningMat,
    updateOvertimeVisuals,
    commentators: { vance, mara, brix },
    boothWorldCenter,
    boothBackdropMat: backdropMat,
    tesseract,
    jumbotron,
    lightingDirector,
    grandstandFocusPoints,
    grandstandRailingAnchors,
    grandstandUpperAnchors,
    crowdSeatAnchors,
    tunnelFocusPoints,
    dispose: () => {
      stadiumDisposed = true;
      ribbonBoard.dispose();
      tesseract.dispose();
      jumbotron.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}

function buildCommentatorRig(
  id: CommentatorId,
  xPos: number,
  suitHex: number,
  accentHex: number,
  skinHex: number,
  hasGlasses: boolean,
  disposables: Array<{ dispose: () => void }>,
): CommentatorRig {
  const root = new THREE.Group();
  root.position.set(xPos, 0, -0.45);

  const suitMat = new THREE.MeshStandardMaterial({
    color: suitHex,
    roughness: 0.65,
    metalness: 0.15,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.35,
    metalness: 0.4,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: skinHex,
    roughness: 0.6,
    metalness: 0.05,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: id === 'vance' ? 0x334155 : id === 'mara' ? 0x0f172a : 0x5c3a21,
    roughness: 0.78,
  });
  const chairMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.5,
    metalness: 0.4,
  });
  disposables.push(suitMat, accentMat, skinMat, hairMat, chairMat);

  // Broadcast swivel chair back
  const chairGeo = new THREE.BoxGeometry(0.95, 1.25, 0.14);
  const chairBack = new THREE.Mesh(chairGeo, chairMat);
  chairBack.position.set(0, 1.2, -0.42);
  root.add(chairBack);
  disposables.push(chairGeo);

  const upperBody = new THREE.Group();
  upperBody.position.set(0, 0.85, 0);
  root.add(upperBody);

  // Reserved slot for optional feature-flagged approved GLB commentator replacement
  const importedSlot = new THREE.Group();
  importedSlot.visible = false;
  root.add(importedSlot);

  // Broad or tailored torso depending on commentator
  const shoulderScale = id === 'brix' ? 1.18 : id === 'mara' ? 0.88 : 1.0;
  const torsoGeo = new THREE.BoxGeometry(0.76 * shoulderScale, 0.86, 0.42);
  const torso = new THREE.Mesh(torsoGeo, suitMat);
  torso.position.y = 0.42;
  upperBody.add(torso);
  disposables.push(torsoGeo);

  // Tie / Collar accent
  const tieGeo = new THREE.BoxGeometry(0.14, 0.56, 0.05);
  const tie = new THREE.Mesh(tieGeo, accentMat);
  tie.position.set(0, 0.44, 0.22);
  upperBody.add(tie);
  disposables.push(tieGeo);

  // Head + Hair + Broadcast Headset
  const head = new THREE.Group();
  head.position.set(0, 1.06, 0);
  upperBody.add(head);

  const skullGeo = new THREE.SphereGeometry(0.24, 14, 14);
  const skull = new THREE.Mesh(skullGeo, skinMat);
  head.add(skull);

  const hairGeo = new THREE.SphereGeometry(
    0.255,
    14,
    10,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.58,
  );
  const hair = new THREE.Mesh(hairGeo, hairMat);
  hair.position.y = 0.03;
  head.add(hair);

  // Broadcast Headset Band + Ear Cup
  const bandGeo = new THREE.TorusGeometry(0.26, 0.025, 6, 16, Math.PI);
  const band = new THREE.Mesh(bandGeo, chairMat);
  band.position.y = 0.02;
  head.add(band);

  const earCupGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.06, 10);
  const earCup = new THREE.Mesh(earCupGeo, accentMat);
  earCup.rotation.z = Math.PI / 2;
  earCup.position.set(0.25, 0, 0);
  head.add(earCup);
  disposables.push(skullGeo, hairGeo, bandGeo, earCupGeo);

  if (hasGlasses) {
    const glassGeo = new THREE.BoxGeometry(0.32, 0.07, 0.06);
    const glassFrame = new THREE.Mesh(glassGeo, chairMat);
    glassFrame.position.set(0, 0.02, 0.22);
    head.add(glassFrame);
    disposables.push(glassGeo);
  }

  // Animated Left & Right Arms
  const sleeveGeo = new THREE.CylinderGeometry(0.1, 0.09, 0.52, 8);
  const handGeo = new THREE.SphereGeometry(0.085, 8, 8);
  disposables.push(sleeveGeo, handGeo);

  const buildArm = (side: number) => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.44 * shoulderScale, 0.72, 0.02);
    const sleeve = new THREE.Mesh(sleeveGeo, suitMat);
    sleeve.position.y = -0.24;
    const hand = new THREE.Mesh(handGeo, skinMat);
    hand.position.set(0, -0.52, 0.14);
    arm.add(sleeve, hand);
    arm.rotation.x = -0.75;
    return arm;
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  upperBody.add(leftArm, rightArm);

  // Desk On-Air Tally Light right in front of commentator
  const tallyMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    emissive: accentHex,
    emissiveIntensity: 0.1,
    roughness: 0.2,
  });
  const tallyGeo = new THREE.BoxGeometry(0.62, 0.08, 0.08);
  const tallyLight = new THREE.Mesh(tallyGeo, tallyMat);
  tallyLight.position.set(0, 1.16, 1.02);
  root.add(tallyLight);
  disposables.push(tallyMat, tallyGeo);

  return {
    id,
    root,
    upperBody,
    importedSlot,
    head,
    leftArm,
    rightArm,
    tallyLight,
    tallyMat,
    baseX: xPos,
  };
}
