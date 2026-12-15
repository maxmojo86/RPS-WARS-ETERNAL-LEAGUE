import {
  ArenaVersion,
  AthleteAIState,
  AthleteProfile,
  AthleteTacticalRole,
  CoachState,
  CoachTacticId,
  DrawReason,
  EliminationEvent,
  FactionId,
  FactionStanding,
  FactionStrategicSnapshot,
  LiveAthleteState,
  MatchArchiveRecord,
  MatchStrategicTelemetry,
  StrategicDoctrineId,
  StrategicEvent,
} from '../../types/league';
import {
  closestPointInHexagon,
  computeHexBoundaryAvoidance,
  CURRENT_ARENA_VERSION,
  FACTION_SECTORS,
  getOvertimeHexState,
  HEX_AVOIDANCE_MARGIN,
  HEX_BOUNDARY_MARGIN,
  HEX_CIRCUMRADIUS,
  localFactionToWorld,
} from './arenaGeometry';
import {
  buildFactionStrategicSnapshot,
  CoachRuntimeState,
  createZeroDoctrineRecord,
  DOCTRINE_LIST,
  DOCTRINE_PROFILES,
  evaluateCoachStrategy,
  FactionWorldModel,
  normalizeCoachState,
  TACTIC_PROFILES,
} from './coachAI';
import { calculateAthleteMatchFantasyPoints } from './fantasyScoring';
import { beats, FACTION_LIST, FACTIONS } from './leagueData';
import { hashSeed, hashToUnitFloat } from './prng';

export const SIM_FIXED_DT = 1 / 30; // Authoritative 30Hz simulation timestep
export const MAX_SIM_TICKS = 3600; // 120 seconds maximum duration before explicit stalemate draw
export const ELIM_RADIUS = 1.48;
export const OVERTIME_START_SEC = 36;
const COACH_EVAL_INTERVAL_TICKS = 15; // 2Hz strategic reassessment (+ immediate on wipeout/elim triggers)

export function getFormationLocalOffset(
  style: (typeof TACTIC_PROFILES)[CoachTacticId]['formationStyle'],
  idx: number,
  groupSize: number,
): { fwd: number; lat: number } {
  if (style === 'wedge') {
    const slots: ReadonlyArray<{ fwd: number; lat: number }> = [
      { fwd: 3.1, lat: 0 },
      { fwd: 1.7, lat: -1.9 },
      { fwd: 1.7, lat: 1.9 },
      { fwd: 0.2, lat: -3.2 },
      { fwd: 0.2, lat: 0 },
      { fwd: 0.2, lat: 3.2 },
      { fwd: -1.3, lat: -4.2 },
      { fwd: -1.3, lat: 0 },
      { fwd: -1.3, lat: 4.2 },
      { fwd: -2.8, lat: -2.3 },
      { fwd: -2.8, lat: 2.3 },
    ];
    if (idx < slots.length) return slots[idx];
  } else if (style === 'phalanx') {
    const row = idx < 5 ? 0 : idx < 9 ? 1 : 2;
    const rowCount = row === 0 ? 5 : row === 1 ? 4 : 2;
    const posInRow = row === 0 ? idx : row === 1 ? idx - 5 : idx - 9;
    const spacing = row === 0 ? 1.9 : row === 1 ? 1.95 : 2.4;
    return {
      fwd: 1.6 - row * 1.6,
      lat: (posInRow - (rowCount - 1) / 2) * spacing,
    };
  } else if (style === 'wings') {
    if (idx === 0) {
      return { fwd: 2.2, lat: 0 };
    }
    const pair = Math.floor((idx - 1) / 2);
    const side = idx % 2 === 1 ? -1 : 1;
    return {
      fwd: 1.4 - pair * 1.15,
      lat: side * (3.1 + (pair % 3) * 1.05),
    };
  } else if (style === 'dispersed') {
    const angle = (idx / Math.max(1, groupSize)) * Math.PI * 2;
    return {
      fwd: Math.cos(angle) * 3.1,
      lat: Math.sin(angle) * 4.8,
    };
  }

  // chevron (balanced_press) and fallback
  const row = idx < 4 ? 0 : idx < 8 ? 1 : 2;
  const rowCount = row === 0 ? 4 : row === 1 ? 4 : 3;
  const posInRow = row === 0 ? idx : row === 1 ? idx - 4 : idx - 8;
  const spacing = row === 0 ? 2.3 : row === 1 ? 2.7 : 2.9;
  return {
    fwd: 2.0 - row * 1.7,
    lat: (posInRow - (rowCount - 1) / 2) * spacing,
  };
}

export interface BattleStepResult {
  newEliminations: EliminationEvent[];
  newStrategicEvents: StrategicEvent[];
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

interface BaitMark {
  baitFaction: FactionId;
  baitRunnerName: string;
  time: number;
}

interface FormationChangeWatch {
  time: number;
  losses: number;
  counted: boolean;
}

const EPSILON = 1e-9;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class BattleSimulation {
  public readonly matchId: string;
  public readonly seed: number;
  public readonly arenaVersion: ArenaVersion = CURRENT_ARENA_VERSION;
  public readonly season: number;
  public readonly week: number;
  public readonly matchInWeek: number;

  /** Athletes kept in caller-supplied array order for public inspection/rendering. */
  public athletes: LiveAthleteState[] = [];
  /** Canonical ID-sorted view used internally so floating-point sums and scans are 100% order-invariant. */
  private canonicalAthletes: LiveAthleteState[] = [];
  private athleteSlotIndex = new Map<string, number>();
  public profileMap = new Map<string, AthleteProfile>();
  public coaches: Record<FactionId, CoachState>;
  private standings?: Record<FactionId, FactionStanding>;
  public tactics: Record<FactionId, CoachTacticId>;
  public openingDoctrines: Record<FactionId, StrategicDoctrineId>;
  public coachRuntime: Record<FactionId, CoachRuntimeState>;
  private latestWorldModels: Partial<Record<FactionId, FactionWorldModel>> = {};

  public tickCount = 0;
  public clock = 0;
  public overtimeActive = false;
  public overtimeRadius = HEX_CIRCUMRADIUS;
  public eliminationsLog: EliminationEvent[] = [];
  public strategicEventsLog: StrategicEvent[] = [];
  public factionEliminationOrder: FactionId[] = [];
  public factionEliminationBatches: Array<{ tick: number; factions: FactionId[] }> = [];
  public finished = false;
  public isDraw = false;
  public drawReason: DrawReason = null;
  public winner: FactionId | null = null;
  public tiedFactions: FactionId[] = [];
  public crowdHype = 38;

  private elimCounter = 0;
  private stratEventCounter = 0;
  private lastElimTime = 0;
  private needsCoachEval = true;

  // Strategic telemetry & live interaction tracking
  private doctrineTicks: Record<FactionId, Record<StrategicDoctrineId, number>> = {
    rock: createZeroDoctrineRecord(),
    paper: createZeroDoctrineRecord(),
    scissors: createZeroDoctrineRecord(),
  };
  private doctrineLosses: Record<FactionId, Record<StrategicDoctrineId, number>> = {
    rock: createZeroDoctrineRecord(),
    paper: createZeroDoctrineRecord(),
    scissors: createZeroDoctrineRecord(),
  };
  private doctrineSwitches: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private successfulBaits: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private successfulEscapes: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private failedFormationChanges: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private betrayalTimingScore: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private prematurePreyWipeouts = new Set<FactionId>();
  private predatorWipeFacilitated = new Set<FactionId>();
  private baitedPredators = new Map<string, BaitMark>();
  private athleteInDanger = new Set<string>();
  private recentFormationWatch: Partial<Record<FactionId, FormationChangeWatch>> = {};
  private betrayalEnteredAt: Partial<Record<FactionId, number>> = {};
  private betrayalLosses: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };

