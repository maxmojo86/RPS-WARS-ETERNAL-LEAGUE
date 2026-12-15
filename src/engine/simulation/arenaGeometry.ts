import { ArenaVersion, FactionId } from '../../types/league';

export interface Vec2 {
  x: number;
  z: number;
}

export interface HexEdge {
  index: number;
  start: Vec2;
  end: Vec2;
  midpoint: Vec2;
  length: number;
  outwardNormal: Vec2;
  inwardNormal: Vec2;
  tangent: Vec2;
  /** Angle (radians) of the outward normal in XZ plane: atan2(nz, nx) */
  normalAngle: number;
  /** Angle (radians) for rotating a local X-aligned mesh parallel to this edge around +Y */
  meshRotationY: number;
  /** Faction territory that borders this edge (2 adjacent edges per faction) */
  faction: FactionId;
}

export interface FactionSectorDef {
  faction: FactionId;
  label: string;
  /** Central ray angle in XZ plane (North = -PI/2, SE = +PI/6, SW = +5*PI/6) */
  centerAngle: number;
  /** Sector angular boundaries [startAngle, endAngle], covering exactly 120 degrees */
  startAngle: number;
  endAngle: number;
  /** Apex vertex index on the hexagon aligned with centerAngle */
  apexVertexIndex: number;
  /** Two adjacent outer edges belonging to this faction's 120-degree territory */
  edgeIndices: [number, number];
  /** Unit vector from origin toward this sector's apex */
  outwardDir: Vec2;
  /** Unit vector pointing from this sector's anchor toward pitch center (0, 0) */
  forward: Vec2;
  /** Right-hand lateral unit vector perpendicular to forward (exact 120-deg symmetry) */
  right: Vec2;
  /** Default Three.js rotation.y facing angle (+Z forward convention) */
  facing: number;
  /** Default tactical spawn anchor at SPAWN_ANCHOR_DIST from center */
  anchor: Vec2;
  /** Restrained stadium turf accent color (Rock: slate grey, Paper: blue, Scissors: red) */
  turfAccentHex: string;
}

export interface ClosestHexPointResult {
  x: number;
  z: number;
  clamped: boolean;
  /** Unit outward normal at the clamping point (zero if not clamped) */
  outwardNormalX: number;
  outwardNormalZ: number;
}

export interface OvertimeHexState {
  active: boolean;
  circumradius: number;
  inradius: number;
  /** Normalized contraction progress in [0, 1] from start to minimum circumradius */
  progress: number;
}

export const CURRENT_ARENA_VERSION: ArenaVersion = 'hexagonal_v1';
export const CLASSIC_ARENA_VERSION: ArenaVersion = 'classic_rectangular_v1';
export const CURRENT_VENUE_NAME = 'The Tesseract';
export const LEGACY_VENUE_NAME = 'The Eternal Colosseum';

export const SQRT3 = Math.sqrt(3);
export const SQRT3_OVER_2 = SQRT3 / 2;

/**
 * Regular hexagonal playing field centered at (0, 0).
 * Circumradius R = 28.62m produces area (3 * sqrt(3) / 2) * R^2 = 2128.02 m^2,
 * matching the classic 56m x 38m (2128.00 m^2) rectangular pitch area.
 */
export const HEX_CIRCUMRADIUS = 28.62;
export const HEX_INRADIUS = HEX_CIRCUMRADIUS * SQRT3_OVER_2; // ~24.7856m
export const HEX_SIDE_LENGTH = HEX_CIRCUMRADIUS;
export const HEX_PLAYABLE_AREA =
  ((3 * SQRT3) / 2) * HEX_CIRCUMRADIUS * HEX_CIRCUMRADIUS;

export const HEX_BOUNDARY_MARGIN = 0.9;
export const HEX_AVOIDANCE_MARGIN = 4.6;
export const SPAWN_ANCHOR_DIST = 16.4;

export const OVERTIME_MIN_CIRCUMRADIUS = 2.0;
export const OVERTIME_SHRINK_RATE = 0.95; // meters of circumradius per second

