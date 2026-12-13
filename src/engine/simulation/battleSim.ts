import {
  AthleteAIState,
  AthleteProfile,
  CoachState,
  CoachTacticId,
  DrawReason,
  EliminationEvent,
  FactionId,
  LiveAthleteState,
  MatchArchiveRecord,
} from '../../types/league';
import { TACTIC_PROFILES } from './coachAI';
import { calculateAthleteMatchFantasyPoints } from './fantasyScoring';
import { beats, FACTION_LIST, FACTIONS } from './leagueData';
import { hashSeed, hashToUnitFloat } from './prng';

export const SIM_FIXED_DT = 1 / 30; // Authoritative 30Hz simulation timestep
export const MAX_SIM_TICKS = 3600; // 120 seconds maximum duration before explicit stalemate draw
export const ARENA_HALF_W = 28; // X: -28 to +28 (56m)
export const ARENA_HALF_D = 19; // Z: -19 to +19 (38m)
export const ELIM_RADIUS = 1.48;
export const OVERTIME_START_SEC = 36;

export interface BattleStepResult {
  newEliminations: EliminationEvent[];
  finished: boolean;
  isDraw: boolean;
  drawReason: DrawReason;
  winner: FactionId | null;
}

interface CollisionCandidate {
  attacker: LiveAthleteState;
  victim: LiveAthleteState;
  distSq: number;
  closingSpeed: number;
}

const EPSILON = 1e-9;

export class BattleSimulation {
  public readonly matchId: string;
  public readonly seed: number;
  public readonly season: number;
  public readonly week: number;
  public readonly matchInWeek: number;

  /** Athletes kept in caller-supplied array order for public inspection/rendering. */
  public athletes: LiveAthleteState[] = [];
  /** Canonical ID-sorted view used internally so floating-point sums and scans are 100% order-invariant. */
  private canonicalAthletes: LiveAthleteState[] = [];
  public profileMap = new Map<string, AthleteProfile>();
  public tactics: Record<FactionId, CoachTacticId>;

  public tickCount = 0;
  public clock = 0;
  public overtimeActive = false;
  public overtimeRadius = 34;
  public eliminationsLog: EliminationEvent[] = [];
  public factionEliminationOrder: FactionId[] = [];
  public factionEliminationBatches: Array<{ tick: number; factions: FactionId[] }> = [];
  public finished = false;
  public isDraw = false;
  public drawReason: DrawReason = null;
  public winner: FactionId | null = null;
  public tiedFactions: FactionId[] = [];
  public crowdHype = 38;
  private elimCounter = 0;

  constructor(
    matchId: string,
    season: number,
    week: number,
    matchInWeek: number,
    profiles: AthleteProfile[],
    coaches: Record<FactionId, CoachState>,
    seed?: number,
  ) {
    this.matchId = matchId;
    this.season = season;
    this.week = week;
    this.matchInWeek = matchInWeek;
    this.seed =
      seed !== undefined
        ? seed >>> 0
        : hashSeed('rps_wars_eternal_sim_v2', matchId, season, week, matchInWeek);

    this.tactics = {
      rock: coaches.rock.currentTactic,
      paper: coaches.paper.currentTactic,
      scissors: coaches.scissors.currentTactic,
    };

    for (const p of profiles) {
      this.profileMap.set(p.id, p);
    }

    this.spawnFormations(profiles);
  }

