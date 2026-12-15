import * as THREE from 'three';
import { BroadcastQualityId } from '../../types/league';
import { HEX_CIRCUMRADIUS } from '../simulation/arenaGeometry';

export interface Vec3Def {
  x: number;
  y: number;
  z: number;
}

export type TesseractEdgeKind = 'outer' | 'inner' | 'connecting';

export interface TesseractEdgeDef {
  index: number;
  a: number;
  b: number;
  kind: TesseractEdgeKind;
  /** For connecting beams (0..7), deterministic index around the hypercube */
  connectingIndex: number;
  /** Optional face tags so camera occlusion can fade foreground outer edges smoothly */
  faceTags: TesseractFaceTag[];
}

export type TesseractFaceTag =
  | 'outer_north'
  | 'outer_south'
  | 'outer_east'
  | 'outer_west'
  | 'outer_top'
  | 'outer_bottom'
  | 'inner_north'
  | 'inner_south'
  | 'inner_east'
  | 'inner_west'
  | 'inner_top'
  | 'inner_bottom';

export interface TesseractFaceDef {
  tag: TesseractFaceTag;
  cube: 'outer' | 'inner';
  vertexIndices: [number, number, number, number];
  normal: Vec3Def;
  center: Vec3Def;
}

/**
 * Authoritative Schlegel-projected 4D hypercube (tesseract) dimensions.
 *
 * Strictly surrounds the competitive regular hexagonal pitch (HEX_CIRCUMRADIUS = 28.62m)
 * and all 6 grandstands (radial outer edge ~41.5m) with zero pitch obstruction:
 * - Inner cube half-width: 44.5m (89m x 47m x 89m), raised lower deck at y = 13.5m,
 *   roof crown at y = 60.5m, supported at the 4 corners by structural piers outside the bowl.
 * - Outer cube half-width: 68.5m (137m x 86m x 137m), grounded at y = 0.4m,
 *   roof crown at y = 86.4m.
 * - All 8 connecting beams span diagonally in X, Y, and Z from each outer corner
 *   to its corresponding inner corner, creating an authentic projected hypercube.
 */
export const TESSERACT_DIMENSIONS = {
  outerHalfXZ: 68.5,
  outerMinY: 0.4,
  outerMaxY: 86.4,
  innerHalfXZ: 44.5,
  innerMinY: 13.5,
  innerMaxY: 60.5,
  minPitchClearanceRadius: HEX_CIRCUMRADIUS + 14.0, // > 42.6m radial clearance
} as const;

const OX = TESSERACT_DIMENSIONS.outerHalfXZ;
const OMIN = TESSERACT_DIMENSIONS.outerMinY;
const OMAX = TESSERACT_DIMENSIONS.outerMaxY;
const IX = TESSERACT_DIMENSIONS.innerHalfXZ;
const IMIN = TESSERACT_DIMENSIONS.innerMinY;
const IMAX = TESSERACT_DIMENSIONS.innerMaxY;

/**
 * 16 Structural Vertices of The Tesseract:
 * 0..3: Outer bottom (NW, NE, SE, SW)
 * 4..7: Outer top    (NW, NE, SE, SW)
 * 8..11: Inner bottom (NW, NE, SE, SW)
 * 12..15: Inner top   (NW, NE, SE, SW)
 */
export const TESSERACT_VERTICES: readonly Vec3Def[] = [
  // Outer cube bottom (0..3)
  { x: -OX, y: OMIN, z: -OX },
  { x: OX, y: OMIN, z: -OX },
  { x: OX, y: OMIN, z: OX },
  { x: -OX, y: OMIN, z: OX },
  // Outer cube top (4..7)
  { x: -OX, y: OMAX, z: -OX },
  { x: OX, y: OMAX, z: -OX },
  { x: OX, y: OMAX, z: OX },
  { x: -OX, y: OMAX, z: OX },
  // Inner cube bottom (8..11)
  { x: -IX, y: IMIN, z: -IX },
  { x: IX, y: IMIN, z: -IX },
  { x: IX, y: IMIN, z: IX },
  { x: -IX, y: IMIN, z: IX },
  // Inner cube top (12..15)
  { x: -IX, y: IMAX, z: -IX },
  { x: IX, y: IMAX, z: -IX },
  { x: IX, y: IMAX, z: IX },
  { x: -IX, y: IMAX, z: IX },
];

