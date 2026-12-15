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
  RefereeEvent,
  RulesetVersion,
  StrategicDoctrineId,
  StrategicEvent,
} from '../../types/league';
import {
  ActivePlayAndAssistTracker,
  AthletePosSnap,
  MonitorFactionContext,
} from './activePlayMonitor';
import {
  closestPointInHexagon,
  computeHexBoundaryAvoidance,
  CURRENT_ARENA_VERSION,
  CURRENT_VENUE_NAME,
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
export const CURRENT_RULESET_VERSION: RulesetVersion = 'v1.1_42s_ot';
export const OVERTIME_START_SEC = 42; // Official Competition Rules v1.1 (42s regulation, 120s hard cap)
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
  newRefereeEvents: RefereeEvent[];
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
  public readonly overtimeStartSec: number;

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
  private prematureWipeoutDoctrine: Partial<Record<FactionId, StrategicDoctrineId>> = {};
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
  private timeToFirstElimination: number | null = null;

  // Physical effectiveness telemetry (actual herding & actual shielding alignment)
  private herdingPressuredTicks: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private herdingEffectiveTicks: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private herdingClosureMeters: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private shieldAlignSum: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private shieldAlignSamples: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  private shieldAlignByDocSum: Record<FactionId, Record<StrategicDoctrineId, number>> = {
    rock: createZeroDoctrineRecord(),
    paper: createZeroDoctrineRecord(),
    scissors: createZeroDoctrineRecord(),
  };
  private shieldAlignByDocSamples: Record<FactionId, Record<StrategicDoctrineId, number>> = {
    rock: createZeroDoctrineRecord(),
    paper: createZeroDoctrineRecord(),
    scissors: createZeroDoctrineRecord(),
  };

  // Observation-only Active Play Engagement Monitor + Interaction-Chain Indirect Assist Tracker
  public readonly activePlayTracker: ActivePlayAndAssistTracker;

  constructor(
    matchId: string,
    season: number,
    week: number,
    matchInWeek: number,
    profiles: AthleteProfile[],
    coaches: Record<FactionId, CoachState>,
    seed?: number,
    standings?: Record<FactionId, FactionStanding>,
    overtimeStartSec: number = OVERTIME_START_SEC,
  ) {
    this.matchId = matchId;
    this.overtimeStartSec = overtimeStartSec;
    this.activePlayTracker = new ActivePlayAndAssistTracker(matchId);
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
      letThemFightEnteredAt: coach.currentDoctrine === 'let_them_fight' ? 0 : null,
      letThemFightDuration: 0,
      objective: `${DOCTRINE_PROFILES[coach.currentDoctrine].description}`,
      lastInstruction: `Opening: ${TACTIC_PROFILES[coach.currentTactic].label} + ${DOCTRINE_PROFILES[coach.currentDoctrine].label}`,
      predatorThreat: 0.35,
      preyPreservation: 0.35,
      urgency: 0,
      rolesByAthleteId: new Map(),
      baitRunnerIds: [],
      arrows: [],
      counterTargetFaction: null,
      counterTargetDoctrine: null,
      counterReason: null,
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

  public getLiveIndirectAssists(): Record<FactionId, number> {
    return { ...this.activePlayTracker.indirectAssists };
  }

  public getRecentRefereeEvents(limit = 8): RefereeEvent[] {
    return this.activePlayTracker.refereeEvents.slice(-limit).map((e) => ({ ...e }));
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
      const preyFaction = FACTIONS[f].prey;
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
        prevDoctrines[preyFaction],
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
        newRefereeEvents: [],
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
    const otState = getOvertimeHexState(this.clock, this.overtimeStartSec);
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
        newRefereeEvents: [],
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
    const posSnapshot = new Map<string, AthletePosSnap>();
    const aliveByFaction: Record<FactionId, LiveAthleteState[]> = {
      rock: [],
      paper: [],
      scissors: [],
    };
    for (const a of this.canonicalAthletes) {
      posSnapshot.set(a.id, { x: a.x, z: a.z, vx: a.vx, vz: a.vz });
      if (a.alive) {
        aliveByFaction[a.faction].push(a);
      }
    }

    // Helper: compute local cluster position of a faction near an anchor point (rotation-invariant)
    const getLocalCluster = (
      members: readonly LiveAthleteState[],
      refX: number,
      refZ: number,
      radius: number,
    ): { x: number; z: number; vx: number; vz: number; found: boolean } => {
      let wx = 0;
      let wz = 0;
      let wvx = 0;
      let wvz = 0;
      let wSum = 0;
      const rSq = radius * radius;
      for (const m of members) {
        const ms = posSnapshot.get(m.id)!;
        const dx = ms.x - refX;
        const dz = ms.z - refZ;
        const dSq = dx * dx + dz * dz;
        if (dSq <= rSq) {
          const w = 1 / (Math.sqrt(dSq) + 2.0);
          wx += ms.x * w;
          wz += ms.z * w;
          wvx += ms.vx * w;
          wvz += ms.vz * w;
          wSum += w;
        }
      }
      if (wSum > 0) {
        return {
          x: wx / wSum,
          z: wz / wSum,
          vx: wvx / wSum,
          vz: wvz / wSum,
          found: true,
        };
      }
      return { x: refX, z: refZ, vx: 0, vz: 0, found: false };
    };

    // Shared role-based bait-runner steering (used by BOTH Bait & Sandwich + Let Them Fight scouts)
    const computeBaitRunnerSteering = (
      selfSnap: AthletePosSnap,
      slotIdx: number,
      nearestPred: LiveAthleteState | null,
      nearestPredDist: number,
      nearestPrey: LiveAthleteState | null,
      preys: readonly LiveAthleteState[],
      preyCentroid: { x: number; z: number },
      restraint: number,
      isScoutMode: boolean,
    ): { x: number; z: number } => {
      if (!nearestPred || preys.length === 0) return { x: 0, z: 0 };
      const predSnap = posSnapshot.get(nearestPred.id)!;
      const side = slotIdx % 2 === 0 ? 1 : -1;

      // Pick local prey cluster closest to the predator/bait corridor (not just global centroid)
      let lureTargetX = preyCentroid.x;
      let lureTargetZ = preyCentroid.z;
      let bestPreyForLure: LiveAthleteState | null = nearestPrey;
      let bestLureScore = Infinity;
      for (const y of preys) {
        const ySnap = posSnapshot.get(y.id)!;
        const dSelf = Math.hypot(ySnap.x - selfSnap.x, ySnap.z - selfSnap.z);
        const dPred = Math.hypot(ySnap.x - predSnap.x, ySnap.z - predSnap.z);
        const score = dSelf * 0.55 + dPred * 0.45;
        if (score < bestLureScore) {
          bestLureScore = score;
          bestPreyForLure = y;
        }
      }
      if (bestPreyForLure) {
        const bpSnap = posSnapshot.get(bestPreyForLure.id)!;
        const cluster = getLocalCluster(preys, bpSnap.x, bpSnap.z, 8.5);
        lureTargetX = cluster.found ? cluster.x : bpSnap.x;
        lureTargetZ = cluster.found ? cluster.z : bpSnap.z;
      }

      // Scout mode (under Let Them Fight): periodic 4.0s probe / 3.0s reset cycle
      if (isScoutMode) {
        const cycle = (this.clock + (slotIdx % 3) * 1.1) % 7.0;
        if (nearestPredDist <= 10.2) {
          // Predator took the bait -> immediately lure it across the prey cluster!
          const dx = lureTargetX - selfSnap.x;
          const dz = lureTargetZ - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          const arc = side * 0.28;
          return {
            x: (dx / d - (dz / d) * arc) * 1.85,
            z: (dz / d + (dx / d) * arc) * 1.85,
          };
        }
        if (cycle < 4.0) {
          // Active scouting probe toward predator flank at safe 11-13m range
          const dx = predSnap.x - selfSnap.x;
          const dz = predSnap.z - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          const arc = side * 0.45;
          return {
            x: (dx / d - (dz / d) * arc) * 1.35,
            z: (dz / d + (dx / d) * arc) * 1.35,
          };
        }
        return { x: 0, z: 0 };
      }

      // Full Bait / Sandwich bait_runner lure steering
      let sx = 0;
      let sz = 0;
      if (nearestPredDist > 11.2) {
        // Approach predator on a fast lateral provocation arc to trigger pursuit safely
        const dx = predSnap.x - selfSnap.x;
        const dz = predSnap.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const arc = side * 0.42;
        sx += (dx / d - (dz / d) * arc) * 1.38;
        sz += (dz / d + (dx / d) * arc) * 1.38;
      } else {
        // Actively draw chasing predator squarely across the local prey intercept cluster
        const pToPreyX = lureTargetX - predSnap.x;
        const pToPreyZ = lureTargetZ - predSnap.z;
        const pToPreyLen = Math.hypot(pToPreyX, pToPreyZ) || 1;
        // Aim just past the prey cluster so the pursuing predator collides directly into prey
        const aimX = lureTargetX + (pToPreyX / pToPreyLen) * 2.8;
        const aimZ = lureTargetZ + (pToPreyZ / pToPreyLen) * 2.8;
        const dx = aimX - selfSnap.x;
        const dz = aimZ - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const arc = side * 0.24;
        sx += (dx / d - (dz / d) * arc) * 2.15;
        sz += (dz / d + (dx / d) * arc) * 2.15;

        // Lateral escape juke if predator closes inside 7.2m so bait runner survives to complete the lure
        if (nearestPredDist < 7.2) {
          const awayX = selfSnap.x - predSnap.x;
          const awayZ = selfSnap.z - predSnap.z;
          const awayLen = Math.hypot(awayX, awayZ) || 1;
          const urgent = ((7.2 - nearestPredDist) / 7.2) * 1.35;
          sx += (awayX / awayLen - (awayZ / awayLen) * side * 0.4) * urgent;
          sz += (awayZ / awayLen + (awayX / awayLen) * side * 0.4) * urgent;
        }

        // Pass cleanly beside prey rather than colliding prematurely when restraint is active
        const dPrey = Math.hypot(lureTargetX - selfSnap.x, lureTargetZ - selfSnap.z) || 1;
        if (restraint >= 0.25 && dPrey < 3.8) {
          const sidePush = ((3.8 - dPrey) / 3.8) * 1.7;
          const pdx = (lureTargetX - selfSnap.x) / dPrey;
          const pdz = (lureTargetZ - selfSnap.z) / dPrey;
          sx += -pdz * side * sidePush;
          sz += pdx * side * sidePush;
        }
      }
      return { x: sx, z: sz };
    };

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
      const slotIdx = this.athleteSlotIndex.get(a.id) ?? 0;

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
          // Focused repulsion field from predators within 7.7m (keeps immediate danger sharp without regulation stalling)
          if (dSq < 59.29 && dSq > 0.001) {
            const dist = Math.sqrt(dSq);
            const strength = Math.pow((7.7 - dist) / 7.7, 1.75);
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

      // Measure actual local shielding alignment when both prey and predators are alive:
      // evaluate the best local shielding prey within 12.5m (or nearest prey if none within 12.5m)
      if (nearestPrey && nearestPred && preyCount > 0 && predCount > 0) {
        const pSnap = posSnapshot.get(nearestPred.id)!;
        let bestAlign = -2;
        const preysList = aliveByFaction[preyFaction];
        for (const y of preysList) {
          const ySnap = posSnapshot.get(y.id)!;
          if (Math.hypot(ySnap.x - selfSnap.x, ySnap.z - selfSnap.z) > 12.5) continue;
          const syX = selfSnap.x - ySnap.x;
          const syZ = selfSnap.z - ySnap.z;
          const ypX = ySnap.x - pSnap.x;
          const ypZ = ySnap.z - pSnap.z;
          const syL = Math.hypot(syX, syZ);
          const ypL = Math.hypot(ypX, ypZ);
          if (syL > 0.1 && ypL > 0.1) {
            const al = (syX * ypX + syZ * ypZ) / (syL * ypL);
            if (al > bestAlign) bestAlign = al;
          }
        }
        if (bestAlign < -1.5) {
          const ySnap = posSnapshot.get(nearestPrey.id)!;
          const syX = selfSnap.x - ySnap.x;
          const syZ = selfSnap.z - ySnap.z;
          const ypX = ySnap.x - pSnap.x;
          const ypZ = ySnap.z - pSnap.z;
          const syL = Math.hypot(syX, syZ);
          const ypL = Math.hypot(ypX, ypZ);
          if (syL > 0.1 && ypL > 0.1) {
            bestAlign = (syX * ypX + syZ * ypZ) / (syL * ypL);
          }
        }
        if (bestAlign >= -1.01) {
          this.shieldAlignSum[a.faction] += bestAlign;
          this.shieldAlignSamples[a.faction] += 1;
          this.shieldAlignByDocSum[a.faction][doctrine] += bestAlign;
          this.shieldAlignByDocSamples[a.faction][doctrine] += 1;
        }
      }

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

      // Bait engagement tracking: when a predator actively chases our bait runner (works under Bait, Sandwich, & LTF scouts)
      if (
        role === 'bait_runner' &&
        nearestPred !== null &&
        nearestPredDist <= 11.8 &&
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

      // Apply coach bounded aggression & patience learning smoothly (zero modification to athlete attributes)
      const coachAggMod = clamp(1 + (coach.learning.aggressionBias ?? 0) * 0.75, 0.82, 1.18);
      const coachPatienceMod = clamp(1 + (coach.learning.patienceBias ?? 0) * 0.8, 0.82, 1.2);

      // Apply coach earlyAggression smoothly during the opening 11 seconds
      const earlyFactor =
        this.clock < 11
          ? 1 + (tactic.earlyAggression * coachAggMod - 1) * (1 - this.clock / 11)
          : 1.0;

      // Dynamic Prey Preservation Restraint (smooth, non-binary; athletes retain autonomy)
      const isCrisisPrey = preyCount <= 2 && predCount >= 2;
      let doctrineRestraintScale = 0;
      if (predCount > 0 && preyCount > 0) {
        switch (doctrine) {
          case 'protected_prey':
            doctrineRestraintScale = 0.94;
            break;
          case 'living_shield':
            doctrineRestraintScale = 0.9;
            break;
          case 'let_them_fight':
            doctrineRestraintScale = 0.74;
            break;
          case 'bait':
            doctrineRestraintScale = isCrisisPrey ? 0.85 : preyCount <= 3 ? 0.7 : 0.5;
            break;
          case 'sandwich':
            doctrineRestraintScale = isCrisisPrey ? 0.84 : preyCount <= 3 ? 0.68 : 0.46;
            break;
          case 'betrayal':
            doctrineRestraintScale = predCount >= 2 ? 0.44 : 0.22;
            break;
          default:
            doctrineRestraintScale = 0;
        }
      }

      let restraint =
        predCount > 0 && preyCount > 0
          ? runtime.preyPreservation *
            doctrineRestraintScale *
            coachPatienceMod *
            clamp(
              0.74 +
                attrTac * 0.24 +
                (coach.personality.discipline / 100) * 0.16 -
                attrAgg * 0.2 * coachAggMod,
              0.35,
              1.15,
            )
          : 0;

      // Individual autonomy overrides: escape danger or exploit safe openings when prey are abundant
      const escapingThroughPrey =
        nearestPredDist < 5.8 && nearestPreyDist < 3.1 && preyCount >= 2;
      const safeOpportunisticStrike =
        preyCount >= 4 &&
        nearestPreyDist < 3.4 &&
        nearestPredDist > 11.0 &&
        attrAgg > 0.72 &&
        doctrine !== 'protected_prey' &&
        doctrine !== 'living_shield';

      if (escapingThroughPrey) {
        restraint *= 0.25;
      } else if (safeOpportunisticStrike) {
        restraint *= 0.32;
      } else if (runtime.urgency > 0.55 && !(preyCount <= 2 && predCount >= 2)) {
        restraint *= clamp(1 - (runtime.urgency - 0.5) * 0.55, 0.32, 1);
      }
      restraint = clamp(restraint, 0, 1);
      a.strategicRestraint = Number(restraint.toFixed(2));

      // Role & doctrine modifiers on hunt / evade / flank utilities
      let roleHuntBoost = 1.0;
      let roleEvadeBoost = 1.0;
      let roleFlankBoost = 1.0;
      if (role === 'endgame_finisher') {
        roleHuntBoost = 1.4;
      } else if (role === 'escape_runner') {
        roleEvadeBoost = 1.3;
        roleHuntBoost = 0.68;
      } else if (role === 'bait_runner') {
        roleEvadeBoost = 1.12;
        roleHuntBoost = 0.52;
      } else if (role === 'flanker') {
        roleFlankBoost = 1.32;
      } else if (role === 'formation_anchor') {
        roleEvadeBoost = 1.12;
        roleHuntBoost = 0.82;
      } else if (role === 'pressure_runner') {
        roleFlankBoost = 1.24;
        roleHuntBoost = 0.96;
      } else if (role === 'interceptor') {
        roleHuntBoost = 1.18;
        roleFlankBoost = 1.18;
      }

      const huntScale =
        doctrine === 'total_execution'
          ? 1.5
          : Math.max(0.06, 1 - restraint * 0.92);

      const huntUtility =
        nearestPrey !== null
          ? (24 / (nearestPreyDist + 3.0)) *
              tactic.huntWeight *
              coachAggMod *
              earlyFactor *
              (0.72 + attrAgg * 0.65) *
              roleHuntBoost *
              huntScale +
            (dominantDuelist === a.faction ? 4.0 : 0)
          : 0;

      // Self-preservation autonomy override when a predator is dangerously close
      const immediateDangerOverride = nearestPred !== null && nearestPredDist < 5.3;
      const evadeUtility =
        nearestPred !== null
          ? (16.5 / (nearestPredDist + 1.8)) *
            tactic.evadeWeight *
            roleEvadeBoost *
            (1.12 - attrAgg * 0.24) *
            (immediateDangerOverride ? 1.5 : 1.0)
          : 0;

      const flankUtility =
        nearestPrey !== null && nearestPreyDist > 5.0 && nearestPreyDist < 24
          ? 1.48 *
            tactic.flankWeight *
            roleFlankBoost *
            attrTac *
            Math.max(0.16, 1 - restraint * 0.72)
          : 0;

      const regroupUtility =
        nearbyAllies < 2 && preCounts[a.faction] >= 4 && nearestPredDist < 12
          ? 1.5 *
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
      } else if (outnumbered && (this.overtimeActive || nearestPreyDist < 7.5) && restraint < 0.5) {
        aiState = 'CLUTCH_DUEL';
      } else if (evadeUtility > huntUtility * 1.18 && nearestPredDist < 7.4) {
        aiState = 'EVADE';
      } else if (regroupUtility > huntUtility && regroupUtility > evadeUtility) {
        aiState = 'REGROUP';
      } else if (flankUtility > huntUtility * 0.86 && nearestPreyDist > 6.2) {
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

        // Suppress direct chase during Betrayal staging while predators still live
        const betrayalHold =
          doctrine === 'betrayal' && predCount >= 1
            ? predCount === 1 && nearestPredDist > 9.5 && preyCount >= 2
              ? 0.45
              : 0.14
            : 1.0;

        const directEngageScale =
          doctrine === 'total_execution'
            ? 1.6
            : Math.max(0.05, 1 - restraint * 0.94) * betrayalHold;

        const urgencyPress = 1 + runtime.urgency * 0.55;
        if (aiState === 'FLANK') {
          const side = (slotIdx % 2 === 0 ? 1 : -1) * 0.54;
          steerX += (hx - hz * side) * (1.35 + huntUtility * 0.28) * urgencyPress * directEngageScale;
          steerZ += (hz + hx * side) * (1.35 + huntUtility * 0.28) * urgencyPress * directEngageScale;
        } else {
          const huntMult =
            aiState === 'EVADE'
              ? 0.25 * directEngageScale
              : (1.52 + huntUtility * 0.34) * urgencyPress * directEngageScale;
          steerX += hx * huntMult;
          steerZ += hz * huntMult;
        }

        // Active Prey Preservation Standoff: prevent accidental premature kills on scarce protected prey
        const standoffRadius =
          preyCount <= 2 && predCount >= 2
            ? 5.8
            : doctrine === 'living_shield' || doctrine === 'protected_prey'
              ? 4.9
              : 4.3;
        if (
          restraint >= 0.48 &&
          (preyCount <= 3 || doctrine === 'protected_prey' || doctrine === 'living_shield') &&
          !escapingThroughPrey &&
          nearestPreyDist < standoffRadius
        ) {
          const push =
            ((standoffRadius - nearestPreyDist) / standoffRadius) *
            restraint *
            (preyCount <= 2 ? 2.85 : 2.25);
          if (doctrine === 'living_shield' && nearestPred) {
            // Under Living Shield, slide tangentially around prey rather than bouncing back into predator
            const pSnap = posSnapshot.get(nearestPred.id)!;
            const awayPX = selfSnap.x - pSnap.x;
            const awayPZ = selfSnap.z - pSnap.z;
            const t1x = -hz;
            const t1z = hx;
            const tangSign = t1x * awayPX + t1z * awayPZ >= 0 ? 1 : -1;
            steerX += (-hx * 0.55 + t1x * tangSign * 0.85) * push;
            steerZ += (-hz * 0.55 + t1z * tangSign * 0.85) * push;
          } else {
            steerX -= hx * push;
            steerZ -= hz * push;
          }
        }
      }

      // --- B. Indirect Warfare & Role-Specific Tactical Vectors ---
      const predCentroid = centroids[predFaction];
      const preyCentroid = centroids[preyFaction];
      const preds = aliveByFaction[predFaction];
      const preys = aliveByFaction[preyFaction];
      let livingShieldScreened = false;

      if (doctrine === 'sandwich' && preyCount > 0 && predCount > 0) {
        if (role === 'bait_runner') {
          // Shared role-based bait-lure steering works under Sandwich too!
          const baitVec = computeBaitRunnerSteering(
            selfSnap,
            slotIdx,
            nearestPred,
            nearestPredDist,
            nearestPrey,
            preys,
            preyCentroid,
            restraint,
            false,
          );
          steerX += baitVec.x;
          steerZ += baitVec.z;
        } else if (nearestPrey) {
          // Genuine Prey Herding: position behind prey opposite local predator cluster + cut off escape destination
          const preySnap = posSnapshot.get(nearestPrey.id)!;
          const localPred = getLocalCluster(preds, preySnap.x, preySnap.z, 19.0);
          let predRefX = localPred.found ? localPred.x : predCentroid.x;
          let predRefZ = localPred.found ? localPred.z : predCentroid.z;
          if (!localPred.found && preds.length > 0) {
            let bestPD = Infinity;
            for (const p of preds) {
              const ps = posSnapshot.get(p.id)!;
              const d = Math.hypot(ps.x - preySnap.x, ps.z - preySnap.z);
              if (d < bestPD) {
                bestPD = d;
                predRefX = ps.x;
                predRefZ = ps.z;
              }
            }
          }

          // Herding axis pointing FROM local predators THROUGH prey (our side behind prey)
          const ax = preySnap.x - predRefX;
          const az = preySnap.z - predRefZ;
          const aLen = Math.hypot(ax, az) || 1;
          const ux = ax / aLen;
          const uz = az / aLen;

          // Prey lateral escape component perpendicular to herding axis -> cut off escape destination
          const vDotAxis = preySnap.vx * ux + preySnap.vz * uz;
          const latVx = preySnap.vx - ux * vDotAxis;
          const latVz = preySnap.vz - uz * vDotAxis;
          const latVLen = Math.hypot(latVx, latVz);
          const cutX = latVLen > 0.4 ? (latVx / latVLen) * Math.min(2.6, latVLen * 0.42) : 0;
          const cutZ = latVLen > 0.4 ? (latVz / latVLen) * Math.min(2.6, latVLen * 0.42) : 0;

          const side = slotIdx % 2 === 0 ? 1 : -1;
          const counteringPreyShield =
            runtime.counterTargetDoctrine === 'living_shield' &&
            runtime.counterTargetFaction === preyFaction;
          const counteringPredShield =
            runtime.counterTargetDoctrine === 'living_shield' &&
            runtime.counterTargetFaction === predFaction;
          // Pure positioning counterplay against Living Shield: wider safe flanking arc & angle disruption (no speed/combat bonuses)
          const wingLat = counteringPreyShield
            ? role === 'flanker'
              ? side * 3.5
              : role === 'pressure_runner'
                ? side * 2.1
                : role === 'interceptor'
                  ? side * 1.5
                  : 0
            : counteringPredShield
              ? role === 'flanker'
                ? side * 3.2
                : side * 1.9
              : role === 'flanker'
                ? side * 2.2
                : role === 'interceptor'
                  ? side * 1.2
                  : 0;
          // Scale herding standoff with restraint: pinch prey toward predators while protecting scarce prey
          const herdStandOff =
            role === 'pressure_runner'
              ? 2.1 + restraint * 2.5
              : 2.5 + restraint * 2.5;

          let goalX = preySnap.x + ux * herdStandOff + cutX - uz * wingLat;
          let goalZ = preySnap.z + uz * herdStandOff + cutZ + ux * wingLat;

          // Preserve safe separation from nearest predator when setting up the herd
          if (nearestPred) {
            const npSnap = posSnapshot.get(nearestPred.id)!;
            const gdx = goalX - npSnap.x;
            const gdz = goalZ - npSnap.z;
            const gd = Math.hypot(gdx, gdz);
            const minSafePredClearance = counteringPreyShield || counteringPredShield ? 9.1 : 8.4;
            if (gd < minSafePredClearance && gd > 0.01) {
              goalX = npSnap.x + (gdx / gd) * minSafePredClearance;
              goalZ = npSnap.z + (gdz / gd) * minSafePredClearance;
            }
          }

          const target = closestPointInHexagon(
            goalX,
            goalZ,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.0,
          );
          const dx = target.x - selfSnap.x;
          const dz = target.z - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          const w = (role === 'pressure_runner' ? 1.85 : 1.42) * (1 - runtime.urgency * 0.25);
          steerX += (dx / d) * w;
          steerZ += (dz / d) * w;
        }
      } else if (doctrine === 'living_shield' && preyCount > 0 && predCount > 0) {
        // Local-cluster Living Shield: shelter strictly behind best local prey cluster relative to nearest threatening predator
        const localPred = getLocalCluster(preds, selfSnap.x, selfSnap.z, 15.0);
        const npSnap = nearestPred ? posSnapshot.get(nearestPred.id)! : null;
        const predLead = 0.45;
        const predRefX = npSnap
          ? localPred.found
            ? (npSnap.x + npSnap.vx * predLead) * 0.6 + (localPred.x + localPred.vx * predLead) * 0.4
            : npSnap.x + npSnap.vx * predLead
          : predCentroid.x;
        const predRefZ = npSnap
          ? localPred.found
            ? (npSnap.z + npSnap.vz * predLead) * 0.6 + (localPred.z + localPred.vz * predLead) * 0.4
            : npSnap.z + npSnap.vz * predLead
          : predCentroid.z;

        // Choose best local prey anchor: prefer prey with clean behind-shelter room and unblocked approach
        let shieldAnchor: LiveAthleteState = nearestPrey ?? preys[0];
        let bestAnchorScore = -Infinity;
        for (const y of preys) {
          const ys = posSnapshot.get(y.id)!;
          const yLeadX = ys.x + ys.vx * 0.55;
          const yLeadZ = ys.z + ys.vz * 0.55;
          const ypX = yLeadX - predRefX;
          const ypZ = yLeadZ - predRefZ;
          const ypL = Math.hypot(ypX, ypZ) || 1;
          const candX = yLeadX + (ypX / ypL) * 5.6;
          const candZ = yLeadZ + (ypZ / ypL) * 5.6;
          const candLegal = closestPointInHexagon(
            candX,
            candZ,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.2,
          );
          const toCandX = candLegal.x - selfSnap.x;
          const toCandZ = candLegal.z - selfSnap.z;
          const distToCand = Math.hypot(toCandX, toCandZ) || 1;
          const candClearanceFromPrey = Math.hypot(candLegal.x - yLeadX, candLegal.z - yLeadZ);

          // Penalize candidate paths that pass straight through the threatening predator
          let blockPenalty = 0;
          if (npSnap) {
            const pRelX = npSnap.x - selfSnap.x;
            const pRelZ = npSnap.z - selfSnap.z;
            const along = (pRelX * toCandX + pRelZ * toCandZ) / distToCand;
            if (along > 0.5 && along < distToCand) {
              const perp = Math.abs(pRelX * (-toCandZ / distToCand) + pRelZ * (toCandX / distToCand));
              if (perp < 8.5) {
                blockPenalty = ((8.5 - perp) / 8.5) * 2.2;
              }
            }
          }

          const syX = selfSnap.x - ys.x;
          const syZ = selfSnap.z - ys.z;
          const curAlign = (syX * ypX + syZ * ypZ) / ((Math.hypot(syX, syZ) || 1) * ypL);
          const score =
            curAlign * 1.35 -
            distToCand * 0.1 -
            blockPenalty +
            Math.min(5.5, candClearanceFromPrey) * 0.45;
          if (score > bestAnchorScore) {
            bestAnchorScore = score;
            shieldAnchor = y;
          }
        }
        const saSnap = posSnapshot.get(shieldAnchor.id)!;
        const localPrey = getLocalCluster(preys, saSnap.x, saSnap.z, 7.0);
        // Lead moving prey cluster so shelter dynamically anticipates direction changes
        const shieldX =
          (localPrey.found ? localPrey.x : saSnap.x) +
          (localPrey.found ? localPrey.vx : saSnap.vx) * 0.58;
        const shieldZ =
          (localPrey.found ? localPrey.z : saSnap.z) +
          (localPrey.found ? localPrey.vz : saSnap.vz) * 0.58;

        const ax = shieldX - predRefX;
        const az = shieldZ - predRefZ;
        const aLen = Math.hypot(ax, az) || 1;
        const ux = ax / aLen;
        const uz = az / aLen;

        const baseShelter = role === 'formation_anchor' ? 5.0 : role === 'flanker' ? 5.6 : 6.2;
        const shelterDist = preyCount <= 3 ? Math.max(5.5, baseShelter) : baseShelter;
        const latSpread = ((slotIdx % 5) - 2) * 0.5;

        let target = closestPointInHexagon(
          shieldX + ux * shelterDist - uz * latSpread,
          shieldZ + uz * shelterDist + ux * latSpread,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.1,
        );

        // If hex boundary pushes shelter point too close to prey, pick the tangent side with more room
        const distTargetToPrey = Math.hypot(target.x - shieldX, target.z - shieldZ);
        if (distTargetToPrey < 4.2) {
          const optA = closestPointInHexagon(
            shieldX - uz * shelterDist + ux * 2.5,
            shieldZ + ux * shelterDist + uz * 2.5,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.1,
          );
          const optB = closestPointInHexagon(
            shieldX + uz * shelterDist + ux * 2.5,
            shieldZ - ux * shelterDist + uz * 2.5,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.1,
          );
          const dA = Math.hypot(optA.x - shieldX, optA.z - shieldZ);
          const dB = Math.hypot(optB.x - shieldX, optB.z - shieldZ);
          target = dA >= dB ? optA : optB;
        }

        // Check whether self is currently behind the prey cluster or still wrapping around
        const syX = selfSnap.x - shieldX;
        const syZ = selfSnap.z - shieldZ;
        const syLen = Math.hypot(syX, syZ) || 1;
        const curAlign = (syX * ux + syZ * uz) / syLen;
        livingShieldScreened = curAlign > 0.35 && syLen < 12.0;

        let goalX = target.x;
        let goalZ = target.z;

        // If a threatening predator blocks the direct line from self -> shelter, sweep around predator's open flank!
        let predatorBlocked = false;
        if (npSnap && !livingShieldScreened) {
          const toGoalX = goalX - selfSnap.x;
          const toGoalZ = goalZ - selfSnap.z;
          const toGoalLen = Math.hypot(toGoalX, toGoalZ) || 1;
          const gx = toGoalX / toGoalLen;
          const gz = toGoalZ / toGoalLen;
          const pRelX = npSnap.x - selfSnap.x;
          const pRelZ = npSnap.z - selfSnap.z;
          const along = pRelX * gx + pRelZ * gz;
          if (along > 0.5 && along < toGoalLen) {
            const perpSigned = pRelX * -gz + pRelZ * gx;
            if (Math.abs(perpSigned) < 8.5) {
              predatorBlocked = true;
              // Choose flank side away from predator (or with more room inside the hexagon)
              const opt1 = closestPointInHexagon(
                npSnap.x + gz * 10.5 + gx * 3.5,
                npSnap.z - gx * 10.5 + gz * 3.5,
                activeCircumradius,
                HEX_BOUNDARY_MARGIN + 1.1,
              );
              const opt2 = closestPointInHexagon(
                npSnap.x - gz * 10.5 + gx * 3.5,
                npSnap.z + gx * 10.5 + gz * 3.5,
                activeCircumradius,
                HEX_BOUNDARY_MARGIN + 1.1,
              );
              const clr1 = Math.hypot(opt1.x - npSnap.x, opt1.z - npSnap.z) + (perpSigned >= 0 ? 1.5 : 0);
              const clr2 = Math.hypot(opt2.x - npSnap.x, opt2.z - npSnap.z) + (perpSigned < 0 ? 1.5 : 0);
              const chosen = clr1 >= clr2 ? opt1 : opt2;
              goalX = chosen.x;
              goalZ = chosen.z;
            }
          }
        }

        if (!predatorBlocked && curAlign < 0.25 && syLen < 10.5) {
          // Wrap cleanly around the outside of the prey cluster (avoiding radial bounce into predator)
          const cross = ux * syZ - uz * syX;
          const wrapSign = cross >= 0 ? 1 : -1;
          const wrapPoint = closestPointInHexagon(
            shieldX - uz * wrapSign * (shelterDist + 1.4) + ux * 2.6,
            shieldZ + ux * wrapSign * (shelterDist + 1.4) + uz * 2.6,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.1,
          );
          goalX = wrapPoint.x;
          goalZ = wrapPoint.z;
        }

        const dx = goalX - selfSnap.x;
        const dz = goalZ - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        const w = role === 'formation_anchor' ? 3.0 : 2.6;
        steerX += (dx / d) * w;
        steerZ += (dz / d) * w;
      } else if (doctrine === 'bait' && preyCount > 0 && predCount > 0) {
        if (role === 'bait_runner' && nearestPred) {
          const baitVec = computeBaitRunnerSteering(
            selfSnap,
            slotIdx,
            nearestPred,
            nearestPredDist,
            nearestPrey,
            preys,
            preyCentroid,
            restraint,
            false,
          );
          steerX += baitVec.x;
          steerZ += baitVec.z;
        } else {
          // Non-bait allies hold cohesive ambush screen behind local prey cluster while bait runners deliver predators
          const localPred = getLocalCluster(preds, selfSnap.x, selfSnap.z, 17.0);
          const predRefX = localPred.found ? localPred.x : predCentroid.x;
          const predRefZ = localPred.found ? localPred.z : predCentroid.z;
          const anchorSnap = nearestPrey ? posSnapshot.get(nearestPrey.id)! : null;
          const localPrey = anchorSnap
            ? getLocalCluster(preys, anchorSnap.x, anchorSnap.z, 9.5)
            : { x: preyCentroid.x, z: preyCentroid.z, vx: 0, vz: 0, found: false };
          const screenPreyX = localPrey.found ? localPrey.x : preyCentroid.x;
          const screenPreyZ = localPrey.found ? localPrey.z : preyCentroid.z;
          const ax = screenPreyX - predRefX;
          const az = screenPreyZ - predRefZ;
          const aLen = Math.hypot(ax, az) || 1;
          const baitAllyDist = 4.4 + restraint * 2.6;
          const target = closestPointInHexagon(
            preyCentroid.x + (ax / aLen) * baitAllyDist,
            preyCentroid.z + (az / aLen) * baitAllyDist,
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.2,
          );
          const dx = target.x - selfSnap.x;
          const dz = target.z - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          const w = 1.1 * (0.55 + restraint * 0.55) * (1 - runtime.urgency * 0.3);
          steerX += (dx / d) * w;
          steerZ += (dz / d) * w;
        }
      } else if (doctrine === 'protected_prey' && preyCount > 0 && predCount > 0) {
        // Maintain safe tactical standoff behind prey while preserving critical protectors
        const ax = preyCentroid.x - predCentroid.x;
        const az = preyCentroid.z - predCentroid.z;
        const aLen = Math.hypot(ax, az) || 1;
        const protDist = 4.2 + restraint * 2.8;
        const target = closestPointInHexagon(
          preyCentroid.x + (ax / aLen) * protDist,
          preyCentroid.z + (az / aLen) * protDist,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.4,
        );
        const dx = target.x - selfSnap.x;
        const dz = target.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        steerX += (dx / d) * (1.2 * (1 - runtime.urgency * 0.35));
        steerZ += (dz / d) * (1.2 * (1 - runtime.urgency * 0.35));
      } else if (doctrine === 'let_them_fight' && predCount > 0) {
        // Refined Let Them Fight: temporary tactical withdrawal WITH periodic scouting, baiting & active lateral screening
        const midX =
          preyCount > 0
            ? (predCentroid.x + preyCentroid.x) * 0.5
            : predCentroid.x;
        const midZ =
          preyCount > 0
            ? (predCentroid.z + preyCentroid.z) * 0.5
            : predCentroid.z;

        if (role === 'bait_runner' && preyCount > 0 && nearestPred) {
          const scoutVec = computeBaitRunnerSteering(
            selfSnap,
            slotIdx,
            nearestPred,
            nearestPredDist,
            nearestPrey,
            preys,
            preyCentroid,
            restraint,
            true,
          );
          steerX += scoutVec.x;
          steerZ += scoutVec.z;
        } else if (role === 'flanker' && preyCount > 0) {
          // Active lateral screeners: orbit & shift screening angles at mid-range (12-14m) rather than hiding on wall
          const ax = preyCentroid.x - predCentroid.x;
          const az = preyCentroid.z - predCentroid.z;
          const aLen = Math.hypot(ax, az) || 1;
          const side = slotIdx % 2 === 0 ? 1 : -1;
          const shift = Math.sin(this.clock * 0.9 + slotIdx) * 3.0;
          const target = closestPointInHexagon(
            preyCentroid.x + (ax / aLen) * 8.2 - (az / aLen) * (side * 4.5 + shift),
            preyCentroid.z + (az / aLen) * 8.2 + (ax / aLen) * (side * 4.5 + shift),
            activeCircumradius,
            HEX_BOUNDARY_MARGIN + 1.4,
          );
          const dx = target.x - selfSnap.x;
          const dz = target.z - selfSnap.z;
          const d = Math.hypot(dx, dz) || 1;
          steerX += (dx / d) * 1.35;
          steerZ += (dz / d) * 1.35;
        } else {
          // Stamina-conserving core holds dynamic mid-range (11.5-14.5m), pulling inward if drifting too far
          const dx = selfSnap.x - midX;
          const dz = selfSnap.z - midZ;
          const d = Math.hypot(dx, dz) || 1;
          const desiredRange = 12.5;
          const side = slotIdx % 2 === 0 ? 1 : -1;
          const radialSign = d < desiredRange - 1.5 ? 1 : d > desiredRange + 2.2 ? -0.75 : 0.08;
          steerX += ((dx / d) * radialSign - (dz / d) * side * 0.45) * 1.1;
          steerZ += ((dz / d) * radialSign + (dx / d) * side * 0.45) * 1.1;
        }
      } else if (doctrine === 'betrayal' && preyCount > 0 && nearestPrey) {
        // Safe Endgame Interception Staging: cut off prey's escape direction WITHOUT approaching surviving predators
        const preySnap = posSnapshot.get(nearestPrey.id)!;
        // Estimate prey's escape direction (blending current velocity + away from predators)
        const pSpd = Math.hypot(preySnap.vx, preySnap.vz);
        let escX = pSpd > 0.4 ? preySnap.vx / pSpd : 0;
        let escZ = pSpd > 0.4 ? preySnap.vz / pSpd : 0;
        if (predCount > 0) {
          const awayPX = preySnap.x - predCentroid.x;
          const awayPZ = preySnap.z - predCentroid.z;
          const awayLen = Math.hypot(awayPX, awayPZ) || 1;
          escX = escX * 0.65 + (awayPX / awayLen) * 0.35;
          escZ = escZ * 0.65 + (awayPZ / awayLen) * 0.35;
        }
        const escLen = Math.hypot(escX, escZ) || 1;
        escX /= escLen;
        escZ /= escLen;

        const side = slotIdx % 2 === 0 ? 1 : -1;
        const stageDist = predCount <= 1 ? 3.5 : 5.2;
        const latArc = role === 'flanker' ? side * 3.0 : role === 'interceptor' ? side * 1.6 : side * 0.8;

        let interceptX = preySnap.x + escX * stageDist - escZ * latArc;
        let interceptZ = preySnap.z + escZ * stageDist + escX * latArc;

        // Strictly avoid staging near any surviving predator
        for (const pr of preds) {
          const prSnap = posSnapshot.get(pr.id)!;
          const pdx = interceptX - prSnap.x;
          const pdz = interceptZ - prSnap.z;
          const pd = Math.hypot(pdx, pdz);
          if (pd < 8.8 && pd > 0.01) {
            interceptX = prSnap.x + (pdx / pd) * 8.8;
            interceptZ = prSnap.z + (pdz / pd) * 8.8;
          }
        }

        const stagePoint = closestPointInHexagon(
          interceptX,
          interceptZ,
          activeCircumradius,
          HEX_BOUNDARY_MARGIN + 1.1,
        );
        const dx = stagePoint.x - selfSnap.x;
        const dz = stagePoint.z - selfSnap.z;
        const d = Math.hypot(dx, dz) || 1;
        steerX += (dx / d) * 1.45;
        steerZ += (dz / d) * 1.45;
      }

      // --- C. Predator Evasion (always respected; amplified under immediate threat & scattered_survival) ---
      const evadeLen = Math.hypot(evadeX, evadeZ);
      if (evadeLen > 0.001) {
        const baseEvadeMult = immediateDangerOverride
          ? 2.8
          : doctrine === 'scattered_survival'
            ? 2.65
            : aiState === 'EVADE'
              ? 2.1
              : aiState === 'CLUTCH_DUEL'
                ? 0.95
                : 0.92 * tactic.evadeWeight;
        const evadeMult =
          livingShieldScreened && !immediateDangerOverride
            ? baseEvadeMult * 0.52
            : baseEvadeMult;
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
        doctrine === 'let_them_fight' && !immediateDangerOverride && role !== 'bait_runner'
          ? 64
          : tactic.sprintThreshold * 0.5;

      const wantsSprint =
        immediateDangerOverride ||
        (aiState === 'EVADE' && nearestPredDist < 7.8) ||
        (doctrine === 'living_shield' && !livingShieldScreened && nearestPredDist < 16.5) ||
        (role === 'bait_runner' && nearestPredDist < 11.5) ||
        ((role === 'pressure_runner' || role === 'interceptor') && nearestPreyDist < 12.2 && restraint < 0.68) ||
        (aiState === 'HUNT' && nearestPreyDist < 12.0 && restraint < 0.64) ||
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
      const activeClosingBonus =
        (aiState === 'HUNT' || aiState === 'CLUTCH_DUEL') &&
        nearestPreyDist < 12.2 &&
        restraint < 0.48
          ? 1.082 + runtime.urgency * 0.09
          : 1.0;
      const pursuitLockBonus =
        dominantDuelist === a.faction
          ? 1.28
          : doctrine === 'total_execution'
            ? 1.14
            : activeClosingBonus;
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

    // 1b. Measure ACTUAL Sandwich herding effectiveness per pressured prey athlete:
    // only counts prey genuinely pressured from BEHIND relative to predators, measuring exact fraction driven toward predators
    for (const f of FACTION_LIST) {
      if (this.coachRuntime[f].doctrine !== 'sandwich') continue;
      const preyF = FACTIONS[f].prey;
      const predF = FACTIONS[f].predator;
      const ownList = aliveByFaction[f];
      const preyList = aliveByFaction[preyF];
      const predList = aliveByFaction[predF];
      if (ownList.length === 0 || preyList.length === 0 || predList.length === 0) {
        continue;
      }

      for (const y of preyList) {
        // Find nearest predator to this prey
        let nearestP: LiveAthleteState | null = null;
        let dPY = Infinity;
        for (const p of predList) {
          const d = Math.hypot(p.x - y.x, p.z - y.z);
          if (d < dPY) {
            dPY = d;
            nearestP = p;
          }
        }
        if (!nearestP || dPY <= 0.1) continue;

        // Verify at least one Sandwich athlete is actually positioned BEHIND this prey relative to its predator
        const ypX = (y.x - nearestP.x) / dPY;
        const ypZ = (y.z - nearestP.z) / dPY;
        let behindPressured = false;
        for (const o of ownList) {
          const oyX = o.x - y.x;
          const oyZ = o.z - y.z;
          const d = Math.hypot(oyX, oyZ);
          if (d <= 10.5 && d > 0.1) {
            const behindAlign = (oyX * ypX + oyZ * ypZ) / d;
            if (behindAlign > 0.3) {
              behindPressured = true;
              break;
            }
          }
        }
        if (!behindPressured) continue;

        this.herdingPressuredTicks[f] += 1;
        const ySpd = Math.hypot(y.vx, y.vz);
        const toPX = -ypX;
        const toPZ = -ypZ;
        const closingRate = y.vx * toPX + y.vz * toPZ;
        const dotAlign = ySpd > 0.4 ? closingRate / ySpd : 0;
        if (closingRate > 0.75 && dotAlign > 0.3) {
          this.herdingEffectiveTicks[f] += 1;
          this.herdingClosureMeters[f] += closingRate * dt;
        }
      }
    }

    // 1c. Observation-only Active Play Engagement Monitor + Interaction-Chain Tracking
    const postMoveSnap = new Map<string, AthletePosSnap>();
    for (const a of this.canonicalAthletes) {
      postMoveSnap.set(a.id, { x: a.x, z: a.z, vx: a.vx, vz: a.vz });
    }
    const monitorContexts = {} as Record<FactionId, MonitorFactionContext>;
    for (const f of FACTION_LIST) {
      const rt = this.coachRuntime[f];
      const preyF = FACTIONS[f].prey;
      const predF = FACTIONS[f].predator;
      const distPP =
        preCounts[preyF] > 0 && preCounts[predF] > 0
          ? Math.hypot(
              centroids[preyF].x - centroids[predF].x,
              centroids[preyF].z - centroids[predF].z,
            )
          : HEX_CIRCUMRADIUS * 2;
      monitorContexts[f] = {
        doctrine: rt.doctrine,
        preyPreservation: rt.preyPreservation,
        predatorThreat: rt.predatorThreat,
        ownCount: preCounts[f],
        predCount: preCounts[predF],
        preyCount: preCounts[preyF],
        distPreyToPred: distPP,
      };
    }
    const refEventsBefore = this.activePlayTracker.refereeEvents.length;
    this.activePlayTracker.observeTick(
      this.clock,
      dt,
      Math.max(0, this.clock - this.lastElimTime),
      this.canonicalAthletes,
      postMoveSnap,
      monitorContexts,
    );
    const newRefereeEvents = this.activePlayTracker.refereeEvents
      .slice(refEventsBefore)
      .map((e) => ({ ...e }));

    // 2. TWO-STAGE SIMULTANEOUS COLLISION RESOLUTION (cyclic RPS unchanged)
    const newEliminations = this.resolveCollisionsTwoStage(
      preCounts,
      newStrategicEvents,
    );

    if (newEliminations.length > 0) {
      if (this.timeToFirstElimination === null) {
        this.timeToFirstElimination = Number(this.clock.toFixed(2));
      }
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
      newRefereeEvents,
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

    // Emit elimination events first so Indirect Assist chains link to exact eliminationEventId
    const newEliminations: EliminationEvent[] = [];
    for (const { attacker, victim } of resolved) {
      const wasClutch =
        preCounts[attacker.faction] <= 3 || this.overtimeActive;
      this.crowdHype = Math.min(
        100,
        this.crowdHype + (postCounts[victim.faction] === 0 ? 28 : 11),
      );
      this.elimCounter += 1;
      const elimId = `${this.matchId}_e${this.elimCounter}`;

      // Evaluate documented physical interaction chains for Indirect Assist attribution (no fantasy scoring changes!)
      this.activePlayTracker.evaluateEliminationForIndirectAssist(
        this.clock,
        elimId,
        attacker,
        victim,
      );

      const ev: EliminationEvent = {
        id: elimId,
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
          this.prematureWipeoutDoctrine[orphan] = this.coachRuntime[orphan].doctrine;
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

        // Fixed Facilitated Predator Wipeout rule:
        // Award ONLY if beneficiary earned >= 1 attributed Indirect Assist against the wiped predator faction
        // (replaces the old win-collinear indirectTicks >= 20 rule).
        if (postCounts[beneficiary] > 0) {
          const genuineAssists = this.activePlayTracker.indirectAssists[beneficiary];
          if (genuineAssists >= 1) {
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

    const herdingEffectiveness: Record<FactionId, number> = {
      rock: 0,
      paper: 0,
      scissors: 0,
    };
    const shieldingAlignment: Record<FactionId, number> = {
      rock: 0,
      paper: 0,
      scissors: 0,
    };
    const shieldingAlignmentByDoctrine: Record<
      FactionId,
      Partial<Record<StrategicDoctrineId, number>>
    > = {
      rock: {},
      paper: {},
      scissors: {},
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
        const docSamples = this.shieldAlignByDocSamples[f][d];
        if (docSamples > 0) {
          shieldingAlignmentByDoctrine[f][d] = Number(
            (this.shieldAlignByDocSum[f][d] / docSamples).toFixed(3),
          );
        }
      }
      primaryDoctrine[f] = bestDoc;
      herdingEffectiveness[f] =
        this.herdingPressuredTicks[f] > 0
          ? Number(
              (
                this.herdingEffectiveTicks[f] / this.herdingPressuredTicks[f]
              ).toFixed(3),
            )
          : 0;
      shieldingAlignment[f] =
        this.shieldAlignSamples[f] > 0
          ? Number(
              (this.shieldAlignSum[f] / this.shieldAlignSamples[f]).toFixed(3),
            )
          : 0;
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
      timeToFirstEliminationSeconds: this.timeToFirstElimination,
      prematurePreyWipeouts: [...this.prematurePreyWipeouts],
      prematureWipeoutDoctrine: { ...this.prematureWipeoutDoctrine },
      predatorWipeFacilitated: [...this.predatorWipeFacilitated],
      indirectAssists: { ...this.activePlayTracker.indirectAssists },
      indirectAssistsByDoctrine: {
        rock: { ...this.activePlayTracker.indirectAssistsByDoctrine.rock },
        paper: { ...this.activePlayTracker.indirectAssistsByDoctrine.paper },
        scissors: { ...this.activePlayTracker.indirectAssistsByDoctrine.scissors },
      },
      indirectAssistRecords: this.activePlayTracker.indirectAssistRecords.map(
        (r) => ({ ...r }),
      ),
      herdingEffectiveness,
      herdingPressuredTicks: { ...this.herdingPressuredTicks },
      herdingClosureMeters: {
        rock: Number(this.herdingClosureMeters.rock.toFixed(2)),
        paper: Number(this.herdingClosureMeters.paper.toFixed(2)),
        scissors: Number(this.herdingClosureMeters.scissors.toFixed(2)),
      },
      shieldingAlignment,
      shieldingAlignmentByDoctrine,
      activePlay: this.activePlayTracker.getActivePlaySummary(),
      refereeEvents: this.activePlayTracker.refereeEvents.map((e) => ({ ...e })),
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

    const rulesetVersion: RulesetVersion =
      this.overtimeStartSec === 36 ? 'v1.0_36s_ot' : CURRENT_RULESET_VERSION;

    return {
      id: this.matchId,
      seed: this.seed,
      arenaVersion: this.arenaVersion,
      venueName: CURRENT_VENUE_NAME,
      rulesetVersion,
      regulationSeconds: this.overtimeStartSec,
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
  overtimeStartSec: number = OVERTIME_START_SEC,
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
    overtimeStartSec,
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