  private spawnFormations(profiles: AthleteProfile[]): void {
    // Equilateral triad anchor zones around the championship pitch
    const anchors: Record<FactionId, { cx: number; cz: number }> = {
      rock: { cx: -17.5, cz: 9.5 },
      paper: { cx: 17.5, cz: 9.5 },
      scissors: { cx: 0, cz: -13.2 },
    };

    // Group by faction and sort canonically by ID so formation slot assignment
    // is completely independent of the caller's profiles array ordering.
    const byFaction: Record<FactionId, AthleteProfile[]> = {
      rock: [],
      paper: [],
      scissors: [],
    };
    for (const p of profiles) {
      byFaction[p.faction].push(p);
    }
    for (const f of FACTION_LIST) {
      byFaction[f].sort((a, b) => a.id.localeCompare(b.id));
    }

    const spawnedById = new Map<string, LiveAthleteState>();

    for (const faction of FACTION_LIST) {
      const group = byFaction[faction];
      const anchor = anchors[faction];
      const tactic = TACTIC_PROFILES[this.tactics[faction]];

      // Forward unit vector pointing from faction anchor toward pitch center (0, 0)
      const distToCenter = Math.hypot(-anchor.cx, -anchor.cz) || 1;
      const fx = -anchor.cx / distToCenter;
      const fz = -anchor.cz / distToCenter;
      // Right lateral unit vector perpendicular to forward
      const rx = -fz;
      const rz = fx;
      // Three.js rotation.y convention: local +Z is forward -> atan2(vx, vz)
      const facing = Math.atan2(fx, fz);

      group.forEach((profile, idx) => {
        let fwd = 0;
        let lat = 0;

        if (tactic.formationStyle === 'wedge') {
          const row = Math.floor(idx / 3);
          const col = (idx % 3) - 1;
          fwd = 3.2 - row * 1.65 - Math.abs(col) * 0.8;
          lat = col * (2.2 + row * 0.75);
        } else if (tactic.formationStyle === 'phalanx') {
          const row = idx < 5 ? 0 : idx < 9 ? 1 : 2;
          const rowCount = row === 0 ? 5 : row === 1 ? 4 : 2;
          const posInRow = row === 0 ? idx : row === 1 ? idx - 5 : idx - 9;
          fwd = 1.4 - row * 1.4;
          lat = (posInRow - (rowCount - 1) / 2) * 1.85;
        } else if (tactic.formationStyle === 'wings') {
          const side = idx % 2 === 0 ? 1 : -1;
          const rank = Math.floor(idx / 2);
          fwd = 1.6 - rank * 1.1;
          lat = side * (3.6 + (rank % 3) * 1.4);
        } else if (tactic.formationStyle === 'dispersed') {
          const angle = (idx / Math.max(1, group.length)) * Math.PI * 2;
          fwd = Math.cos(angle) * 3.2;
          lat = Math.sin(angle) * 5.6;
        } else {
          // chevron
          const row = idx < 4 ? 0 : idx < 8 ? 1 : 2;
          const rowCount = row === 0 ? 4 : row === 1 ? 4 : 3;
          const posInRow = row === 0 ? idx : row === 1 ? idx - 4 : idx - 8;
          fwd = 2.0 - row * 1.6;
          lat = (posInRow - (rowCount - 1) / 2) * 2.55;
        }

        // Seeded, per-athlete deterministic jitter (independent of array order)
        const jitterX = (hashToUnitFloat(this.seed, 'spawn_jx', profile.id) - 0.5) * 0.9;
        const jitterZ = (hashToUnitFloat(this.seed, 'spawn_jz', profile.id) - 0.5) * 0.9;
        const stridePhase =
          hashToUnitFloat(this.seed, 'spawn_stride', profile.id) * Math.PI * 2;

        const worldX = Math.max(
          -ARENA_HALF_W + 2,
          Math.min(ARENA_HALF_W - 2, anchor.cx + fx * fwd + rx * lat + jitterX),
        );
        const worldZ = Math.max(
          -ARENA_HALF_D + 2,
          Math.min(ARENA_HALF_D - 2, anchor.cz + fz * fwd + rz * lat + jitterZ),
        );

        spawnedById.set(profile.id, {
          id: profile.id,
          faction,
          number: profile.number,
          name: profile.name,
          x: worldX,
          z: worldZ,
          vx: 0,
          vz: 0,
          facing,
          alive: true,
          eliminatedAt: null,
          eliminatedBy: null,
          stamina: 100,
          sprinting: false,
          aiState: 'HUNT',
          targetId: null,
          matchElims: 0,
          clutchElims: 0,
          attackAnim: 0,
          hitFlash: 0,
          stridePhase,
        });
      });
    }

    // Preserve the exact input order in this.athletes while keeping a canonical
    // ID-sorted array for order-invariant physics reductions.
    this.athletes = profiles.map((p) => spawnedById.get(p.id)!);
    this.canonicalAthletes = [...this.athletes].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
  }

  public getAliveCounts(): Record<FactionId, number> {
    const counts: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    for (const a of this.canonicalAthletes) {
      if (a.alive) counts[a.faction] += 1;
    }
    return counts;
  }

  public getEliminationCounts(): Record<FactionId, number> {
    const elims: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    for (const a of this.canonicalAthletes) {
      elims[a.faction] += a.matchElims;
    }
    return elims;
  }