/**
 * 12 Structural Faces (6 faces on the outer cube + 6 faces on the inner cube).
 */
export const TESSERACT_FACES: readonly TesseractFaceDef[] = [
  // Outer cube (6 faces)
  {
    tag: 'outer_north',
    cube: 'outer',
    vertexIndices: [0, 1, 5, 4],
    normal: { x: 0, y: 0, z: -1 },
    center: { x: 0, y: (OMIN + OMAX) * 0.5, z: -OX },
  },
  {
    tag: 'outer_east',
    cube: 'outer',
    vertexIndices: [1, 2, 6, 5],
    normal: { x: 1, y: 0, z: 0 },
    center: { x: OX, y: (OMIN + OMAX) * 0.5, z: 0 },
  },
  {
    tag: 'outer_south',
    cube: 'outer',
    vertexIndices: [2, 3, 7, 6],
    normal: { x: 0, y: 0, z: 1 },
    center: { x: 0, y: (OMIN + OMAX) * 0.5, z: OX },
  },
  {
    tag: 'outer_west',
    cube: 'outer',
    vertexIndices: [3, 0, 4, 7],
    normal: { x: -1, y: 0, z: 0 },
    center: { x: -OX, y: (OMIN + OMAX) * 0.5, z: 0 },
  },
  {
    tag: 'outer_top',
    cube: 'outer',
    vertexIndices: [4, 5, 6, 7],
    normal: { x: 0, y: 1, z: 0 },
    center: { x: 0, y: OMAX, z: 0 },
  },
  {
    tag: 'outer_bottom',
    cube: 'outer',
    vertexIndices: [0, 1, 2, 3],
    normal: { x: 0, y: -1, z: 0 },
    center: { x: 0, y: OMIN, z: 0 },
  },
  // Inner cube (6 faces)
  {
    tag: 'inner_north',
    cube: 'inner',
    vertexIndices: [8, 9, 13, 12],
    normal: { x: 0, y: 0, z: -1 },
    center: { x: 0, y: (IMIN + IMAX) * 0.5, z: -IX },
  },
  {
    tag: 'inner_east',
    cube: 'inner',
    vertexIndices: [9, 10, 14, 13],
    normal: { x: 1, y: 0, z: 0 },
    center: { x: IX, y: (IMIN + IMAX) * 0.5, z: 0 },
  },
  {
    tag: 'inner_south',
    cube: 'inner',
    vertexIndices: [10, 11, 15, 14],
    normal: { x: 0, y: 0, z: 1 },
    center: { x: 0, y: (IMIN + IMAX) * 0.5, z: IX },
  },
  {
    tag: 'inner_west',
    cube: 'inner',
    vertexIndices: [11, 8, 12, 15],
    normal: { x: -1, y: 0, z: 0 },
    center: { x: -IX, y: (IMIN + IMAX) * 0.5, z: 0 },
  },
  {
    tag: 'inner_top',
    cube: 'inner',
    vertexIndices: [12, 13, 14, 15],
    normal: { x: 0, y: 1, z: 0 },
    center: { x: 0, y: IMAX, z: 0 },
  },
  {
    tag: 'inner_bottom',
    cube: 'inner',
    vertexIndices: [8, 9, 10, 11],
    normal: { x: 0, y: -1, z: 0 },
    center: { x: 0, y: IMIN, z: 0 },
  },
];

/**
 * 32 Structural Edges of The Tesseract:
 * - 12 Outer Cube edges (0..11)
 * - 12 Inner Cube edges (12..23)
 * - 8 Connecting Beams linking corresponding outer -> inner vertices (24..31)
 */