/**
 * Computes the 6 vertices of a regular hexagon centered at (0, 0) in the XZ plane.
 * Vertex 0 sits at North (0, -R), giving exact 120-degree alignment with the three
 * equal faction sectors:
 * - Rock:     North (-150 deg to -30 deg, edges 5 & 0)
 * - Paper:    Southeast (-30 deg to +90 deg, edges 1 & 2)
 * - Scissors: Southwest (+90 deg to +210 deg, edges 3 & 4)
 */
export function getHexVertices(circumradius: number = HEX_CIRCUMRADIUS): Vec2[] {
  const verts: Vec2[] = [];
  for (let k = 0; k < 6; k++) {
    const theta = -Math.PI / 2 + (k * Math.PI) / 3;
    verts.push({
      x: Math.cos(theta) * circumradius,
      z: Math.sin(theta) * circumradius,
    });
  }
  return verts;
}

export function getHexInradius(circumradius: number = HEX_CIRCUMRADIUS): number {
  return circumradius * SQRT3_OVER_2;
}

const EDGE_FACTION_OWNERS: readonly FactionId[] = [
  'rock',     // Edge 0: North -> ENE
  'paper',    // Edge 1: ENE -> ESE
  'paper',    // Edge 2: ESE -> South
  'scissors', // Edge 3: South -> WSW
  'scissors', // Edge 4: WSW -> WNW
  'rock',     // Edge 5: WNW -> North
];

export const HEX_VERTICES: readonly Vec2[] = getHexVertices(HEX_CIRCUMRADIUS);

export const HEX_EDGES: readonly HexEdge[] = HEX_VERTICES.map((start, index) => {
  const end = HEX_VERTICES[(index + 1) % 6];
  const midpoint: Vec2 = {
    x: (start.x + end.x) * 0.5,
    z: (start.z + end.z) * 0.5,
  };
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  const tangent: Vec2 = { x: dx / length, z: dz / length };

  // Outward normal points away from (0, 0) through the edge midpoint
  const midLen = Math.hypot(midpoint.x, midpoint.z) || 1;
  const outwardNormal: Vec2 = {
    x: midpoint.x / midLen,
    z: midpoint.z / midLen,
  };
  const inwardNormal: Vec2 = {
    x: -outwardNormal.x,
    z: -outwardNormal.z,
  };
  const normalAngle = Math.atan2(outwardNormal.z, outwardNormal.x);
  // Three.js Y-rotation aligns local +Z with outwardNormal (and local +X parallel to edge)
  const meshRotationY = Math.atan2(outwardNormal.x, outwardNormal.z);

  return {
    index,
    start,
    end,
    midpoint,
    length,
    outwardNormal,
    inwardNormal,
    tangent,
    normalAngle,
    meshRotationY,
    faction: EDGE_FACTION_OWNERS[index],
  };
});

/** Unit outward normals of the 6 hexagonal sides (scale-invariant). */
export const HEX_OUTWARD_NORMALS: readonly Vec2[] = HEX_EDGES.map(
  (e) => e.outwardNormal,
);

/** Unit inward normals of the 6 hexagonal sides (scale-invariant). */
export const HEX_INWARD_NORMALS: readonly Vec2[] = HEX_EDGES.map(
  (e) => e.inwardNormal,
);

/** Sector dividing ray angles hitting vertices 1 (ENE), 3 (South), and 5 (WNW). */
export const SECTOR_DIVIDER_VERTEX_INDICES: readonly number[] = [1, 3, 5];

function makeFactionSector(
  faction: FactionId,
  label: string,
  centerAngle: number,
  apexVertexIndex: number,
  edgeIndices: [number, number],
  turfAccentHex: string,
): FactionSectorDef {
  const ox = Math.cos(centerAngle);
  const oz = Math.sin(centerAngle);
  const fx = -ox;
  const fz = -oz;
  // Right lateral vector rotated +90 deg from forward in XZ (preserves exact 120-deg symmetry)
  const rx = -fz;
  const rz = fx;
  return {
    faction,
    label,
    centerAngle,
    startAngle: centerAngle - Math.PI / 3,
    endAngle: centerAngle + Math.PI / 3,
    apexVertexIndex,
    edgeIndices,
    outwardDir: { x: ox, z: oz },
    forward: { x: fx, z: fz },
    right: { x: rx, z: rz },
    facing: Math.atan2(fx, fz),
    anchor: {
      x: ox * SPAWN_ANCHOR_DIST,
      z: oz * SPAWN_ANCHOR_DIST,
    },
    turfAccentHex,
  };
}