  /**
   * Advances the simulation by exactly one fixed 30Hz timestep (SIM_FIXED_DT).
   * Both live rendered gameplay (via accumulator) and headless simulation call this
   * exact method so outcomes are bit-for-bit identical.
   */
  public stepFixed(): BattleStepResult {
    if (this.finished) {
      return {
        newEliminations: [],
        finished: true,
        isDraw: this.isDraw,
        drawReason: this.drawReason,
        winner: this.winner,
      };
    }

    const dt = SIM_FIXED_DT;
    this.tickCount += 1;
    this.clock = this.tickCount * SIM_FIXED_DT;
    this.crowdHype = Math.max(22, this.crowdHype - dt * 2.6);

    // Overtime ring activation to force decisive engagements
    if (this.clock >= OVERTIME_START_SEC) {
      this.overtimeActive = true;
      const otElapsed = this.clock - OVERTIME_START_SEC;
      this.overtimeRadius = Math.max(1.2, 31 - otElapsed * 1.15);
    }

    const preCounts = this.getAliveCounts();
    const aliveFactionsBefore = FACTION_LIST.filter((f) => preCounts[f] > 0);
    if (aliveFactionsBefore.length <= 1) {
      this.finalizeOutcome(aliveFactionsBefore, aliveFactionsBefore, false);
      return {
        newEliminations: [],
        finished: true,
        isDraw: this.isDraw,
        drawReason: this.drawReason,
        winner: this.winner,
      };
    }

    const onlyTwoLeft = aliveFactionsBefore.length === 2;
    const dominantDuelist =
      onlyTwoLeft && beats(aliveFactionsBefore[0], aliveFactionsBefore[1])
        ? aliveFactionsBefore[0]
        : onlyTwoLeft
          ? aliveFactionsBefore[1]
          : null;

    // Precompute faction centroids in canonical ID order (bit-identical floating-point sums)
    const centroids: Record<FactionId, { x: number; z: number; count: number }> = {
      rock: { x: 0, z: 0, count: 0 },
      paper: { x: 0, z: 0, count: 0 },
      scissors: { x: 0, z: 0, count: 0 },
    };
    for (const a of this.canonicalAthletes) {
      if (!a.alive) continue;
      centroids[a.faction].x += a.x;
      centroids[a.faction].z += a.z;
      centroids[a.faction].count += 1;
    }
    for (const f of FACTION_LIST) {
      if (centroids[f].count > 0) {
        centroids[f].x /= centroids[f].count;
        centroids[f].z /= centroids[f].count;
      }
    }

    // 1. Utility-based AI steering + movement phase
    // Compute next positions from a read-only snapshot of positions/velocities so
    // athlete iteration order cannot affect another athlete's steering on the same tick.
    const posSnapshot = new Map<
      string,
      { x: number; z: number; vx: number; vz: number }
    >();
    for (const a of this.canonicalAthletes) {
      posSnapshot.set(a.id, { x: a.x, z: a.z, vx: a.vx, vz: a.vz });
    }

    for (const a of this.canonicalAthletes) {
      if (!a.alive) {
        if (a.hitFlash > 0) a.hitFlash = Math.max(0, a.hitFlash - dt * 2.5);
        continue;
      }

      if (a.attackAnim > 0) a.attackAnim = Math.max(0, a.attackAnim - dt * 3.0);
      if (a.hitFlash > 0) a.hitFlash = Math.max(0, a.hitFlash - dt * 2.5);

      const profile = this.profileMap.get(a.id)!;
      const tactic = TACTIC_PROFILES[this.tactics[a.faction]];
      const preyFaction = FACTIONS[a.faction].prey;
      const predFaction = FACTIONS[a.faction].predator;
      const selfSnap = posSnapshot.get(a.id)!;

      let nearestPrey: LiveAthleteState | null = null;
      let nearestPreyDistSq = Infinity;
      let nearestPred: LiveAthleteState | null = null;
      let nearestPredDistSq = Infinity;

      let evadeX = 0;
      let evadeZ = 0;
      let sepX = 0;
      let sepZ = 0;
      let allyX = 0;
      let allyZ = 0;
      let nearbyAllies = 0;

      for (const other of this.canonicalAthletes) {
        if (!other.alive || other.id === a.id) continue;
        const otherSnap = posSnapshot.get(other.id)!;
        const dx = otherSnap.x - selfSnap.x;
        const dz = otherSnap.z - selfSnap.z;
        const dSq = dx * dx + dz * dz;

        if (other.faction === preyFaction) {
          const isCloser = dSq < nearestPreyDistSq - EPSILON;
          const isTieBetter =
            nearestPrey !== null &&
            Math.abs(dSq - nearestPreyDistSq) <= EPSILON &&
            hashSeed(this.seed, this.tickCount, 'prey_tie', a.id, other.id) <
              hashSeed(this.seed, this.tickCount, 'prey_tie', a.id, nearestPrey.id);
          if (isCloser || isTieBetter) {
            nearestPreyDistSq = dSq;
            nearestPrey = other;
          }
        } else if (other.faction === predFaction) {
          const isCloser = dSq < nearestPredDistSq - EPSILON;
          const isTieBetter =
            nearestPred !== null &&
            Math.abs(dSq - nearestPredDistSq) <= EPSILON &&
            hashSeed(this.seed, this.tickCount, 'pred_tie', a.id, other.id) <
              hashSeed(this.seed, this.tickCount, 'pred_tie', a.id, nearestPred.id);
          if (isCloser || isTieBetter) {
            nearestPredDistSq = dSq;
            nearestPred = other;
          }
          // Repulsion field from all predators within 14m
          if (dSq < 196 && dSq > 0.001) {
            const dist = Math.sqrt(dSq);
            const strength = Math.pow((14 - dist) / 14, 1.85);
            evadeX -= (dx / dist) * strength;
            evadeZ -= (dz / dist) * strength;
          }
        } else {
          // Same faction: personal separation + tactical cohesion
          if (dSq < 6.25 && dSq > 0.001) {
            const dist = Math.sqrt(dSq);
            sepX -= (dx / dist) * ((2.5 - dist) / 2.5);
            sepZ -= (dz / dist) * ((2.5 - dist) / 2.5);
          } else if (dSq < 120) {
            allyX += dx;
            allyZ += dz;
            nearbyAllies += 1;
          }
        }
      }

      const nearestPreyDist = Math.sqrt(nearestPreyDistSq);
      const nearestPredDist = Math.sqrt(nearestPredDistSq);

      const attrAgg = profile.attributes.aggression / 100;
      const attrTac = profile.attributes.tactics / 100;
      const attrClutch = profile.attributes.clutch / 100;
      const outnumbered = preCounts[a.faction] <= 3;

      // Apply coach earlyAggression smoothly during the opening 12 seconds
      const earlyFactor =
        this.clock < 12
          ? 1 + (tactic.earlyAggression - 1) * (1 - this.clock / 12)
          : 1.0;

      // Strategic 3-way macro awareness: hesitate finishing last 1-2 prey if predator is strong
      const prematureWipePenalty =
        !onlyTwoLeft && preCounts[preyFaction] <= 2 && preCounts[predFaction] >= 5
          ? 0.55 + (1 - attrTac) * 0.35
          : 1.0;

      const huntUtility =
        nearestPrey !== null
          ? (22 / (nearestPreyDist + 3.2)) *
              tactic.huntWeight *
              earlyFactor *
              (0.7 + attrAgg * 0.65) *
              prematureWipePenalty +
            (dominantDuelist === a.faction ? 3.5 : 0)
          : 0;

      const evadeUtility =
        nearestPred !== null
          ? (18.5 / (nearestPredDist + 1.8)) *
            tactic.evadeWeight *
            (1.15 - attrAgg * 0.25)
          : 0;

      const flankUtility =
        nearestPrey !== null && nearestPreyDist > 5.5 && nearestPreyDist < 22
          ? 1.45 * tactic.flankWeight * attrTac * prematureWipePenalty
          : 0;

      const regroupUtility =
        nearbyAllies < 2 && preCounts[a.faction] >= 4 && nearestPredDist < 14
          ? 1.6 * tactic.cohesionWeight
          : 0;

      let aiState: AthleteAIState = 'HUNT';
      if (outnumbered && (this.overtimeActive || nearestPreyDist < 7)) {
        aiState = 'CLUTCH_DUEL';
      } else if (evadeUtility > huntUtility * 1.12 && nearestPredDist < 11.5) {
        aiState = 'EVADE';
      } else if (regroupUtility > huntUtility && regroupUtility > evadeUtility) {
        aiState = 'REGROUP';
      } else if (flankUtility > huntUtility * 0.9 && nearestPreyDist > 7) {
        aiState = 'FLANK';
      } else {
        aiState = 'HUNT';
      }
      a.aiState = aiState;
      a.targetId = nearestPrey ? nearestPrey.id : null;

      let steerX = 0;
      let steerZ = 0;

      if (nearestPrey) {
        const preySnap = posSnapshot.get(nearestPrey.id)!;
        const leadTime = Math.min(0.65, nearestPreyDist * 0.045) * attrTac;
        const tx = preySnap.x + preySnap.vx * leadTime;
        const tz = preySnap.z + preySnap.vz * leadTime;
        const dx = tx - selfSnap.x;
        const dz = tz - selfSnap.z;
        const len = Math.hypot(dx, dz) || 1;
        const hx = dx / len;
        const hz = dz / len;

        if (aiState === 'FLANK') {
          const side = (a.number % 2 === 0 ? 1 : -1) * 0.54;
          steerX += (hx - hz * side) * (1.2 + huntUtility * 0.25);
          steerZ += (hz + hx * side) * (1.2 + huntUtility * 0.25);
        } else {
          const huntMult = aiState === 'EVADE' ? 0.35 : 1.35 + huntUtility * 0.3;
          steerX += hx * huntMult;
          steerZ += hz * huntMult;
        }
      }

      const evadeLen = Math.hypot(evadeX, evadeZ);
      if (evadeLen > 0.001) {
        const evadeMult =
          aiState === 'EVADE'
            ? 2.25
            : aiState === 'CLUTCH_DUEL'
              ? 1.15
              : 1.25 * tactic.evadeWeight;
        steerX += (evadeX / evadeLen) * evadeMult;
        steerZ += (evadeZ / evadeLen) * evadeMult;
      }

      if (aiState === 'REGROUP' && centroids[a.faction].count > 1) {
        const cx = centroids[a.faction].x - selfSnap.x;
        const cz = centroids[a.faction].z - selfSnap.z;
        const cLen = Math.hypot(cx, cz) || 1;
        steerX += (cx / cLen) * 1.1;
        steerZ += (cz / cLen) * 1.1;
      } else if (nearbyAllies > 0 && tactic.cohesionWeight > 1.0) {
        const aLen = Math.hypot(allyX, allyZ) || 1;
        steerX += (allyX / aLen) * 0.35 * (tactic.cohesionWeight - 0.8);
        steerZ += (allyZ / aLen) * 0.35 * (tactic.cohesionWeight - 0.8);
      }

      steerX += sepX * 1.45;
      steerZ += sepZ * 1.45;

      // Soft arena wall avoidance
      const margin = 4.2;
      if (selfSnap.x < -ARENA_HALF_W + margin) {
        steerX += ((-ARENA_HALF_W + margin - selfSnap.x) / margin) * 2.6;
      } else if (selfSnap.x > ARENA_HALF_W - margin) {
        steerX -= ((selfSnap.x - (ARENA_HALF_W - margin)) / margin) * 2.6;
      }
      if (selfSnap.z < -ARENA_HALF_D + margin) {
        steerZ += ((-ARENA_HALF_D + margin - selfSnap.z) / margin) * 2.6;
      } else if (selfSnap.z > ARENA_HALF_D - margin) {
        steerZ -= ((selfSnap.z - (ARENA_HALF_D - margin)) / margin) * 2.6;
      }

      // Overtime ring inward pull
      if (this.overtimeActive) {
        const distCenter = Math.hypot(selfSnap.x, selfSnap.z);
        if (distCenter > this.overtimeRadius - 2.2) {
          const pull = (distCenter - (this.overtimeRadius - 2.2)) * 1.35;
          steerX -= (selfSnap.x / (distCenter || 1)) * pull;
          steerZ -= (selfSnap.z / (distCenter || 1)) * pull;
        }
      }

      // Deterministic organic juke phase keyed by match seed + athlete ID
      const jukePhase =
        hashToUnitFloat(this.seed, 'juke_phase', a.id) * Math.PI * 2;
      steerX += Math.sin(this.clock * 2.3 + jukePhase) * 0.16;
      steerZ += Math.cos(this.clock * 1.9 + jukePhase * 1.3) * 0.16;

      // Normalize desired velocity (consistent +Z-forward convention: sin(facing)=X, cos(facing)=Z)
      const steerMag = Math.hypot(steerX, steerZ);
      const dirX = steerMag > 0.001 ? steerX / steerMag : Math.sin(a.facing);
      const dirZ = steerMag > 0.001 ? steerZ / steerMag : Math.cos(a.facing);

      const wantsSprint =
        (aiState === 'EVADE' && nearestPredDist < 8.5) ||
        (aiState === 'HUNT' && nearestPreyDist < 9.5) ||
        aiState === 'CLUTCH_DUEL' ||
        dominantDuelist === a.faction;

      if (wantsSprint && a.stamina > tactic.sprintThreshold * 0.5) {
        a.sprinting = true;
        const drain = (24 - profile.attributes.stamina * 0.12) * dt;
        a.stamina = Math.max(0, a.stamina - drain);
      } else {
        a.sprinting = false;
        const regen = (11 + profile.attributes.stamina * 0.1) * dt;
        a.stamina = Math.min(100, a.stamina + regen);
      }

      const baseSpeed = 5.4 + (profile.attributes.speed / 100) * 3.1;
      const sprintBonus = a.sprinting ? 1.24 : 1.0;
      const clutchBonus =
        outnumbered || this.overtimeActive ? 1 + attrClutch * 0.08 : 1.0;
      const pursuitLockBonus = dominantDuelist === a.faction ? 1.28 : 1.0;
      const targetSpeed = baseSpeed * sprintBonus * clutchBonus * pursuitLockBonus;

      const accel = 5.5 + (profile.attributes.agility / 100) * 7.5;
      const blend = 1 - Math.exp(-accel * dt);
      a.vx += (dirX * targetSpeed - a.vx) * blend;
      a.vz += (dirZ * targetSpeed - a.vz) * blend;

      a.x += a.vx * dt;
      a.z += a.vz * dt;

      // Hard pitch clamp
      const boundX = ARENA_HALF_W - 0.9;
      const boundZ = ARENA_HALF_D - 0.9;
      if (a.x < -boundX) {
        a.x = -boundX;
        a.vx = Math.abs(a.vx) * 0.4;
      } else if (a.x > boundX) {
        a.x = boundX;
        a.vx = -Math.abs(a.vx) * 0.4;
      }
      if (a.z < -boundZ) {
        a.z = -boundZ;
        a.vz = Math.abs(a.vz) * 0.4;
      } else if (a.z > boundZ) {
        a.z = boundZ;
        a.vz = -Math.abs(a.vz) * 0.4;
      }

      if (this.overtimeActive) {
        const dCenter = Math.hypot(a.x, a.z);
        if (dCenter > this.overtimeRadius) {
          const clampScale = this.overtimeRadius / dCenter;
          a.x *= clampScale;
          a.z *= clampScale;
        }
      }

      const speedNow = Math.hypot(a.vx, a.vz);
      if (speedNow > 0.25) {
        const desiredFacing = Math.atan2(a.vx, a.vz);
        let diff = desiredFacing - a.facing;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        a.facing += diff * Math.min(1, dt * 11);
        a.stridePhase += speedNow * dt * 2.15;
      }
    }

    // 2. TWO-STAGE SIMULTANEOUS COLLISION RESOLUTION
    const newEliminations = this.resolveCollisionsTwoStage(preCounts);

    // 3. Evaluate Victory, Simultaneous Wipeout, Complete Arena Wipeout, or Stalemate Cap
    const postCounts = this.getAliveCounts();
    const survivingFactions = FACTION_LIST.filter((f) => postCounts[f] > 0);
    const hitTimeLimit =
      survivingFactions.length > 1 && this.tickCount >= MAX_SIM_TICKS;

    if (survivingFactions.length <= 1 || hitTimeLimit) {
      this.finalizeOutcome(survivingFactions, aliveFactionsBefore, hitTimeLimit);
    }

    return {
      newEliminations,
      finished: this.finished,
      isDraw: this.isDraw,
      drawReason: this.drawReason,
      winner: this.winner,
    };
  }