export const TESSERACT_EDGES: readonly TesseractEdgeDef[] = [
  // Outer cube bottom (4)
  { index: 0, a: 0, b: 1, kind: 'outer', connectingIndex: -1, faceTags: ['outer_north', 'outer_bottom'] },
  { index: 1, a: 1, b: 2, kind: 'outer', connectingIndex: -1, faceTags: ['outer_east', 'outer_bottom'] },
  { index: 2, a: 2, b: 3, kind: 'outer', connectingIndex: -1, faceTags: ['outer_south', 'outer_bottom'] },
  { index: 3, a: 3, b: 0, kind: 'outer', connectingIndex: -1, faceTags: ['outer_west', 'outer_bottom'] },
  // Outer cube top (4)
  { index: 4, a: 4, b: 5, kind: 'outer', connectingIndex: -1, faceTags: ['outer_north', 'outer_top'] },
  { index: 5, a: 5, b: 6, kind: 'outer', connectingIndex: -1, faceTags: ['outer_east', 'outer_top'] },
  { index: 6, a: 6, b: 7, kind: 'outer', connectingIndex: -1, faceTags: ['outer_south', 'outer_top'] },
  { index: 7, a: 7, b: 4, kind: 'outer', connectingIndex: -1, faceTags: ['outer_west', 'outer_top'] },
  // Outer cube verticals (4)
  { index: 8, a: 0, b: 4, kind: 'outer', connectingIndex: -1, faceTags: ['outer_north', 'outer_west'] },
  { index: 9, a: 1, b: 5, kind: 'outer', connectingIndex: -1, faceTags: ['outer_north', 'outer_east'] },
  { index: 10, a: 2, b: 6, kind: 'outer', connectingIndex: -1, faceTags: ['outer_south', 'outer_east'] },
  { index: 11, a: 3, b: 7, kind: 'outer', connectingIndex: -1, faceTags: ['outer_south', 'outer_west'] },

  // Inner cube bottom (4)
  { index: 12, a: 8, b: 9, kind: 'inner', connectingIndex: -1, faceTags: ['inner_north', 'inner_bottom'] },
  { index: 13, a: 9, b: 10, kind: 'inner', connectingIndex: -1, faceTags: ['inner_east', 'inner_bottom'] },
  { index: 14, a: 10, b: 11, kind: 'inner', connectingIndex: -1, faceTags: ['inner_south', 'inner_bottom'] },
  { index: 15, a: 11, b: 8, kind: 'inner', connectingIndex: -1, faceTags: ['inner_west', 'inner_bottom'] },
  // Inner cube top (4)
  { index: 16, a: 12, b: 13, kind: 'inner', connectingIndex: -1, faceTags: ['inner_north', 'inner_top'] },
  { index: 17, a: 13, b: 14, kind: 'inner', connectingIndex: -1, faceTags: ['inner_east', 'inner_top'] },
  { index: 18, a: 14, b: 15, kind: 'inner', connectingIndex: -1, faceTags: ['inner_south', 'inner_top'] },
  { index: 19, a: 15, b: 12, kind: 'inner', connectingIndex: -1, faceTags: ['inner_west', 'inner_top'] },
  // Inner cube verticals (4)
  { index: 20, a: 8, b: 12, kind: 'inner', connectingIndex: -1, faceTags: ['inner_north', 'inner_west'] },
  { index: 21, a: 9, b: 13, kind: 'inner', connectingIndex: -1, faceTags: ['inner_north', 'inner_east'] },
  { index: 22, a: 10, b: 14, kind: 'inner', connectingIndex: -1, faceTags: ['inner_south', 'inner_east'] },
  { index: 23, a: 11, b: 15, kind: 'inner', connectingIndex: -1, faceTags: ['inner_south', 'inner_west'] },

  // 8 Diagonal Connecting Beams linking outer corner i -> inner corner i + 8
  { index: 24, a: 0, b: 8, kind: 'connecting', connectingIndex: 0, faceTags: ['outer_north', 'outer_west'] },
  { index: 25, a: 1, b: 9, kind: 'connecting', connectingIndex: 1, faceTags: ['outer_north', 'outer_east'] },
  { index: 26, a: 2, b: 10, kind: 'connecting', connectingIndex: 2, faceTags: ['outer_south', 'outer_east'] },
  { index: 27, a: 3, b: 11, kind: 'connecting', connectingIndex: 3, faceTags: ['outer_south', 'outer_west'] },
  { index: 28, a: 4, b: 12, kind: 'connecting', connectingIndex: 4, faceTags: ['outer_top', 'outer_north', 'outer_west'] },
  { index: 29, a: 5, b: 13, kind: 'connecting', connectingIndex: 5, faceTags: ['outer_top', 'outer_north', 'outer_east'] },
  { index: 30, a: 6, b: 14, kind: 'connecting', connectingIndex: 6, faceTags: ['outer_top', 'outer_south', 'outer_east'] },
  { index: 31, a: 7, b: 15, kind: 'connecting', connectingIndex: 7, faceTags: ['outer_top', 'outer_south', 'outer_west'] },
];