  constructor(
    matchId: string,
    season: number,
    week: number,
    matchInWeek: number,
    profiles: AthleteProfile[],
    coaches: Record<FactionId, CoachState>,
    seed?: number,
    standings?: Record<FactionId, FactionStanding>,
  ) {
    this.matchId = matchId;
    this.season = season;
    this.week = week;
    this.matchInWeek = matchInWeek;
    this.seed =
      seed !== undefined
        ? seed >>> 0
        : hashSeed('rps_wars_eternal_sim_v2', matchId, season, week, matchInWeek);
    this.standings = standings;

    this.coaches = {
      rock: normalizeCoachState(coaches.rock),
      paper: normalizeCoachState(coaches.paper),
      scissors: normalizeCoachState(coaches.scissors),
    };

    this.tactics = {
      rock: this.coaches.rock.currentTactic,
      paper: this.coaches.paper.currentTactic,
      scissors: this.coaches.scissors.currentTactic,
    };

    this.openingDoctrines = {
      rock: this.coaches.rock.currentDoctrine,
      paper: this.coaches.paper.currentDoctrine,
      scissors: this.coaches.scissors.currentDoctrine,
    };

    this.coachRuntime = {
      rock: this.createCoachRuntime('rock'),
      paper: this.createCoachRuntime('paper'),
      scissors: this.createCoachRuntime('scissors'),
    };

    for (const p of profiles) {
      this.profileMap.set(p.id, p);
    }

    this.spawnFormations(profiles);
    // Run initial tick-0 strategic assessment so kickoff snapshot already carries live roles & world model
    this.evaluateAllCoaches(0, []);
    this.needsCoachEval = false;
  }

  private createCoachRuntime(faction: FactionId): CoachRuntimeState {
    const coach = this.coaches[faction];
    return {
      faction,
      formation: coach.currentTactic,
      doctrine: coach.currentDoctrine,
      phase: 'OPENING',
      lastDoctrineSwitchTime: -10,
      lastFormationSwitchTime: -10,
      lastRestraintEventTime: -12,
      objective: `${DOCTRINE_PROFILES[coach.currentDoctrine].description}`,
      lastInstruction: `Opening: ${TACTIC_PROFILES[coach.currentTactic].label} + ${DOCTRINE_PROFILES[coach.currentDoctrine].label}`,
      predatorThreat: 0.35,
      preyPreservation: 0.35,
      urgency: 0,
      rolesByAthleteId: new Map(),
      baitRunnerIds: [],
      arrows: [],
    };
  }

  private spawnFormations(profiles: AthleteProfile[]): void {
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
      const sector = FACTION_SECTORS[faction];
      const tactic = TACTIC_PROFILES[this.tactics[faction]];
      const facing = sector.facing;

      group.forEach((profile, idx) => {
        this.athleteSlotIndex.set(profile.id, idx);
        const base = getFormationLocalOffset(
          tactic.formationStyle,
          idx,
          group.length,
        );

        // Slot-symmetric deterministic micro-jitter in local faction coordinates:
        // preserves exact 120-degree rotational symmetry across all three factions.
        const jitterFwd =
          (hashToUnitFloat(this.seed, 'spawn_slot_fwd', idx) - 0.5) * 0.54;
        const jitterLat =
          (hashToUnitFloat(this.seed, 'spawn_slot_lat', idx) - 0.5) * 0.54;
        const stridePhase =
          hashToUnitFloat(this.seed, 'spawn_stride_slot', idx) * Math.PI * 2;

        const rawWorld = localFactionToWorld(
          faction,
          base.fwd + jitterFwd,
          base.lat + jitterLat,
        );
        const legal = closestPointInHexagon(
          rawWorld.x,
          rawWorld.z,
          HEX_CIRCUMRADIUS,
          HEX_BOUNDARY_MARGIN + 0.5,
        );

        spawnedById.set(profile.id, {
          id: profile.id,
          faction,
          number: profile.number,
          name: profile.name,
          x: legal.x,
          z: legal.z,
          vx: 0,
          vz: 0,
          facing,
          alive: true,
          eliminatedAt: null,
          eliminatedBy: null,
          stamina: 100,
          sprinting: false,
          aiState: 'HUNT',
          tacticalRole: 'hunter',
          strategicRestraint: 0,
          targetId: null,
          matchElims: 0,
          clutchElims: 0,
          attackAnim: 0,
          hitFlash: 0,
          stridePhase,
        });
      });
    }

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

  public getStrategicSnapshots(): Record<FactionId, FactionStrategicSnapshot> {
    return {
      rock: buildFactionStrategicSnapshot(this.coachRuntime.rock),
      paper: buildFactionStrategicSnapshot(this.coachRuntime.paper),
      scissors: buildFactionStrategicSnapshot(this.coachRuntime.scissors),
    };
  }