  /**
   * Two-stage simultaneous collision resolution:
   * - Stage 1 evaluates all valid collisions against an immutable snapshot of athletes
   *   alive at the start of the collision phase. An athlete eliminated on this tick
   *   can still simultaneously eliminate its own valid prey.
   * - Stage 2 selects exactly one attacker per victim using a deterministic,
   *   faction-neutral, array-order-independent rule (distance -> closing speed -> seeded hash),
   *   then commits all eliminations together.
   */
  public resolveCollisionsTwoStage(
    preCounts: Record<FactionId, number> = this.getAliveCounts(),
  ): EliminationEvent[] {
    const elimRadiusSq = ELIM_RADIUS * ELIM_RADIUS;

    // Stage 1: Snapshot alive athletes before ANY elimination mutates state
    const aliveSnapshot = this.canonicalAthletes.filter((a) => a.alive);
    const candidatesByVictim = new Map<string, CollisionCandidate[]>();

    for (let i = 0; i < aliveSnapshot.length; i++) {
      const a = aliveSnapshot[i];
      for (let j = i + 1; j < aliveSnapshot.length; j++) {
        const b = aliveSnapshot[j];
        if (a.faction === b.faction) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > elimRadiusSq) continue;

        let attacker: LiveAthleteState | null = null;
        let victim: LiveAthleteState | null = null;
        if (beats(a.faction, b.faction)) {
          attacker = a;
          victim = b;
        } else if (beats(b.faction, a.faction)) {
          attacker = b;
          victim = a;
        }

        if (attacker && victim) {
          const dist = Math.sqrt(dSq);
          const toVictimX = victim.x - attacker.x;
          const toVictimZ = victim.z - attacker.z;
          const nx = dist > EPSILON ? toVictimX / dist : 0;
          const nz = dist > EPSILON ? toVictimZ / dist : 0;
          const closingSpeed =
            (attacker.vx - victim.vx) * nx + (attacker.vz - victim.vz) * nz;

          let list = candidatesByVictim.get(victim.id);
          if (!list) {
            list = [];
            candidatesByVictim.set(victim.id, list);
          }
          list.push({ attacker, victim, distSq: dSq, closingSpeed });
        }
      }
    }