export interface TesseractLightingTargets {
  outerEdgeMat: THREE.MeshStandardMaterial;
  innerEdgeMat: THREE.MeshStandardMaterial;
  connectingEdgeMats: THREE.MeshStandardMaterial[]; // Exactly 8 individual materials for sequential pulses
  nodeGlowMat: THREE.MeshStandardMaterial;
  walkwayTrimMat: THREE.MeshStandardMaterial;
  glassPanelMats: THREE.MeshStandardMaterial[];
}

export interface TesseractArchitectureResources {
  group: THREE.Group;
  lightingTargets: TesseractLightingTargets;
  /** World-space midpoints of the 8 connecting beams for cinematic camera flights */
  connectingBeamMidpoints: THREE.Vector3[];
  updateCameraOcclusion: (
    cameraPos: THREE.Vector3,
    lookTarget: THREE.Vector3,
    isOverhead: boolean,
    dt: number,
  ) => void;
  setQualityPreset: (quality: BroadcastQualityId) => void;
  setReducedEffects: (reduced: boolean) => void;
  getGeometryCount: () => number;
  getMaterialCount: () => number;
  dispose: () => void;
}

interface OccludablePanelGroup {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  center: THREE.Vector3;
  normal: THREE.Vector3;
  baseOpacity: number;
  isTop: boolean;
}

interface OccludableRoofBeam {
  mesh: THREE.Object3D;
}

// Pre-allocated vectors for zero-GC per-frame occlusion checks
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _camToTarget = new THREE.Vector3();
const _camToPanel = new THREE.Vector3();

function orientMeshBetween(
  mesh: THREE.Object3D,
  a: Vec3Def,
  b: Vec3Def,
  scaleX: number,
  scaleZ: number,
): number {
  _vA.set(a.x, a.y, a.z);
  _vB.set(b.x, b.y, b.z);
  _vMid.addVectors(_vA, _vB).multiplyScalar(0.5);
  _vDir.subVectors(_vB, _vA);
  const len = _vDir.length();
  _vDir.divideScalar(len || 1);
  _quat.setFromUnitVectors(_up, _vDir);

  mesh.position.copy(_vMid);
  mesh.quaternion.copy(_quat);
  mesh.scale.set(scaleX, len, scaleZ);
  return len;
}

/**
 * Builds the procedural 3D architecture of THE TESSERACT:
 * - Outer cubic metallic exoskeleton (8 vertices, 12 edges, 6 faces)
 * - Inner cubic structural arena frame (8 vertices, 12 edges, 6 faces)
 * - 8 diagonal connecting beams linking corresponding outer & inner vertices
 * - 16 illuminated structural vertex nodes
 * - Transparent architectural glass facade & skylight panels (with camera occlusion fade)
 * - Suspended glass sky-walkways, railings, & elevated cantilevered viewing platforms
 * - Grounded structural foundation piers & plinths (zero floating structural columns)
 */