export const FACTION_SECTORS: Record<FactionId, FactionSectorDef> = {
  rock: makeFactionSector(
    'rock',
    'North',
    -Math.PI / 2,
    0,
    [5, 0],
    '#64748B', // Restrained slate grey
  ),
  paper: makeFactionSector(
    'paper',
    'Southeast',
    Math.PI / 6,
    2,
    [1, 2],
    '#2563EB', // Restrained royal blue
  ),
  scissors: makeFactionSector(
    'scissors',
    'Southwest',
    (5 * Math.PI) / 6,
    4,
    [3, 4],
    '#DC2626', // Restrained stadium red
  ),
};

/**
 * Converts local faction coordinates (fwd toward center, lat right-lateral)
 * into world XZ coordinates using exact 120-degree rotational symmetry.
 */
export function localFactionToWorld(
  faction: FactionId,
  fwd: number,
  lat: number,
  anchorDist: number = SPAWN_ANCHOR_DIST,
): Vec2 {
  const s = FACTION_SECTORS[faction];
  const anchorX = s.outwardDir.x * anchorDist;
  const anchorZ = s.outwardDir.z * anchorDist;
  return {
    x: anchorX + s.forward.x * fwd + s.right.x * lat,
    z: anchorZ + s.forward.z * fwd + s.right.z * lat,
  };
}

/**
 * Returns which of the three 120-degree faction territories contains world point (x, z).
 * Purely a visual/tactical reference — athletes may move freely across all sectors.
 */
export function getFactionSectorAt(x: number, z: number): FactionId {
  // Dot product with each sector's outward center ray maximizes inside its exact 120-deg wedge
  let bestFaction: FactionId = 'rock';
  let bestDot = -Infinity;
  const order: FactionId[] = ['rock', 'paper', 'scissors'];
  for (const f of order) {
    const dir = FACTION_SECTORS[f].outwardDir;
    const dot = x * dir.x + z * dir.z;
    if (dot > bestDot) {
      bestDot = dot;
      bestFaction = f;
    }
  }
  return bestFaction;
}

/**
 * Exact point-inside-regular-hexagon test using the 6 half-space constraints.
 * Optional inward `margin` shrinks the allowable region uniformly perpendicular to all 6 edges.
 */
export function isPointInsideHexagon(
  x: number,
  z: number,
  circumradius: number = HEX_CIRCUMRADIUS,
  margin = 0,
): boolean {
  const limit = circumradius * SQRT3_OVER_2 - margin;
  if (limit <= 0) return false;
  for (let i = 0; i < 6; i++) {
    const n = HEX_OUTWARD_NORMALS[i];
    if (x * n.x + z * n.z > limit) {
      return false;
    }
  }
  return true;
}

/**
 * Exact closest valid position inside a regular hexagon of `circumradius` (inset by `margin`).
 * Uses exact projection onto the 6 polygon edge segments when outside, so all 6 corners
 * clamp accurately onto the vertex/edge without overshooting or corner trapping.
 */
export function closestPointInHexagon(
  x: number,
  z: number,
  circumradius: number = HEX_CIRCUMRADIUS,
  margin = 0,
): ClosestHexPointResult {
  const effInradius = Math.max(0.25, circumradius * SQRT3_OVER_2 - margin);

  // Fast interior check across all 6 half-spaces
  let maxProj = -Infinity;
  for (let i = 0; i < 6; i++) {
    const n = HEX_OUTWARD_NORMALS[i];
    const proj = x * n.x + z * n.z;
    if (proj > maxProj) maxProj = proj;
  }

  if (maxProj <= effInradius) {
    return {
      x,
      z,
      clamped: false,
      outwardNormalX: 0,
      outwardNormalZ: 0,
    };
  }

  // Exact closest point on the convex boundary of the scaled hexagon
  const effCircumradius = effInradius / SQRT3_OVER_2;
  const scale = effCircumradius / HEX_CIRCUMRADIUS;

  let bestX = 0;
  let bestZ = 0;
  let bestDistSq = Infinity;
  let bestEdgeIdx = 0;

  for (let i = 0; i < 6; i++) {
    const edge = HEX_EDGES[i];
    const ax = edge.start.x * scale;
    const az = edge.start.z * scale;
    const bx = edge.end.x * scale;
    const bz = edge.end.z * scale;

    const abx = bx - ax;
    const abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const t =
      abLenSq > 1e-12
        ? Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / abLenSq))
        : 0;

    const px = ax + abx * t;
    const pz = az + abz * t;
    const dx = x - px;
    const dz = z - pz;
    const dSq = dx * dx + dz * dz;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestX = px;
      bestZ = pz;
      bestEdgeIdx = i;
    }
  }

  const dx = x - bestX;
  const dz = z - bestZ;
  const dist = Math.hypot(dx, dz);
  const fallbackN = HEX_OUTWARD_NORMALS[bestEdgeIdx];

  return {
    x: bestX,
    z: bestZ,
    clamped: true,
    outwardNormalX: dist > 1e-9 ? dx / dist : fallbackN.x,
    outwardNormalZ: dist > 1e-9 ? dz / dist : fallbackN.z,
  };
}