    if (candidatesByVictim.size === 0) {
      return [];
    }

    // Stage 2: Resolve exactly one attacker per victim deterministically & faction-neutrally
    const resolved: Array<{ attacker: LiveAthleteState; victim: LiveAthleteState }> = [];

    for (const [victimId, candidates] of candidatesByVictim.entries()) {
      let chosen = candidates[0];
      for (let k = 1; k < candidates.length; k++) {
        const challenger = candidates[k];
        if (this.compareAttackers(challenger, chosen, victimId) < 0) {
          chosen = challenger;
        }
      }
      resolved.push({ attacker: chosen.attacker, victim: chosen.victim });
    }

    // Deterministic, faction-neutral, array-order-independent event ordering
    resolved.sort((a, b) => {
      const ha = hashSeed(this.seed, this.tickCount, 'elim_order', a.victim.id);
      const hb = hashSeed(this.seed, this.tickCount, 'elim_order', b.victim.id);
      if (ha !== hb) return ha - hb;
      return a.victim.id.localeCompare(b.victim.id);
    });

    // Apply all eliminations together
    for (const { attacker, victim } of resolved) {
      victim.alive = false;
      victim.eliminatedAt = this.clock;
      victim.eliminatedBy = attacker.id;
      victim.hitFlash = 1.0;

      attacker.matchElims += 1;
      attacker.attackAnim = 1.0;
      attacker.stamina = Math.min(100, attacker.stamina + 18);

      const wasClutch =
        preCounts[attacker.faction] <= 3 || this.overtimeActive;
      if (wasClutch) {
        attacker.clutchElims += 1;
      }
    }