  private emitStrategicEvent(
    bucket: StrategicEvent[],
    event: Omit<StrategicEvent, 'id' | 'time'>,
  ): void {
    this.stratEventCounter += 1;
    const full: StrategicEvent = {
      id: `${this.matchId}_st${this.stratEventCounter}`,
      time: Number(this.clock.toFixed(2)),
      ...event,
    };
    this.strategicEventsLog.push(full);
    bucket.push(full);
  }

  /**
   * Evaluates all three AI coaches simultaneously from the immutable current tick state.
   * Passing the pre-update opposing doctrines keeps evaluation strictly order-independent
   * and preserves exact 120-degree rotational symmetry.
   */
  public evaluateAllCoaches(
    overtimeProgress: number,
    outEvents: StrategicEvent[],
  ): void {
    const maxMatchSeconds = MAX_SIM_TICKS * SIM_FIXED_DT;
    const timeSinceLastElim = Math.max(0, this.clock - this.lastElimTime);
    const prevDoctrines: Record<FactionId, StrategicDoctrineId> = {
      rock: this.coachRuntime.rock.doctrine,
      paper: this.coachRuntime.paper.doctrine,
      scissors: this.coachRuntime.scissors.doctrine,
    };

    for (const f of FACTION_LIST) {
      const runtime = this.coachRuntime[f];
      const predFaction = FACTIONS[f].predator;
      const evalRes = evaluateCoachStrategy(
        this.coaches[f],
        runtime,
        this.canonicalAthletes,
        this.profileMap,
        this.clock,
        maxMatchSeconds,
        this.overtimeActive,
        overtimeProgress,
        timeSinceLastElim,
        this.seed,
        this.tickCount,
        this.standings,
        prevDoctrines[predFaction],
      );
      this.latestWorldModels[f] = evalRes.model;
      this.tactics[f] = runtime.formation;

      // Sync assigned roles onto LiveAthleteState
      for (const ath of this.canonicalAthletes) {
        if (ath.alive && ath.faction === f) {
          ath.tacticalRole = runtime.rolesByAthleteId.get(ath.id) ?? 'hunter';
        }
      }

      if (evalRes.changedFormation && this.tickCount > 0) {
        this.recentFormationWatch[f] = {
          time: this.clock,
          losses: 0,
          counted: false,
        };
      }

      if (evalRes.changedDoctrine && this.tickCount > 0) {
        this.doctrineSwitches[f] += 1;
        if (runtime.doctrine === 'betrayal') {
          this.betrayalEnteredAt[f] = this.clock;
          this.betrayalLosses[f] = 0;
        }
        if (evalRes.executionTriggered) {
          this.emitStrategicEvent(outEvents, {
            faction: f,
            type: 'predator_eliminated',
            fromDoctrine: evalRes.previousDoctrine,
            toDoctrine: 'total_execution',
            phase: runtime.phase,
            detail: `${FACTIONS[FACTIONS[f].predator].name} eliminated; ${FACTIONS[f].name} shift from ${DOCTRINE_PROFILES[evalRes.previousDoctrine].label} to Total Execution.`,
          });
        } else if (evalRes.desperateTriggered) {
          this.emitStrategicEvent(outEvents, {
            faction: f,
            type: 'desperate_survival',
            fromDoctrine: evalRes.previousDoctrine,
            toDoctrine: 'scattered_survival',
            phase: runtime.phase,
            detail: `${FACTIONS[FACTIONS[f].prey].name} gone; ${FACTIONS[f].name} disperse into Scattered Survival.`,
          });
        } else if (evalRes.betrayalTriggered) {
          this.emitStrategicEvent(outEvents, {
            faction: f,
            type: 'betrayal_launch',
            fromDoctrine: evalRes.previousDoctrine,
            toDoctrine: 'betrayal',
            phase: runtime.phase,
            detail: `${FACTIONS[f].name} stage a Betrayal strike against ${FACTIONS[FACTIONS[f].prey].name} with ${evalRes.model.predCount} ${FACTIONS[predFaction].name} remaining.`,
          });
        } else {
          this.emitStrategicEvent(outEvents, {
            faction: f,
            type: 'doctrine_change',
            fromDoctrine: evalRes.previousDoctrine,
            toDoctrine: runtime.doctrine,
            phase: runtime.phase,
            detail: `${FACTIONS[f].name} adjust doctrine from ${DOCTRINE_PROFILES[evalRes.previousDoctrine].label} to ${DOCTRINE_PROFILES[runtime.doctrine].label}.`,
          });
        }
      } else if (evalRes.restraintTriggered && this.tickCount > 0) {
        this.emitStrategicEvent(outEvents, {
          faction: f,
          type: 'prey_restraint',
          toDoctrine: runtime.doctrine,
          phase: runtime.phase,
          detail: `${FACTIONS[f].name} hold fire on ${FACTIONS[FACTIONS[f].prey].name} (${evalRes.model.preyCount} left) to deal with ${evalRes.model.predCount} ${FACTIONS[predFaction].name}.`,
        });
      }
    }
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
        newStrategicEvents: [],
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

    // Contracting regular hexagonal overtime collapse
    const otState = getOvertimeHexState(this.clock, OVERTIME_START_SEC);
    this.overtimeActive = otState.active;
    this.overtimeRadius = otState.circumradius;
    const activeCircumradius = otState.active
      ? otState.circumradius
      : HEX_CIRCUMRADIUS;

    const preCounts = this.getAliveCounts();
    const aliveFactionsBefore = FACTION_LIST.filter((f) => preCounts[f] > 0);
    if (aliveFactionsBefore.length <= 1) {
      this.finalizeOutcome(aliveFactionsBefore, aliveFactionsBefore, false);
      return {
        newEliminations: [],
        newStrategicEvents: [],
        finished: true,
        isDraw: this.isDraw,
        drawReason: this.drawReason,
        winner: this.winner,
      };
    }

    const newStrategicEvents: StrategicEvent[] = [];

    // 0. Strategic Coach Evaluation (periodic 2Hz or immediate after eliminations/phase shifts)
    if (
      this.needsCoachEval ||
      this.tickCount === 1 ||
      this.tickCount % COACH_EVAL_INTERVAL_TICKS === 0
    ) {
      this.evaluateAllCoaches(otState.progress, newStrategicEvents);
      this.needsCoachEval = false;
    }

    // Track active doctrine duration ticks for telemetry
    for (const f of FACTION_LIST) {
      if (preCounts[f] > 0) {
        const d = this.coachRuntime[f].doctrine;
        this.doctrineTicks[f][d] += 1;
      }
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

    // 1. Utility-based AI steering + movement phase (Doctrine + Tactical Role + Autonomy)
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
      const runtime = this.coachRuntime[a.faction];
      const coach = this.coaches[a.faction];
      const doctrine = runtime.doctrine;
      const role: AthleteTacticalRole =
        runtime.rolesByAthleteId.get(a.id) ?? 'hunter';
      a.tacticalRole = role;

      const tactic = TACTIC_PROFILES[runtime.formation];
      const preyFaction = FACTIONS[a.faction].prey;
      const predFaction = FACTIONS[a.faction].predator;
      const selfSnap = posSnapshot.get(a.id)!;
      const predCount = preCounts[predFaction];
      const preyCount = preCounts[preyFaction];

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

      // Escape tracking for coach learning telemetry
      if (nearestPred !== null && nearestPredDist < 4.6) {
        this.athleteInDanger.add(a.id);
      } else if (
        this.athleteInDanger.has(a.id) &&
        (nearestPred === null || nearestPredDist > 9.5)
      ) {
        this.athleteInDanger.delete(a.id);
        this.successfulEscapes[a.faction] += 1;
      }

      // Bait engagement tracking: when a predator actively chases our bait runner
      if (
        role === 'bait_runner' &&
        nearestPred !== null &&
        nearestPredDist <= 11.5 &&
        preyCount > 0
      ) {
        const predSnap = posSnapshot.get(nearestPred.id)!;
        const pSpd = Math.hypot(predSnap.vx, predSnap.vz);
        if (pSpd > 0.6) {
          const toBaitX = selfSnap.x - predSnap.x;
          const toBaitZ = selfSnap.z - predSnap.z;
          const d = Math.hypot(toBaitX, toBaitZ) || 1;
          const align =
            (predSnap.vx * toBaitX + predSnap.vz * toBaitZ) / (pSpd * d);
          if (align > 0.25) {
            this.baitedPredators.set(nearestPred.id, {
              baitFaction: a.faction,
              baitRunnerName: a.name,
              time: this.clock,
            });
          }
        }
      }

      const attrAgg = profile.attributes.aggression / 100;
      const attrTac = profile.attributes.tactics / 100;
      const attrClutch = profile.attributes.clutch / 100;
      const outnumbered = preCounts[a.faction] <= 3;

      // Apply coach earlyAggression smoothly during the opening 12 seconds
      const earlyFactor =
        this.clock < 12
          ? 1 + (tactic.earlyAggression - 1) * (1 - this.clock / 12)
          : 1.0;

      // Dynamic Prey Preservation Restraint (smooth, non-binary; athletes retain autonomy)
      let doctrineRestraintScale = 0;
      if (predCount > 0 && preyCount > 0) {
        switch (doctrine) {
          case 'protected_prey':
            doctrineRestraintScale = 1.0;
            break;
          case 'living_shield':
            doctrineRestraintScale = 0.88;
            break;
          case 'let_them_fight':
            doctrineRestraintScale = 0.84;
            break;
          case 'bait':
            doctrineRestraintScale = 0.68;
            break;
          case 'sandwich':
            doctrineRestraintScale = 0.56;
            break;
          case 'betrayal':
            doctrineRestraintScale = 0.32;
            break;
          default:
            doctrineRestraintScale = 0;
        }
      }

      let restraint =
        predCount > 0 && preyCount > 0
          ? runtime.preyPreservation *
            doctrineRestraintScale *
            clamp(
              0.74 +
                attrTac * 0.24 +
                (coach.personality.discipline / 100) * 0.16 -
                attrAgg * 0.2,
              0.35,
              1.12,
            )
          : 0;

      // Individual autonomy overrides: escape danger or exploit high-value safe openings
      const escapingThroughPrey =
        nearestPredDist < 6.4 && nearestPreyDist < 3.4;
      const safeOpportunisticStrike =
        preyCount >= 3 &&
        nearestPreyDist < 2.8 &&
        nearestPredDist > 12.0 &&
        attrAgg > 0.78 &&
        doctrine !== 'protected_prey';

      if (escapingThroughPrey) {
        restraint *= 0.25;
      } else if (safeOpportunisticStrike) {
        restraint *= 0.35;
      } else if (runtime.urgency > 0.5 && !(preyCount === 1 && predCount >= 3)) {
        restraint *= clamp(1 - (runtime.urgency - 0.45) * 0.65, 0.28, 1);
      }
      restraint = clamp(restraint, 0, 1);
      a.strategicRestraint = Number(restraint.toFixed(2));

      // Role & doctrine modifiers on hunt / evade / flank utilities
      let roleHuntBoost = 1.0;
      let roleEvadeBoost = 1.0;
      let roleFlankBoost = 1.0;
      if (role === 'endgame_finisher') {
        roleHuntBoost = 1.38;
      } else if (role === 'escape_runner') {
        roleEvadeBoost = 1.32;
        roleHuntBoost = 0.65;
      } else if (role === 'bait_runner') {
        roleEvadeBoost = 1.15;
        roleHuntBoost = 0.55;
      } else if (role === 'flanker') {
        roleFlankBoost = 1.32;
      } else if (role === 'formation_anchor') {
        roleEvadeBoost = 1.12;
        roleHuntBoost = 0.8;
      } else if (role === 'pressure_runner') {
        roleFlankBoost = 1.2;
        roleHuntBoost = 0.92;
      } else if (role === 'interceptor') {
        roleHuntBoost = 1.15;
        roleFlankBoost = 1.15;
      }

      const huntScale =
        doctrine === 'total_execution'
          ? 1.45
          : Math.max(0.06, 1 - restraint * 0.92);

      const huntUtility =
        nearestPrey !== null
          ? (22 / (nearestPreyDist + 3.2)) *
              tactic.huntWeight *
              earlyFactor *
              (0.7 + attrAgg * 0.65) *
              roleHuntBoost *
              huntScale +
            (dominantDuelist === a.faction ? 3.8 : 0)
          : 0;

      // Self-preservation autonomy override when a predator is dangerously close
      const immediateDangerOverride = nearestPred !== null && nearestPredDist < 5.6;
      const evadeUtility =
        nearestPred !== null
          ? (18.5 / (nearestPredDist + 1.8)) *
            tactic.evadeWeight *
            roleEvadeBoost *
            (1.15 - attrAgg * 0.25) *
            (immediateDangerOverride ? 1.45 : 1.0)
          : 0;

      const flankUtility =
        nearestPrey !== null && nearestPreyDist > 5.2 && nearestPreyDist < 24
          ? 1.45 *
            tactic.flankWeight *
            roleFlankBoost *
            attrTac *
            Math.max(0.15, 1 - restraint * 0.72)
          : 0;

      const regroupUtility =
        nearbyAllies < 2 && preCounts[a.faction] >= 4 && nearestPredDist < 14
          ? 1.6 *
            tactic.cohesionWeight *
            (doctrine === 'scattered_survival' ? 0.1 : 1.0)
          : 0;

      let aiState: AthleteAIState = 'HUNT';
      if (immediateDangerOverride) {
        aiState = 'EVADE';
      } else if (doctrine === 'scattered_survival') {
        aiState = 'EVADE';
      } else if (
        doctrine === 'total_execution' &&
        nearestPrey !== null
      ) {
        aiState = role === 'flanker' && nearestPreyDist > 7 ? 'FLANK' : 'HUNT';
      } else if (outnumbered && (this.overtimeActive || nearestPreyDist < 7) && restraint < 0.5) {
        aiState = 'CLUTCH_DUEL';
      } else if (evadeUtility > huntUtility * 1.08 && nearestPredDist < 12.2) {
        aiState = 'EVADE';
      } else if (regroupUtility > huntUtility && regroupUtility > evadeUtility) {
        aiState = 'REGROUP';
      } else if (flankUtility > huntUtility * 0.88 && nearestPreyDist > 6.5) {
        aiState = 'FLANK';
      } else {
        aiState = 'HUNT';
      }
      a.aiState = aiState;
      a.targetId = nearestPrey ? nearestPrey.id : null;

      let steerX = 0;
      let steerZ = 0;

      // --- A. Direct Pursuit / Flanking (scaled by Strategic Restraint) ---
      if (nearestPrey) {
        const preySnap = posSnapshot.get(nearestPrey.id)!;
        const leadMult =
          role === 'interceptor' || doctrine === 'total_execution' ? 1.38 : 1.0;
        const leadTime =
          Math.min(0.85, nearestPreyDist * 0.048 * leadMult) * attrTac;
        const tx = preySnap.x + preySnap.vx * leadTime;
        const tz = preySnap.z + preySnap.vz * leadTime;
        const dx = tx - selfSnap.x;
        const dz = tz - selfSnap.z;
        const len = Math.hypot(dx, dz) || 1;
        const hx = dx / len;
        const hz = dz / len;

        const directEngageScale =
          doctrine === 'total_execution'
            ? 1.55
            : Math.max(0.05, 1 - restraint * 0.94);

        if (aiState === 'FLANK') {
          const side = (a.number % 2 === 0 ? 1 : -1) * 0.56;
          steerX += (hx - hz * side) * (1.2 + huntUtility * 0.24) * directEngageScale;
          steerZ += (hz + hx * side) * (1.2 + huntUtility * 0.24) * directEngageScale;
        } else {
          const huntMult =
            aiState === 'EVADE'
              ? 0.25 * directEngageScale
              : (1.32 + huntUtility * 0.28) * directEngageScale;
          steerX += hx * huntMult;
          steerZ += hz * huntMult;
        }

        // Active Prey Preservation Standoff: hold fire & avoid accidental kills on critical protected prey
        if (
          restraint >= 0.45 &&
          (preyCount <= 4 || doctrine === 'protected_prey') &&
          !escapingThroughPrey &&
          nearestPreyDist < 5.0
        ) {
          const push = ((5.0 - nearestPreyDist) / 5.0) * restraint * 2.15;
          steerX -= hx * push;
          steerZ -= hz * push;
        }
      }

      // --- B. Indirect Warfare & Role-Specific Tactical Vectors ---
      const predCentroid = centroids[predFaction];
      const preyCentroid = centroids[preyFaction];

      if (doctrine === 'sandwich' && preyCount > 0 && predCount > 0 && nearestPrey) {
        // Herd prey directly toward predator centroid by positioning behind prey relative to predators
        const preySnap = posSnapshot.get(nearestPrey.id)!;
        const ax = preySnap.x - predCentroid.x;
        const az = preySnap.z - predCentroid.z;
        const aLen = Math.hypot(ax, az) || 1;
        const herdStandOff = role === 'pressure_runner' ? 4.2 : 5.4;
        const target = closestPointInHexagon(
          preySnap.x + (ax / aLen) * herdStandOff,
          preySnap.z + (az / aLen) * herdStandOff,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.0,
        );
        const dx = target.x - selfSnap.x;
        const dz = target.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const w = role === 'pressure_runner' ? 1.55 : 1.05;
        steerX += (dx / d) * w;
        steerZ += (dz / d) * w;
      } else if (doctrine === 'living_shield' && preyCount > 0 && predCount > 0) {
        // Keep prey positioned cleanly between own squad and predators
        const ax = preyCentroid.x - predCentroid.x;
        const az = preyCentroid.z - predCentroid.z;
        const aLen = Math.hypot(ax, az) || 1;
        const shelterDist = role === 'formation_anchor' ? 7.6 : 9.0;
        const target = closestPointInHexagon(
          preyCentroid.x + (ax / aLen) * shelterDist,
          preyCentroid.z + (az / aLen) * shelterDist,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.2,
        );
        const dx = target.x - selfSnap.x;
        const dz = target.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const w = role === 'formation_anchor' ? 1.55 : 1.15;
        steerX += (dx / d) * w;
        steerZ += (dz / d) * w;
      } else if (doctrine === 'bait' && preyCount > 0 && predCount > 0) {
        if (role === 'bait_runner' && nearestPred) {
          const predSnap = posSnapshot.get(nearestPred.id)!;
          if (nearestPredDist > 10.5) {
            // Approach predator at slight lateral arc to provoke pursuit
            const dx = predSnap.x - selfSnap.x;
            const dz = predSnap.z - selfSnap.z;
            const d = Math.hypot(dx, dz) || 1;
            const side = a.number % 2 === 0 ? 0.35 : -0.35;
            steerX += ((dx / d) - (dz / d) * side) * 1.45;
            steerZ += ((dz / d) + (dx / d) * side) * 1.45;
          } else {
            // Lure chasing predator right across the prey faction's intercept zone
            const dx = preyCentroid.x - selfSnap.x;
            const dz = preyCentroid.z - selfSnap.z;
            const d = Math.hypot(dx, dz) || 1;
            const arc = a.number % 2 === 0 ? 0.28 : -0.28;
            steerX += ((dx / d) - (dz / d) * arc) * 1.85;
            steerZ += ((dz / d) + (dx / d) * arc) * 1.85;
          }
        } else {
          // Non-bait allies hold defensive posture behind prey
          const ax = preyCentroid.x - predCentroid.x;
          const az = preyCentroid.z - predCentroid.z;
          const aLen = Math.hypot(ax, az) || 1;
          const target = closestPointInHexagon(
            preyCentroid.x + (ax / aLen) * 8.4,
            preyCentroid.z + (az / aLen) * 8.4,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.2,
          );
          const dx = target.x - selfSnap.x;
          const dz = target.z - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          steerX += (dx / d) * 1.15;
          steerZ += (dz / d) * 1.15;
        }
      } else if (doctrine === 'protected_prey' && preyCount > 0 && predCount > 0) {
        // Maintain safe tactical standoff from prey while monitoring predators
        const ax = preyCentroid.x - predCentroid.x;
        const az = preyCentroid.z - predCentroid.z;
        const aLen = Math.hypot(ax, az) || 1;
        const target = closestPointInHexagon(
          preyCentroid.x + (ax / aLen) * 9.2,
          preyCentroid.z + (az / aLen) * 9.2,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.4,
        );
        const dx = target.x - selfSnap.x;
        const dz = target.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        steerX += (dx / d) * 1.35;
        steerZ += (dz / d) * 1.35;
      } else if (doctrine === 'let_them_fight' && predCount > 0) {
        // Withdraw from opponent clash zone and conserve stamina
        const midX =
          preyCount > 0
            ? (predCentroid.x + preyCentroid.x) * 0.5
            : predCentroid.x;
        const midZ =
          preyCount > 0
            ? (predCentroid.z + preyCentroid.z) * 0.5
            : predCentroid.z;
        const dx = selfSnap.x - midX;
        const dz = selfSnap.z - midZ;
        const d = Math.hypot(dx, dz) || 1;
        steerX += (dx / d) * 1.35;
        steerZ += (dz / d) * 1.35;
      } else if (doctrine === 'betrayal' && preyCount > 0 && nearestPrey) {
        // Stage enveloping ambush around prey just before final predator falls
        const preySnap = posSnapshot.get(nearestPrey.id)!;
        const dx = preySnap.x - selfSnap.x;
        const dz = preySnap.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const stageRadius = predCount <= 1 ? 2.6 : 4.8;
        const side = (a.number % 2 === 0 ? 1 : -1) * 0.58;
        if (d > stageRadius) {
          steerX += ((dx / d) - (dz / d) * side * 0.5) * 1.35;
          steerZ += ((dz / d) + (dx / d) * side * 0.5) * 1.35;
        } else {
          // Orbit/pinch prey escape lane ready for instant execution
          steerX += (-(dz / d) * side) * 1.2;
          steerZ += ((dx / d) * side) * 1.2;
        }
      }

      // --- C. Predator Evasion (always respected; amplified under immediate threat & scattered_survival) ---
      const evadeLen = Math.hypot(evadeX, evadeZ);
      if (evadeLen > 0.001) {
        const evadeMult = immediateDangerOverride
          ? 2.75
          : doctrine === 'scattered_survival'
            ? 2.6
            : aiState === 'EVADE'
              ? 2.25
              : aiState === 'CLUTCH_DUEL'
                ? 1.15
                : 1.25 * tactic.evadeWeight;
        steerX += (evadeX / evadeLen) * evadeMult;
        steerZ += (evadeZ / evadeLen) * evadeMult;
      }

      // --- D. Cohesion vs Dispersion ---
      if (doctrine !== 'scattered_survival') {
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
      }

      const sepWeight = doctrine === 'scattered_survival' ? 2.65 : 1.45;
      steerX += sepX * sepWeight;
      steerZ += sepZ * sepWeight;

      // Smooth hexagonal boundary & contracting overtime avoidance (corner-safe across all 6 edges)
      const wallAvoid = computeHexBoundaryAvoidance(
        selfSnap.x,
        selfSnap.z,
        activeCircumradius,
        HEX_AVOIDANCE_MARGIN,
        this.overtimeActive ? 3.2 : 2.6,
      );
      steerX += wallAvoid.x;
      steerZ += wallAvoid.z;

      // Rotation-invariant organic juke applied in the athlete's own facing frame
      const slotIdx = this.athleteSlotIndex.get(a.id) ?? 0;
      const jukePhase =
        hashToUnitFloat(this.seed, 'juke_slot_phase', slotIdx) * Math.PI * 2;
      const fwdJuke = Math.sin(this.clock * 2.3 + jukePhase) * 0.14;
      const latJuke = Math.cos(this.clock * 1.9 + jukePhase * 1.3) * 0.14;
      const sinF = Math.sin(a.facing);
      const cosF = Math.cos(a.facing);
      steerX += sinF * fwdJuke + cosF * latJuke;
      steerZ += cosF * fwdJuke - sinF * latJuke;

      // Normalize desired velocity (consistent +Z-forward convention: sin(facing)=X, cos(facing)=Z)
      const steerMag = Math.hypot(steerX, steerZ);
      const dirX = steerMag > 0.001 ? steerX / steerMag : sinF;
      const dirZ = steerMag > 0.001 ? steerZ / steerMag : cosF;

      const sprintThreshold =
        doctrine === 'let_them_fight' && !immediateDangerOverride
          ? 68
          : tactic.sprintThreshold * 0.5;

      const wantsSprint =
        immediateDangerOverride ||
        (aiState === 'EVADE' && nearestPredDist < 8.8) ||
        (role === 'bait_runner' && nearestPredDist < 10.5) ||
        (aiState === 'HUNT' && nearestPreyDist < 9.5 && restraint < 0.45) ||
        aiState === 'CLUTCH_DUEL' ||
        doctrine === 'total_execution' ||
        dominantDuelist === a.faction;

      if (wantsSprint && a.stamina > sprintThreshold) {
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
      const pursuitLockBonus =
        dominantDuelist === a.faction
          ? 1.28
          : doctrine === 'total_execution'
            ? 1.1
            : 1.0;
      const targetSpeed = baseSpeed * sprintBonus * clutchBonus * pursuitLockBonus;

      const accel = 5.5 + (profile.attributes.agility / 100) * 7.5;
      const blend = 1 - Math.exp(-accel * dt);
      a.vx += (dirX * targetSpeed - a.vx) * blend;
      a.vz += (dirZ * targetSpeed - a.vz) * blend;

      a.x += a.vx * dt;
      a.z += a.vz * dt;

      // Exact hexagonal pitch & overtime boundary clamping with normal reflection
      const clampMargin = this.overtimeActive
        ? Math.min(HEX_BOUNDARY_MARGIN, activeCircumradius * 0.2)
        : HEX_BOUNDARY_MARGIN;
      const clamped = closestPointInHexagon(
        a.x,
        a.z,
        activeCircumradius,
        clampMargin,
      );
      if (clamped.clamped) {
        a.x = clamped.x;
        a.z = clamped.z;
        const vn =
          a.vx * clamped.outwardNormalX + a.vz * clamped.outwardNormalZ;
        if (vn > 0) {
          a.vx -= 1.4 * vn * clamped.outwardNormalX;
          a.vz -= 1.4 * vn * clamped.outwardNormalZ;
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

    // 2. TWO-STAGE SIMULTANEOUS COLLISION RESOLUTION (cyclic RPS unchanged)
    const newEliminations = this.resolveCollisionsTwoStage(
      preCounts,
      newStrategicEvents,
    );

    if (newEliminations.length > 0) {
      this.lastElimTime = this.clock;
      this.needsCoachEval = true;
    }

    // 3. Evaluate Victory, Simultaneous Wipeout, Complete Arena Wipeout, or Stalemate Cap
    const postCounts = this.getAliveCounts();
    const survivingFactions = FACTION_LIST.filter((f) => postCounts[f] > 0);
    const hitTimeLimit =
      survivingFactions.length > 1 && this.tickCount >= MAX_SIM_TICKS;

    if (survivingFactions.length <= 1 || hitTimeLimit) {
      this.finalizeOutcome(survivingFactions, aliveFactionsBefore, hitTimeLimit);
    } else if (
      this.factionEliminationBatches.length > 0 &&
      this.factionEliminationBatches[this.factionEliminationBatches.length - 1].tick ===
        this.tickCount
    ) {
      // Immediate coach re-evaluation on the exact tick a faction is wiped out
      // so Total Execution / Scattered Survival activate immediately!
      this.evaluateAllCoaches(otState.progress, newStrategicEvents);
      this.needsCoachEval = false;
    }

    return {
      newEliminations,
      newStrategicEvents,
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
    strategicEventBucket: StrategicEvent[] = [],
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

    // Apply all eliminations together + update strategic loss/bait telemetry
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

      // Track losses suffered under victim's active doctrine
      const victimDoctrine = this.coachRuntime[victim.faction].doctrine;
      this.doctrineLosses[victim.faction][victimDoctrine] += 1;
      this.athleteInDanger.delete(victim.id);

      // Failed formation change watch
      const watch = this.recentFormationWatch[victim.faction];
      if (watch && !watch.counted && this.clock - watch.time <= 5.0) {
        watch.losses += 1;
        if (watch.losses >= 2) {
          watch.counted = true;
          this.failedFormationChanges[victim.faction] += 1;
        }
      }

      // Betrayal losses tracking
      if (victimDoctrine === 'betrayal') {
        this.betrayalLosses[victim.faction] += 1;
        if (this.betrayalLosses[victim.faction] === 3) {
          this.betrayalTimingScore[victim.faction] = clamp(
            this.betrayalTimingScore[victim.faction] - 0.65,
            -1,
            1,
          );
        }
      }

      // Check if this eliminated athlete was a baited predator lured into its natural predator
      const baitMark = this.baitedPredators.get(victim.id);
      if (
        baitMark &&
        this.clock - baitMark.time <= 4.5 &&
        FACTIONS[baitMark.baitFaction].prey === attacker.faction
      ) {
        this.baitedPredators.delete(victim.id);
        this.successfulBaits[baitMark.baitFaction] += 1;
        this.emitStrategicEvent(strategicEventBucket, {
          faction: baitMark.baitFaction,
          type: 'bait_success',
          athleteName: baitMark.baitRunnerName,
          toDoctrine: this.coachRuntime[baitMark.baitFaction].doctrine,
          detail: `${baitMark.baitRunnerName} lured ${victim.name} (${FACTIONS[victim.faction].name}) directly into ${attacker.name} (${FACTIONS[attacker.faction].name})!`,
        });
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

      for (const wipedFaction of wipedThisTick) {
        // Who had wipedFaction as their PREY? -> orphan = FACTIONS[wipedFaction].predator
        // Who had wipedFaction as their PREDATOR? -> beneficiary = FACTIONS[wipedFaction].prey
        const orphan = FACTIONS[wipedFaction].predator;
        const beneficiary = FACTIONS[wipedFaction].prey;

        // Check Premature Prey Wipeout: orphan eliminated its own prey while >= 2 predators still survive
        if (postCounts[orphan] > 0 && postCounts[beneficiary] >= 2) {
          this.prematurePreyWipeouts.add(orphan);
          if (this.betrayalEnteredAt[orphan] !== undefined) {
            this.betrayalTimingScore[orphan] = clamp(
              this.betrayalTimingScore[orphan] - 0.8,
              -1,
              1,
            );
          }
          this.emitStrategicEvent(strategicEventBucket, {
            faction: orphan,
            type: 'premature_prey_wipe',
            toDoctrine: this.coachRuntime[orphan].doctrine,
            detail: `${FACTIONS[orphan].name} eliminated the last ${FACTIONS[wipedFaction].name} while ${postCounts[beneficiary]} ${FACTIONS[beneficiary].name} still remain!`,
          });
        }

        // Check Facilitated Predator Wipeout & well-timed Betrayal
        if (postCounts[beneficiary] > 0) {
          const indirectTicks =
            this.doctrineTicks[beneficiary].sandwich +
            this.doctrineTicks[beneficiary].living_shield +
            this.doctrineTicks[beneficiary].bait +
            this.doctrineTicks[beneficiary].protected_prey +
            this.doctrineTicks[beneficiary].let_them_fight +
            this.doctrineTicks[beneficiary].betrayal;
          if (indirectTicks >= 20) {
            this.predatorWipeFacilitated.add(beneficiary);
          }
          const bTime = this.betrayalEnteredAt[beneficiary];
          if (bTime !== undefined && this.clock - bTime <= 9.0) {
            this.betrayalTimingScore[beneficiary] = clamp(
              this.betrayalTimingScore[beneficiary] + 0.8,
              -1,
              1,
            );
          }
        }
      }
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
      this.isDraw = true;
      this.drawReason = 'arena_wipeout';
      this.winner = null;
      this.tiedFactions = [...aliveBeforeTick];
    } else if (hitTimeLimit) {
      this.isDraw = true;
      this.drawReason = 'time_limit';
      this.winner = null;
      this.tiedFactions = [...survivingFactions];
    } else {
      this.isDraw = true;
      this.drawReason = 'arena_wipeout';
      this.winner = null;
      this.tiedFactions = [...aliveBeforeTick];
    }
  }

  public buildStrategicTelemetry(): MatchStrategicTelemetry {
    const primaryDoctrine: Record<FactionId, StrategicDoctrineId> = {
      rock: this.openingDoctrines.rock,
      paper: this.openingDoctrines.paper,
      scissors: this.openingDoctrines.scissors,
    };

    for (const f of FACTION_LIST) {
      let bestDoc = this.openingDoctrines[f];
      let bestTicks = -1;
      for (const d of DOCTRINE_LIST) {
        const ticks = this.doctrineTicks[f][d];
        if (ticks > bestTicks) {
          bestTicks = ticks;
          bestDoc = d;
        }
      }
      primaryDoctrine[f] = bestDoc;
    }

    return {
      primaryDoctrine,
      finalDoctrine: {
        rock: this.coachRuntime.rock.doctrine,
        paper: this.coachRuntime.paper.doctrine,
        scissors: this.coachRuntime.scissors.doctrine,
      },
      doctrineTicks: {
        rock: { ...this.doctrineTicks.rock },
        paper: { ...this.doctrineTicks.paper },
        scissors: { ...this.doctrineTicks.scissors },
      },
      doctrineLosses: {
        rock: { ...this.doctrineLosses.rock },
        paper: { ...this.doctrineLosses.paper },
        scissors: { ...this.doctrineLosses.scissors },
      },
      firstEliminatedFaction: this.factionEliminationOrder[0] ?? null,
      prematurePreyWipeouts: [...this.prematurePreyWipeouts],
      predatorWipeFacilitated: [...this.predatorWipeFacilitated],
      successfulBaits: { ...this.successfulBaits },
      successfulEscapes: { ...this.successfulEscapes },
      failedFormationChanges: { ...this.failedFormationChanges },
      betrayalTimingScore: { ...this.betrayalTimingScore },
      doctrineSwitches: { ...this.doctrineSwitches },
    };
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
    const strategicTelemetry = this.buildStrategicTelemetry();

    let runnerUp: FactionId | null = null;
    let thirdPlace: FactionId | null = null;

    if (!isDraw && winner !== null) {
      const losers = FACTION_LIST.filter((f) => f !== winner);

      const firstBatch = this.factionEliminationBatches[0];
      const bothWipedTogether =
        firstBatch !== undefined &&
        losers.every((f) => firstBatch.factions.includes(f));

      if (bothWipedTogether) {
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
      const priorEliminated = FACTION_LIST.filter(
        (f) => !this.tiedFactions.includes(f),
      );
      thirdPlace = priorEliminated[0] ?? null;
      runnerUp = null;
    }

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
      const winDocLabel =
        DOCTRINE_PROFILES[strategicTelemetry.primaryDoctrine[winner]].label;
      const prematureCulprit = strategicTelemetry.prematurePreyWipeouts[0];
      const firstWipe = this.factionEliminationOrder[0];
      turningPoint = prematureCulprit
        ? `At ${wipeEvent ? wipeEvent.time.toFixed(1) : this.clock.toFixed(1)}s, ${FACTIONS[prematureCulprit].teamName} prematurely eliminated their own prey (${FACTIONS[FACTIONS[prematureCulprit].prey].name}), opening the path for ${winMeta.teamName} (${winDocLabel}) to sweep.`
        : wipeEvent
          ? `At ${wipeEvent.time.toFixed(1)}s, ${wipeEvent.killerName} (${FACTIONS[wipeEvent.killerFaction].name}) eliminated the final ${FACTIONS[wipeEvent.victimFaction].name} athlete, allowing ${winMeta.teamName} (${winDocLabel}) to close out the endgame.`
          : firstWipe
            ? `${FACTIONS[firstWipe].teamName} fell first, allowing ${winMeta.teamName} to control the closing phase.`
            : `${winMeta.teamName} executed ${TACTIC_PROFILES[this.tactics[winner]].label} + ${winDocLabel} cleanly through the final whistle.`;
      headline = `${winMeta.teamName} Claim S${this.season} W${this.week} Victory Behind ${mvp.name}'s ${mvp.eliminations}-Elimination Showcase`;
    }

    return {
      id: this.matchId,
      seed: this.seed,
      arenaVersion: this.arenaVersion,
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
      doctrinesUsed: { ...strategicTelemetry.primaryDoctrine },
      strategicTelemetry,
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
  standings?: Record<FactionId, FactionStanding>,
): { sim: BattleSimulation; archive: MatchArchiveRecord } {
  const sim = new BattleSimulation(
    matchId,
    season,
    week,
    matchInWeek,
    profiles,
    coaches,
    seed,
    standings,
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