/**
 * Signed Euclidean distance from point (x, z) to the regular hexagon boundary:
 * - Positive inside (exact distance to nearest edge)
 * - Zero on the perimeter
 * - Negative outside (negative Euclidean distance to closest boundary point/corner)
 */
export function distanceToHexBoundary(
  x: number,
  z: number,
  circumradius: number = HEX_CIRCUMRADIUS,
): number {
  const inradius = circumradius * SQRT3_OVER_2;
  let minEdgeDist = Infinity;
  for (let i = 0; i < 6; i++) {
    const n = HEX_OUTWARD_NORMALS[i];
    const d = inradius - (x * n.x + z * n.z);
    if (d < minEdgeDist) minEdgeDist = d;
  }

  if (minEdgeDist >= 0) {
    return minEdgeDist;
  }

  const closest = closestPointInHexagon(x, z, circumradius, 0);
  return -Math.hypot(x - closest.x, z - closest.z);
}

/**
 * Smooth hexagonal boundary avoidance force vector.
 * Evaluates all 6 edges independently so approaching a 120-degree corner sums both
 * adjacent inward normals cleanly along the corner bisector, preventing corner trapping.
 */
export function computeHexBoundaryAvoidance(
  x: number,
  z: number,
  circumradius: number = HEX_CIRCUMRADIUS,
  avoidMargin: number = HEX_AVOIDANCE_MARGIN,
  strength = 2.6,
): Vec2 {
  const inradius = circumradius * SQRT3_OVER_2;
  const effMargin = Math.max(0.5, Math.min(avoidMargin, inradius * 0.75));
  let fx = 0;
  let fz = 0;

  for (let i = 0; i < 6; i++) {
    const outN = HEX_OUTWARD_NORMALS[i];
    const edgeDist = inradius - (x * outN.x + z * outN.z);
    if (edgeDist < effMargin) {
      const ratio = Math.min(2.6, (effMargin - edgeDist) / effMargin);
      const mag = ratio * (1 + ratio * 0.55) * strength;
      fx -= outN.x * mag;
      fz -= outN.z * mag;
    }
  }

  return { x: fx, z: fz };
}

/**
 * Authoritative hexagonal overtime contraction calculation shared between
 * simulation physics and 3D overtime visuals.
 */
export function getOvertimeHexState(
  clockSeconds: number,
  overtimeStartSec: number,
): OvertimeHexState {
  if (clockSeconds < overtimeStartSec) {
    return {
      active: false,
      circumradius: HEX_CIRCUMRADIUS,
      inradius: HEX_INRADIUS,
      progress: 0,
    };
  }

  const elapsed = clockSeconds - overtimeStartSec;
  const circumradius = Math.max(
    OVERTIME_MIN_CIRCUMRADIUS,
    HEX_CIRCUMRADIUS - elapsed * OVERTIME_SHRINK_RATE,
  );
  const span = Math.max(1e-6, HEX_CIRCUMRADIUS - OVERTIME_MIN_CIRCUMRADIUS);
  const progress = Math.max(
    0,
    Math.min(1, (HEX_CIRCUMRADIUS - circumradius) / span),
  );

  return {
    active: true,
    circumradius,
    inradius: circumradius * SQRT3_OVER_2,
    progress,
  };
}