    // Post-resolution faction counts & simultaneous faction wipeout tracking
    const postCounts = this.getAliveCounts();
    const wipedThisTick: FactionId[] = [];
    for (const f of FACTION_LIST) {
      if (preCounts[f] > 0 && postCounts[f] === 0) {
        wipedThisTick.push(f);
        if (!this.factionEliminationOrder.includes(f)) {
          this.factionEliminationOrder.push(f);
        }
      }
    }
    if (wipedThisTick.length > 0) {
      this.factionEliminationBatches.push({
        tick: this.tickCount,
        factions: wipedThisTick,
      });
    }

    // Emit elimination events with accurate post-tick remaining counts
    const newEliminations: EliminationEvent[] = [];
    for (const { attacker, victim } of resolved) {
      const wasClutch =
        preCounts[attacker.faction] <= 3 || this.overtimeActive;
      this.crowdHype = Math.min(
        100,
        this.crowdHype + (postCounts[victim.faction] === 0 ? 28 : 11),
      );
      this.elimCounter += 1;

      const ev: EliminationEvent = {
        id: `${this.matchId}_e${this.elimCounter}`,
        time: this.clock,
        killerId: attacker.id,
        killerName: attacker.name,
        killerFaction: attacker.faction,
        victimId: victim.id,
        victimName: victim.name,
        victimFaction: victim.faction,
        x: victim.x,
        z: victim.z,
        wasClutch,
        killerMatchElims: attacker.matchElims,
        remainingCounts: { ...postCounts },
      };
      this.eliminationsLog.push(ev);
      newEliminations.push(ev);
    }