export function buildTesseractArchitecture(
  isSoftwareGl: boolean,
): TesseractArchitectureResources {
  const group = new THREE.Group();
  group.name = 'TheTesseractArchitecture';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Shared procedural geometries (maximizing reuse & GPU batching)
  const unitBoxGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const unitCylGeo = trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 8));
  const nodeCoreGeo = trackGeo(new THREE.OctahedronGeometry(2.35, 0));
  const nodeHousingGeo = trackGeo(new THREE.BoxGeometry(3.5, 3.5, 3.5));
  const nodeRingGeo = trackGeo(new THREE.TorusGeometry(2.65, 0.16, 8, 24));
  const plinthGeo = trackGeo(new THREE.BoxGeometry(7.2, 2.2, 7.2));
  const glassPaneGeo = trackGeo(new THREE.PlaneGeometry(1, 1));

  // Shared PBR metallic & emissive materials
  const outerBeamMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a263b,
      roughness: 0.34,
      metalness: 0.82,
    }),
  );
  const innerBeamMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x24344d,
      roughness: 0.32,
      metalness: 0.78,
    }),
  );
  const connectingMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x213049,
      roughness: 0.3,
      metalness: 0.85,
    }),
  );
  const darkFlangeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.45,
      metalness: 0.72,
    }),
  );
  const walkwayGlassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x67e8f9,
      roughness: 0.14,
      metalness: 0.25,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  // Event-driven emissive strip materials (controlled by StadiumLightingDirector)
  const outerEdgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.35,
      roughness: 0.22,
      metalness: 0.2,
    }),
  );
  const innerEdgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: new THREE.Color(0xe2e8f0),
      emissiveIntensity: 1.45,
      roughness: 0.2,
      metalness: 0.2,
    }),
  );
  const connectingEdgeMats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 8; i++) {
    connectingEdgeMats.push(
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xf1f5f9,
          emissive: new THREE.Color(0x38bdf8),
          emissiveIntensity: 1.5,
          roughness: 0.18,
          metalness: 0.2,
        }),
      ),
    );
  }
  const nodeGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.7,
      roughness: 0.16,
      metalness: 0.3,
    }),
  );
  const walkwayTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.15,
      roughness: 0.25,
      metalness: 0.2,
    }),
  );

  const occludableRoofBeams: OccludableRoofBeam[] = [];
  const connectingBeamMidpoints: THREE.Vector3[] = [];

  // 1. Construct all 32 Structural Edges (12 outer + 12 inner + 8 connecting beams)
  for (const edge of TESSERACT_EDGES) {
    const va = TESSERACT_VERTICES[edge.a];
    const vb = TESSERACT_VERTICES[edge.b];

    const isOuter = edge.kind === 'outer';
    const isInner = edge.kind === 'inner';
    const isConnecting = edge.kind === 'connecting';

    const beamThickness = isOuter ? 2.15 : isInner ? 1.55 : 1.42;
    const metalMat = isOuter
      ? outerBeamMetalMat
      : isInner
        ? innerBeamMetalMat
        : connectingMetalMat;
    const glowMat = isOuter
      ? outerEdgeMat
      : isInner
        ? innerEdgeMat
        : connectingEdgeMats[edge.connectingIndex];

    const edgeGroup = new THREE.Group();
    edgeGroup.name = `tesseract_edge_${edge.kind}_${edge.index}`;

    // Primary metallic box girder
    const girder = new THREE.Mesh(unitBoxGeo, metalMat);
    orientMeshBetween(girder, va, vb, beamThickness, beamThickness);
    edgeGroup.add(girder);

    // Secondary recessed metallic flange core for unmistakable architectural depth
    const flange = new THREE.Mesh(unitBoxGeo, darkFlangeMat);
    orientMeshBetween(flange, va, vb, beamThickness * 1.24, beamThickness * 0.42);
    edgeGroup.add(flange);

    // Dual illuminated emissive edge rails along the structural beam
    const railThickness = isOuter ? 0.34 : 0.28;
    const railA = new THREE.Mesh(unitBoxGeo, glowMat);
    orientMeshBetween(
      railA,
      va,
      vb,
      beamThickness + railThickness * 0.6,
      railThickness,
    );
    edgeGroup.add(railA);

    const railB = new THREE.Mesh(unitBoxGeo, glowMat);
    orientMeshBetween(
      railB,
      va,
      vb,
      railThickness,
      beamThickness + railThickness * 0.6,
    );
    edgeGroup.add(railB);

    // For the 8 diagonal connecting beams, add architectural collar ribs along the span
    if (isConnecting) {
      const mid = new THREE.Vector3(
        (va.x + vb.x) * 0.5,
        (va.y + vb.y) * 0.5,
        (va.z + vb.z) * 0.5,
      );
      connectingBeamMidpoints.push(mid);

      for (const frac of [0.25, 0.5, 0.75]) {
        const cx = va.x + (vb.x - va.x) * frac;
        const cy = va.y + (vb.y - va.y) * frac;
        const cz = va.z + (vb.z - va.z) * frac;
        const collar = new THREE.Mesh(unitBoxGeo, darkFlangeMat);
        _vDir.set(vb.x - va.x, vb.y - va.y, vb.z - va.z).normalize();
        _quat.setFromUnitVectors(_up, _vDir);
        collar.position.set(cx, cy, cz);
        collar.quaternion.copy(_quat);
        collar.scale.set(beamThickness * 1.55, 0.85, beamThickness * 1.55);
        edgeGroup.add(collar);
      }
    }

    // Track roof-plane edges so overhead tactical cameras never lose sightlines
    if (
      edge.faceTags.includes('outer_top') ||
      edge.faceTags.includes('inner_top')
    ) {
      occludableRoofBeams.push({ mesh: edgeGroup });
    }

    group.add(edgeGroup);
  }

  // 2. Construct all 16 Illuminated Structural Vertex Nodes
  for (let i = 0; i < TESSERACT_VERTICES.length; i++) {
    const v = TESSERACT_VERTICES[i];
    const isOuter = i < 8;
    const nodeScale = isOuter ? 1.15 : 0.88;

    const nodeGroup = new THREE.Group();
    nodeGroup.position.set(v.x, v.y, v.z);
    nodeGroup.scale.setScalar(nodeScale);

    const housing = new THREE.Mesh(nodeHousingGeo, darkFlangeMat);
    nodeGroup.add(housing);

    const core = new THREE.Mesh(nodeCoreGeo, nodeGlowMat);
    nodeGroup.add(core);

    const ring = new THREE.Mesh(nodeRingGeo, nodeGlowMat);
    ring.rotation.x = Math.PI / 2;
    nodeGroup.add(ring);

    if (v.y > 55) {
      occludableRoofBeams.push({ mesh: nodeGroup });
    }

    group.add(nodeGroup);
  }

  // 3. Grounded Structural Piers & Plinth Foundations (zero floating structure)
  // Outer bottom 4 corners sit on stepped monumental plinths at y = -0.24
  for (let i = 0; i < 4; i++) {
    const v = TESSERACT_VERTICES[i];
    const plinth = new THREE.Mesh(plinthGeo, darkFlangeMat);
    plinth.position.set(v.x, -0.35, v.z);
    group.add(plinth);
  }
  // Inner bottom 4 corners (y = 13.5) rest on massive corner mega-piers grounded to y = -0.24
  for (let i = 8; i < 12; i++) {
    const v = TESSERACT_VERTICES[i];
    const pierHeight = v.y + 0.3;
    const pier = new THREE.Mesh(unitCylGeo, outerBeamMetalMat);
    pier.position.set(v.x, pierHeight * 0.5 - 0.3, v.z);
    pier.scale.set(2.8, pierHeight, 2.8);
    group.add(pier);

    const baseCap = new THREE.Mesh(plinthGeo, darkFlangeMat);
    baseCap.position.set(v.x, -0.25, v.z);
    baseCap.scale.set(0.75, 0.7, 0.75);
    group.add(baseCap);
  }

  // 4. Transparent Architectural Glass Facade & Upper Skylight Panels (camera-occlusion aware)
  const glassPanelsGroup = new THREE.Group();
  glassPanelsGroup.name = 'TesseractGlassPanels';
  const occludablePanels: OccludablePanelGroup[] = [];
  const glassPanelMats: THREE.MeshStandardMaterial[] = [];

  const outerSideFaces = TESSERACT_FACES.filter(
    (f) => f.cube === 'outer' && f.tag !== 'outer_bottom',
  );

  for (const face of outerSideFaces) {
    const isTop = face.tag === 'outer_top';
    const baseOpacity = isTop ? 0.08 : 0.13;
    const panelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: new THREE.Color(0x0c4a6e),
        emissiveIntensity: 0.32,
        roughness: 0.12,
        metalness: 0.35,
        transparent: true,
        opacity: baseOpacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    glassPanelMats.push(panelMat);

    // Frame width/height inset inside the outer cube beams so beams stay proud & crisp
    const spanW = OX * 2 - 4.5;
    const spanH = isTop ? OX * 2 - 4.5 : OMAX - OMIN - 4.5;

    const mesh = new THREE.Mesh(glassPaneGeo, panelMat);
    mesh.position.set(face.center.x, face.center.y, face.center.z);
    mesh.scale.set(spanW, spanH, 1);

    if (face.tag === 'outer_north') {
      mesh.rotation.y = 0;
    } else if (face.tag === 'outer_south') {
      mesh.rotation.y = Math.PI;
    } else if (face.tag === 'outer_east') {
      mesh.rotation.y = -Math.PI / 2;
    } else if (face.tag === 'outer_west') {
      mesh.rotation.y = Math.PI / 2;
    } else if (face.tag === 'outer_top') {
      mesh.rotation.x = Math.PI / 2;
    }

    glassPanelsGroup.add(mesh);
    occludablePanels.push({
      mesh,
      mat: panelMat,
      center: new THREE.Vector3(face.center.x, face.center.y, face.center.z),
      normal: new THREE.Vector3(face.normal.x, face.normal.y, face.normal.z),
      baseOpacity,
      isTop,
    });

    // Subtle geometric architectural diagonal cross-mullions on vertical outer faces
    if (!isTop && !isSoftwareGl) {
      const mullionA = new THREE.Mesh(unitBoxGeo, darkFlangeMat);
      const v0 = TESSERACT_VERTICES[face.vertexIndices[0]];
      const v2 = TESSERACT_VERTICES[face.vertexIndices[2]];
      orientMeshBetween(mullionA, v0, v2, 0.28, 0.28);
      glassPanelsGroup.add(mullionA);

      const mullionB = new THREE.Mesh(unitBoxGeo, darkFlangeMat);
      const v1 = TESSERACT_VERTICES[face.vertexIndices[1]];
      const v3 = TESSERACT_VERTICES[face.vertexIndices[3]];
      orientMeshBetween(mullionB, v1, v3, 0.28, 0.28);
      glassPanelsGroup.add(mullionB);
    }
  }
  group.add(glassPanelsGroup);

  // 5. Suspended Glass Sky-Walkways & Cantilevered Viewing Platforms around the Inner Cube
  const walkwaysGroup = new THREE.Group();
  walkwaysGroup.name = 'TesseractSkyWalkways';

  // 4 elevated perimeter glass walkways along the inner cube lower perimeter (y = 13.5m)
  const walkwayWidth = 3.6;
  const walkwayLength = IX * 2 - 4.0;
  const walkwayConfigs: Array<{ x: number; z: number; rotY: number }> = [
    { x: 0, z: -IX, rotY: 0 },
    { x: 0, z: IX, rotY: 0 },
    { x: IX, z: 0, rotY: Math.PI / 2 },
    { x: -IX, z: 0, rotY: Math.PI / 2 },
  ];

  for (const cfg of walkwayConfigs) {
    const deckGroup = new THREE.Group();
    deckGroup.position.set(cfg.x, IMIN, cfg.z);
    deckGroup.rotation.y = cfg.rotY;

    // Glass floor deck
    const deck = new THREE.Mesh(unitBoxGeo, walkwayGlassMat);
    deck.scale.set(walkwayLength, 0.22, walkwayWidth);
    deckGroup.add(deck);

    // Illuminated edge trims along inner and outer sides of the walkway
    const trimIn = new THREE.Mesh(unitBoxGeo, walkwayTrimMat);
    trimIn.position.set(0, 0.06, walkwayWidth * 0.5);
    trimIn.scale.set(walkwayLength, 0.16, 0.16);
    deckGroup.add(trimIn);

    const trimOut = new THREE.Mesh(unitBoxGeo, walkwayTrimMat);
    trimOut.position.set(0, 0.06, -walkwayWidth * 0.5);
    trimOut.scale.set(walkwayLength, 0.16, 0.16);
    deckGroup.add(trimOut);

    // Glass safety railings (1.15m tall)
    const railTop = new THREE.Mesh(unitBoxGeo, innerBeamMetalMat);
    railTop.position.set(0, 1.15, walkwayWidth * 0.5);
    railTop.scale.set(walkwayLength, 0.1, 0.1);
    deckGroup.add(railTop);

    const railGlass = new THREE.Mesh(unitBoxGeo, walkwayGlassMat);
    railGlass.position.set(0, 0.62, walkwayWidth * 0.5);
    railGlass.scale.set(walkwayLength, 0.96, 0.08);
    deckGroup.add(railGlass);

    walkwaysGroup.add(deckGroup);
  }

  // 4 Suspended Architectural Viewing Platforms mid-height at the 4 inner cube corners (y = 33.5m)
  for (let i = 0; i < 4; i++) {
    const v = TESSERACT_VERTICES[8 + i];
    const platGroup = new THREE.Group();
    const inwardX = v.x > 0 ? -4.2 : 4.2;
    const inwardZ = v.z > 0 ? -4.2 : 4.2;
    platGroup.position.set(v.x + inwardX, 33.5, v.z + inwardZ);

    const slab = new THREE.Mesh(unitBoxGeo, darkFlangeMat);
    slab.scale.set(9.5, 0.55, 9.5);
    platGroup.add(slab);

    const glassTop = new THREE.Mesh(unitBoxGeo, walkwayGlassMat);
    glassTop.position.y = 0.34;
    glassTop.scale.set(8.6, 0.14, 8.6);
    platGroup.add(glassTop);

    const rim = new THREE.Mesh(unitBoxGeo, walkwayTrimMat);
    rim.position.y = -0.25;
    rim.scale.set(9.7, 0.18, 9.7);
    platGroup.add(rim);

    // Railing perimeter bar
    const railBar = new THREE.Mesh(unitBoxGeo, innerBeamMetalMat);
    railBar.position.set(0, 1.25, 0);
    railBar.scale.set(8.8, 0.1, 8.8);
    platGroup.add(railBar);

    walkwaysGroup.add(platGroup);
  }
  group.add(walkwaysGroup);

  // Subtle architectural outer plaza geometry ring connecting the 4 outer cube piers
  const plazaRing = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(43.5, 69.5, 4)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0b1222,
        roughness: 0.9,
        metalness: 0.15,
      }),
    ),
  );
  plazaRing.rotation.x = -Math.PI / 2;
  plazaRing.rotation.z = Math.PI / 4;
  plazaRing.position.y = -0.21;
  group.add(plazaRing);

  let currentQuality: BroadcastQualityId = 'high';
  let reducedEffects = false;

  const updateCameraOcclusion = (
    cameraPos: THREE.Vector3,
    lookTarget: THREE.Vector3,
    isOverhead: boolean,
    dt: number,
  ): void => {
    // 1. Hide roof-plane beams & upper vertex nodes cleanly whenever overhead tactical view is active
    const hideRoof = isOverhead || (cameraPos.y > 54 && Math.hypot(cameraPos.x, cameraPos.z) < 28);
    for (const rb of occludableRoofBeams) {
      rb.mesh.visible = !hideRoof;
    }

    // 2. Smoothly fade any outer glass face sitting between the camera and the pitch target
    _camToTarget.subVectors(lookTarget, cameraPos);
    const targetDist = _camToTarget.length() || 1;
    _camToTarget.divideScalar(targetDist);

    const qualityScale =
      currentQuality === 'low' ? 0.0 : currentQuality === 'medium' ? 0.65 : 1.0;
    const effectScale = reducedEffects ? 0.45 : 1.0;

    for (const p of occludablePanels) {
      let targetOpacity = p.baseOpacity * qualityScale * effectScale;

      if (p.isTop && hideRoof) {
        targetOpacity = 0;
      } else if (targetOpacity > 0.001) {
        _camToPanel.subVectors(p.center, cameraPos);
        const panelDist = _camToPanel.length();
        const facingDot = _camToPanel.dot(_camToTarget) / (panelDist || 1);
        // If panel lies directly in front of camera AND closer than the pitch center, fade it out
        if (facingDot > 0.55 && panelDist < targetDist * 0.92) {
          targetOpacity *= 0.12;
        }
      }

      p.mat.opacity = THREE.MathUtils.damp(p.mat.opacity, targetOpacity, 7, dt);
      p.mesh.visible = p.mat.opacity > 0.006;
    }
  };

  const setQualityPreset = (quality: BroadcastQualityId): void => {
    currentQuality = quality;
    glassPanelsGroup.visible = quality !== 'low';
  };

  const setReducedEffects = (reduced: boolean): void => {
    reducedEffects = reduced;
  };

  const dispose = (): void => {
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
  };

  return {
    group,
    lightingTargets: {
      outerEdgeMat,
      innerEdgeMat,
      connectingEdgeMats,
      nodeGlowMat,
      walkwayTrimMat,
      glassPanelMats,
    },
    connectingBeamMidpoints,
    updateCameraOcclusion,
    setQualityPreset,
    setReducedEffects,
    getGeometryCount: () => geometries.length,
    getMaterialCount: () => materials.length,
    dispose,
  };
}