    return newEliminations;
  }

  /**
   * Deterministic, faction-neutral attacker comparator when multiple attackers
   * eliminate the same victim on the same collision tick.
   * Returns < 0 if `a` wins credit over `b`.
   *
   * Tie-breaking hierarchy (zero dependence on array order or faction name):
   * 1. Closest distance (smallest distSq)
   * 2. Fastest closing speed toward the victim
   * 3. Deterministic seeded hash of (seed, tick, attacker.id, victim.id)
   */
  private compareAttackers(
    a: CollisionCandidate,
    b: CollisionCandidate,
    victimId: string,
  ): number {
    if (Math.abs(a.distSq - b.distSq) > EPSILON) {
      return a.distSq - b.distSq;
    }
    if (Math.abs(a.closingSpeed - b.closingSpeed) > EPSILON) {
      return b.closingSpeed - a.closingSpeed;
    }
    const ha = hashSeed(
      this.seed,
      this.tickCount,
      'attacker_tie',
      a.attacker.id,
      victimId,
    );
    const hb = hashSeed(
      this.seed,
      this.tickCount,
      'attacker_tie',
      b.attacker.id,
      victimId,
    );
    if (ha !== hb) return ha - hb;
    return a.attacker.id.localeCompare(b.attacker.id);
  }

  private finalizeOutcome(
    survivingFactions: FactionId[],
    aliveBeforeTick: FactionId[],
    hitTimeLimit: boolean,
  ): void {
    this.finished = true;
    this.crowdHype = 100;

    if (survivingFactions.length === 1) {
      this.isDraw = false;
      this.drawReason = null;
      this.winner = survivingFactions[0];
      this.tiedFactions = [];
    } else if (survivingFactions.length === 0) {
      // Complete arena wipeout: explicit draw among all factions alive entering the final tick
      this.isDraw = true;
      this.drawReason = 'arena_wipeout';
      this.winner = null;
      this.tiedFactions = [...aliveBeforeTick];
    } else if (hitTimeLimit) {
      // Overtime stalemate cap: explicit draw among all remaining factions
      this.isDraw = true;
      this.drawReason = 'time_limit';
      this.winner = null;
      this.tiedFactions = [...survivingFactions];
    } else {
      // Explicit defensive guard: never fabricate a winning faction
      this.isDraw = true;
      this.drawReason = 'arena_wipeout';
      this.winner = null;
      this.tiedFactions = [...aliveBeforeTick];
    }
  }

  /**
   * Builds a persistent archive record for a COMPLETED match.
   * Refuses to archive unfinished matches.
   */
  public buildArchiveRecord(
    simulatedOffline: boolean,
    postMatchSummary: string[],
  ): MatchArchiveRecord {
    if (!this.finished) {
      throw new Error(
        `Cannot build archive record for unfinished match ${this.matchId}`,
      );
    }

    const finalCounts = this.getAliveCounts();
    const elimCounts = this.getEliminationCounts();
    const winner = this.winner;
    const isDraw = this.isDraw || winner === null;

    let runnerUp: FactionId | null = null;
    let thirdPlace: FactionId | null = null;

    if (!isDraw && winner !== null) {
      const losers = FACTION_LIST.filter((f) => f !== winner);

      // Check if both losers were wiped on the exact same tick
      const firstBatch = this.factionEliminationBatches[0];
      const bothWipedTogether =
        firstBatch !== undefined &&
        losers.every((f) => firstBatch.factions.includes(f));

      if (bothWipedTogether) {
        // Faction-neutral placement tie-break: higher eliminations -> deterministic hash
        const ordered = [...losers].sort((a, b) => {
          if (elimCounts[b] !== elimCounts[a]) return elimCounts[b] - elimCounts[a];
          return (
            hashSeed(this.seed, 'loser_rank', a) -
            hashSeed(this.seed, 'loser_rank', b)
          );
        });
        runnerUp = ordered[0];
        thirdPlace = ordered[1];
      } else {
        const firstOut = this.factionEliminationOrder.find((f) => f !== winner);
        thirdPlace = firstOut ?? losers[0];
        runnerUp = losers.find((f) => f !== thirdPlace) ?? losers[1];
      }
    } else {
      // Explicit draw: any faction eliminated prior to the draw is explicitly thirdPlace
      const priorEliminated = FACTION_LIST.filter(
        (f) => !this.tiedFactions.includes(f),
      );
      thirdPlace = priorEliminated[0] ?? null;
      runnerUp = null;
    }

    // Score fantasy points per athlete via single authoritative function
    const performers = this.canonicalAthletes.map((a) => {
      const score = calculateAthleteMatchFantasyPoints({
        faction: a.faction,
        matchElims: a.matchElims,
        clutchElims: a.clutchElims,
        alive: a.alive,
        eliminatedAt: a.eliminatedAt,
        winner,
        isDraw,
      });
      return {
        athleteId: a.id,
        name: a.name,
        faction: a.faction,
        eliminations: a.matchElims,
        survived: a.alive,
        fantasyPoints: score.totalPoints,
      };
    });

    performers.sort((a, b) => {
      if (b.fantasyPoints !== a.fantasyPoints) return b.fantasyPoints - a.fantasyPoints;
      if (b.eliminations !== a.eliminations) return b.eliminations - a.eliminations;
      const ha = hashSeed(this.seed, 'mvp_tie', a.athleteId);
      const hb = hashSeed(this.seed, 'mvp_tie', b.athleteId);
      if (ha !== hb) return ha - hb;
      return a.athleteId.localeCompare(b.athleteId);
    });

    const mvp = performers[0];

    // Turning point & headline
    const wipeEvent = this.eliminationsLog.find(
      (e) => e.remainingCounts[e.victimFaction] === 0,
    );

    let turningPoint: string;
    let headline: string;

    if (isDraw) {
      const tiedNames = this.tiedFactions
        .map((f) => FACTIONS[f].teamName)
        .join(' & ');
      turningPoint =
        this.drawReason === 'arena_wipeout'
          ? `At ${this.clock.toFixed(1)}s, simultaneous eliminations cleared the entire pitch in a complete arena wipeout (${tiedNames} tied).`
          : `At ${this.clock.toFixed(1)}s, the match reached the overtime stalemate cap with ${tiedNames} deadlocked.`;
      headline =
        this.drawReason === 'arena_wipeout'
          ? `Arena Wipeout Draw in S${this.season} W${this.week} — ${mvp.name} Leads With ${mvp.eliminations} Eliminations`
          : `Overtime Deadlock Draw in S${this.season} W${this.week} (${tiedNames})`;
    } else {
      const winMeta = FACTIONS[winner];
      const firstWipe = this.factionEliminationOrder[0];
      turningPoint = wipeEvent
        ? `At ${wipeEvent.time.toFixed(1)}s, ${wipeEvent.killerName} (${FACTIONS[wipeEvent.killerFaction].name}) eliminated the final ${FACTIONS[wipeEvent.victimFaction].name} athlete, tilting the endgame in favor of ${winMeta.teamName}.`
        : firstWipe
          ? `${FACTIONS[firstWipe].teamName} fell first, allowing ${winMeta.teamName} to control the closing phase.`
          : `${winMeta.teamName} executed ${TACTIC_PROFILES[this.tactics[winner]].label} cleanly through the final whistle.`;
      headline = `${winMeta.teamName} Claim S${this.season} W${this.week} Victory Behind ${mvp.name}'s ${mvp.eliminations}-Elimination Showcase`;
    }

    return {
      id: this.matchId,
      seed: this.seed,
      season: this.season,
      week: this.week,
      matchInWeek: this.matchInWeek,
      timestamp: Date.now(),
      simulatedOffline,
      isDraw,
      drawReason: this.drawReason,
      tiedFactions: [...this.tiedFactions],
      winner,
      runnerUp,
      thirdPlace,
      durationSeconds: Number(this.clock.toFixed(2)),
      overtimeTriggered: this.overtimeActive,
      finalCounts,
      eliminationsByFaction: elimCounts,
      tacticsUsed: { ...this.tactics },
      mvp,
      turningPoint,
      headline,
      postMatchSummary,
      topPerformers: performers.slice(0, 6),
    };
  }
}

/**
 * Runs a full 33-athlete 3-way match headlessly at fixed 30Hz (SIM_FIXED_DT).
 * Produces bit-for-bit identical outcomes to rendered gameplay with the same seed.
 */
export function runHeadlessMatch(
  matchId: string,
  season: number,
  week: number,
  matchInWeek: number,
  profiles: AthleteProfile[],
  coaches: Record<FactionId, CoachState>,
  seed?: number,
): { sim: BattleSimulation; archive: MatchArchiveRecord } {
  const sim = new BattleSimulation(
    matchId,
    season,
    week,
    matchInWeek,
    profiles,
    coaches,
    seed,
  );
  while (!sim.finished) {
    sim.stepFixed();
  }
  const summaryLine = sim.isDraw
    ? `Offline simulation ended in an explicit draw (${sim.drawReason === 'arena_wipeout' ? 'complete arena wipeout' : 'time limit'}) at ${sim.clock.toFixed(1)}s.`
    : `Offline simulation completed in ${sim.clock.toFixed(1)}s with ${FACTIONS[sim.winner!].teamName} standing last.`;

  const archive = sim.buildArchiveRecord(true, [summaryLine]);
  return { sim, archive };
}
