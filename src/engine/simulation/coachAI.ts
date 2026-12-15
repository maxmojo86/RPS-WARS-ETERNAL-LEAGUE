import {
  AthleteProfile,
  AthleteTacticalRole,
  CoachLearningProfile,
  CoachPersonality,
  CoachState,
  CoachTacticId,
  FactionId,
  FactionStanding,
  FactionStrategicSnapshot,
  LiveAthleteState,
  MatchArchiveRecord,
  StrategicDoctrineId,
  StrategicPhaseId,
  TacticalArrowData,
} from '../../types/league';
import {
  closestPointInHexagon,
  distanceToHexBoundary,
  HEX_CIRCUMRADIUS,
  HEX_INRADIUS,
} from './arenaGeometry';
import { FACTION_LIST, FACTIONS } from './leagueData';
import { hashSeed } from './prng';

export interface TacticModifiers {
  id: CoachTacticId;
  label: string;
  huntWeight: number;
  evadeWeight: number;
  flankWeight: number;
  cohesionWeight: number;
  sprintThreshold: number;
  earlyAggression: number;
  formationStyle: 'wedge' | 'phalanx' | 'wings' | 'dispersed' | 'chevron';
}

export interface DoctrineMeta {
  id: StrategicDoctrineId;
  label: string;
  shortLabel: string;
  description: string;
}

export const FORMATION_LIST: readonly CoachTacticId[] = [
  'blitz_rush',
  'phalanx_shield',
  'wing_flank',
  'evasive_kite',
  'balanced_press',
];

export const DOCTRINE_LIST: readonly StrategicDoctrineId[] = [
  'sandwich',
  'living_shield',
  'bait',
  'protected_prey',
  'let_them_fight',
  'betrayal',
  'scattered_survival',
  'total_execution',
];

export const TACTIC_PROFILES: Record<CoachTacticId, TacticModifiers> = {
  blitz_rush: {
    id: 'blitz_rush',
    label: 'Blitz Rush',
    huntWeight: 1.42,
    evadeWeight: 0.78,
    flankWeight: 0.9,
    cohesionWeight: 0.7,
    sprintThreshold: 22,
    earlyAggression: 1.35,
    formationStyle: 'wedge',
  },
  phalanx_shield: {
    id: 'phalanx_shield',
    label: 'Phalanx Shield',
    huntWeight: 0.96,
    evadeWeight: 1.18,
    flankWeight: 0.8,
    cohesionWeight: 1.48,
    sprintThreshold: 40,
    earlyAggression: 0.85,
    formationStyle: 'phalanx',
  },
  wing_flank: {
    id: 'wing_flank',
    label: 'Wing Flank',
    huntWeight: 1.18,
    evadeWeight: 1.05,
    flankWeight: 1.52,
    cohesionWeight: 0.85,
    sprintThreshold: 30,
    earlyAggression: 1.08,
    formationStyle: 'wings',
  },
  evasive_kite: {
    id: 'evasive_kite',
    label: 'Evasive Kite',
    huntWeight: 0.82,
    evadeWeight: 1.48,
    flankWeight: 1.15,
    cohesionWeight: 0.65,
    sprintThreshold: 25,
    earlyAggression: 0.72,
    formationStyle: 'dispersed',
  },
  balanced_press: {
    id: 'balanced_press',
    label: 'Balanced Press',
    huntWeight: 1.12,
    evadeWeight: 1.1,
    flankWeight: 1.1,
    cohesionWeight: 1.05,
    sprintThreshold: 32,
    earlyAggression: 1.0,
    formationStyle: 'chevron',
  },
};

export const DOCTRINE_PROFILES: Record<StrategicDoctrineId, DoctrineMeta> = {
  sandwich: {
    id: 'sandwich',
    label: 'Sandwich',
    shortLabel: 'Sandwich',
    description: 'Pressure prey towards predator groups to force eliminations.',
  },
  living_shield: {
    id: 'living_shield',
    label: 'Living Shield',
    shortLabel: 'Shield',
    description: 'Keep prey positioned between own squad and approaching predators.',
  },
  bait: {
    id: 'bait',
    label: 'Bait',
    shortLabel: 'Bait',
    description: 'Assign fast bait runners to lure predators into nearby prey.',
  },
  protected_prey: {
    id: 'protected_prey',
    label: 'Protected Prey',
    shortLabel: 'Protect Prey',
    description: 'Restrain attacks on valuable surviving prey needed to clear predators.',
  },
  let_them_fight: {
    id: 'let_them_fight',
    label: 'Let Them Fight',
    shortLabel: 'Conserve',
    description: 'Withdraw and conserve stamina while opponents attrit each other.',
  },
  betrayal: {
    id: 'betrayal',
    label: 'Betrayal',
    shortLabel: 'Betrayal',
    description: 'Stage an enveloping offense just before the final predator falls.',
  },
  scattered_survival: {
    id: 'scattered_survival',
    label: 'Scattered Survival',
    shortLabel: 'Scatter',
    description: 'Disperse and evade when no natural prey remain to stop predators.',
  },
  total_execution: {
    id: 'total_execution',
    label: 'Total Execution',
    shortLabel: 'Execute',
    description: 'Unleash coordinated pursuit once natural predators are eliminated.',
  },
};

export const DEFAULT_COACH_PERSONALITIES: Record<FactionId, CoachPersonality> = {
  // Rock: Patient, defensive, formation-oriented
  rock: {
    strategicIntelligence: 85,
    patience: 89,
    riskTolerance: 56,
    adaptability: 76,
    foresight: 86,
    discipline: 91,
    deception: 66,
    emotionalControl: 87,
    learningAbility: 81,
  },
  // Paper: Positional, deceptive, indirect pressure
  paper: {
    strategicIntelligence: 91,
    patience: 82,
    riskTolerance: 67,
    adaptability: 86,
    foresight: 90,
    discipline: 82,
    deception: 92,
    emotionalControl: 82,
    learningAbility: 87,
  },
  // Scissors: Mobile, opportunistic, timing-oriented
  scissors: {
    strategicIntelligence: 86,
    patience: 68,
    riskTolerance: 83,
    adaptability: 89,
    foresight: 84,
    discipline: 75,
    deception: 82,
    emotionalControl: 74,
    learningAbility: 84,
  },
};

export const DEFAULT_OPENING_DOCTRINES: Record<FactionId, StrategicDoctrineId> = {
  rock: 'living_shield',
  paper: 'sandwich',
  scissors: 'bait',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function createZeroDoctrineRecord(): Record<StrategicDoctrineId, number> {
  return {
    sandwich: 0,
    living_shield: 0,
    bait: 0,
    protected_prey: 0,
    let_them_fight: 0,
    betrayal: 0,
    scattered_survival: 0,
    total_execution: 0,
  };
}

export function createZeroFormationRecord(): Record<CoachTacticId, number> {
  return {
    blitz_rush: 0,
    phalanx_shield: 0,
    wing_flank: 0,
    evasive_kite: 0,
    balanced_press: 0,
  };
}

export function createBaselineDoctrinePreferences(
  personality: CoachPersonality,
): Record<StrategicDoctrineId, number> {
  const p = personality;
  return {
    sandwich: clamp(((p.deception + p.strategicIntelligence) / 200 - 0.72) * 0.45, -0.15, 0.18),
    living_shield: clamp(((p.discipline + p.patience) / 200 - 0.72) * 0.45, -0.15, 0.18),
    bait: clamp(((p.deception + p.riskTolerance) / 200 - 0.72) * 0.45, -0.15, 0.18),
    protected_prey: clamp(((p.patience + p.foresight) / 200 - 0.72) * 0.45, -0.15, 0.18),
    let_them_fight: clamp(((p.patience + p.emotionalControl) / 200 - 0.75) * 0.4, -0.15, 0.16),
    betrayal: clamp(((p.riskTolerance + p.foresight) / 200 - 0.72) * 0.45, -0.15, 0.18),
    scattered_survival: 0,
    total_execution: 0,
  };
}

export function createDefaultCoachLearning(
  faction: FactionId,
  personality: CoachPersonality = DEFAULT_COACH_PERSONALITIES[faction],
): CoachLearningProfile {
  return {
    doctrinePreference: createBaselineDoctrinePreferences(personality),
    formationPreference: createZeroFormationRecord(),
    preyPreservationBias: 0,
    betrayalTimingBias: 0,
    doctrineUsageCount: createZeroDoctrineRecord(),
    doctrineWinCount: createZeroDoctrineRecord(),
    prematureWipeoutsCommitted: 0,
    predatorWipesFacilitated: 0,
    successfulBaits: 0,
    successfulEscapes: 0,
    failedFormationChanges: 0,
    vsOpponentDoctrineBias: {},
  };
}

/**
 * Ensures older persisted CoachState objects cleanly upgrade with personality,
 * opening doctrine, and bounded learning state without resetting career history.
 */
export function normalizeCoachState(coach: CoachState): CoachState {
  const f = coach.faction;
  const personality: CoachPersonality = {
    ...DEFAULT_COACH_PERSONALITIES[f],
    ...(coach.personality ?? {}),
  };
  const defaultLearning = createDefaultCoachLearning(f, personality);
  const rawLearning = coach.learning as Partial<CoachLearningProfile> | undefined;
  const learning: CoachLearningProfile = {
    doctrinePreference: {
      ...defaultLearning.doctrinePreference,
      ...(rawLearning?.doctrinePreference ?? {}),
    },
    formationPreference: {
      ...defaultLearning.formationPreference,
      ...(rawLearning?.formationPreference ?? {}),
    },
    preyPreservationBias:
      typeof rawLearning?.preyPreservationBias === 'number'
        ? clamp(rawLearning.preyPreservationBias, -0.25, 0.25)
        : 0,
    betrayalTimingBias:
      typeof rawLearning?.betrayalTimingBias === 'number'
        ? clamp(rawLearning.betrayalTimingBias, -0.25, 0.25)
        : 0,
    doctrineUsageCount: {
      ...defaultLearning.doctrineUsageCount,
      ...(rawLearning?.doctrineUsageCount ?? {}),
    },
    doctrineWinCount: {
      ...defaultLearning.doctrineWinCount,
      ...(rawLearning?.doctrineWinCount ?? {}),
    },
    prematureWipeoutsCommitted: rawLearning?.prematureWipeoutsCommitted ?? 0,
    predatorWipesFacilitated: rawLearning?.predatorWipesFacilitated ?? 0,
    successfulBaits: rawLearning?.successfulBaits ?? 0,
    successfulEscapes: rawLearning?.successfulEscapes ?? 0,
    failedFormationChanges: rawLearning?.failedFormationChanges ?? 0,
    vsOpponentDoctrineBias: { ...(rawLearning?.vsOpponentDoctrineBias ?? {}) },
  };
  const currentDoctrine: StrategicDoctrineId =
    coach.currentDoctrine && DOCTRINE_PROFILES[coach.currentDoctrine]
      ? coach.currentDoctrine
      : DEFAULT_OPENING_DOCTRINES[f];

  return {
    ...coach,
    tacticLabel: TACTIC_PROFILES[coach.currentTactic]?.label ?? coach.tacticLabel,
    currentDoctrine,
    doctrineLabel: DOCTRINE_PROFILES[currentDoctrine].label,
    personality,
    learning,
  };
}

export interface FactionWorldModel {
  faction: FactionId;
  preyFaction: FactionId;
  predFaction: FactionId;
  ownCount: number;
  predCount: number;
  preyCount: number;
  ownStrength: number;
  predStrength: number;
  preyStrength: number;
  ownAvgStamina: number;
  predAvgStamina: number;
  preyAvgStamina: number;
  ownCentroid: { x: number; z: number };
  predCentroid: { x: number; z: number };
  preyCentroid: { x: number; z: number };
  distOwnToPred: number;
  distOwnToPrey: number;
  distPreyToPred: number;
  predatorPursuingOwnRatio: number;
  preyEscapeClearance: number;
  preyElimPotential: number;
  predatorThreat: number;
  preyPreservation: number;
  urgency: number;
  remainingTime: number;
  overtimeActive: boolean;
  overtimeProgress: number;
  pointsBehindLeader: number;
}

export interface CoachRuntimeState {
  faction: FactionId;
  formation: CoachTacticId;
  doctrine: StrategicDoctrineId;
  phase: StrategicPhaseId;
  lastDoctrineSwitchTime: number;
  lastFormationSwitchTime: number;
  lastRestraintEventTime: number;
  objective: string;
  lastInstruction: string;
  predatorThreat: number;
  preyPreservation: number;
  urgency: number;
  rolesByAthleteId: Map<string, AthleteTacticalRole>;
  baitRunnerIds: string[];
  arrows: TacticalArrowData[];
}

export interface StrategyEvaluationResult {
  changedDoctrine: boolean;
  previousDoctrine: StrategicDoctrineId;
  changedPhase: boolean;
  previousPhase: StrategicPhaseId;
  changedFormation: boolean;
  previousFormation: CoachTacticId;
  restraintTriggered: boolean;
  betrayalTriggered: boolean;
  desperateTriggered: boolean;
  executionTriggered: boolean;
  model: FactionWorldModel;
}

function computeAthleteEffectivePower(
  ath: LiveAthleteState,
  profile: AthleteProfile,
): number {
  const attrScore =
    (profile.attributes.speed * 0.28 +
      profile.attributes.agility * 0.22 +
      profile.attributes.aggression * 0.16 +
      profile.attributes.tactics * 0.16 +
      profile.attributes.clutch * 0.18) /
    100;
  const staminaFactor = 0.65 + (ath.stamina / 100) * 0.35;
  return attrScore * staminaFactor;
}

/**
 * Constructs a coach's live Strategic World Model strictly from observable
 * current simulation data (zero knowledge of future events).
 */
export function buildFactionWorldModel(
  faction: FactionId,
  coach: CoachState,
  canonicalAthletes: readonly LiveAthleteState[],
  profileMap: ReadonlyMap<string, AthleteProfile>,
  clock: number,
  maxMatchSeconds: number,
  overtimeActive: boolean,
  overtimeProgress: number,
  timeSinceLastElim: number,
  standings?: Record<FactionId, FactionStanding>,
): FactionWorldModel {
  const preyFaction = FACTIONS[faction].prey;
  const predFaction = FACTIONS[faction].predator;

  let ownCount = 0;
  let predCount = 0;
  let preyCount = 0;
  let ownStrength = 0;
  let predStrength = 0;
  let preyStrength = 0;
  let ownStam = 0;
  let predStam = 0;
  let preyStam = 0;
  let ownX = 0;
  let ownZ = 0;
  let predX = 0;
  let predZ = 0;
  let preyX = 0;
  let preyZ = 0;
  let preyClearanceSum = 0;
  let preySpeedAggSum = 0;

  const predList: LiveAthleteState[] = [];

  for (const a of canonicalAthletes) {
    if (!a.alive) continue;
    const p = profileMap.get(a.id);
    const power = p ? computeAthleteEffectivePower(a, p) : 0.8;

    if (a.faction === faction) {
      ownCount += 1;
      ownStrength += power;
      ownStam += a.stamina;
      ownX += a.x;
      ownZ += a.z;
    } else if (a.faction === predFaction) {
      predCount += 1;
      predStrength += power;
      predStam += a.stamina;
      predX += a.x;
      predZ += a.z;
      predList.push(a);
    } else if (a.faction === preyFaction) {
      preyCount += 1;
      preyStrength += power;
      preyStam += a.stamina;
      preyX += a.x;
      preyZ += a.z;
      preyClearanceSum += Math.max(0, distanceToHexBoundary(a.x, a.z));
      if (p) {
        preySpeedAggSum +=
          (p.attributes.speed * 0.55 + p.attributes.aggression * 0.45) / 100;
      } else {
        preySpeedAggSum += 0.82;
      }
    }
  }

  const ownCentroid =
    ownCount > 0 ? { x: ownX / ownCount, z: ownZ / ownCount } : { x: 0, z: 0 };
  const predCentroid =
    predCount > 0 ? { x: predX / predCount, z: predZ / predCount } : { x: 0, z: 0 };
  const preyCentroid =
    preyCount > 0 ? { x: preyX / preyCount, z: preyZ / preyCount } : { x: 0, z: 0 };

  const ownAvgStamina = ownCount > 0 ? ownStam / ownCount : 0;
  const predAvgStamina = predCount > 0 ? predStam / predCount : 0;
  const preyAvgStamina = preyCount > 0 ? preyStam / preyCount : 0;

  const distOwnToPred =
    ownCount > 0 && predCount > 0
      ? Math.hypot(ownCentroid.x - predCentroid.x, ownCentroid.z - predCentroid.z)
      : HEX_CIRCUMRADIUS * 2;
  const distOwnToPrey =
    ownCount > 0 && preyCount > 0
      ? Math.hypot(ownCentroid.x - preyCentroid.x, ownCentroid.z - preyCentroid.z)
      : HEX_CIRCUMRADIUS * 2;
  const distPreyToPred =
    preyCount > 0 && predCount > 0
      ? Math.hypot(preyCentroid.x - predCentroid.x, preyCentroid.z - predCentroid.z)
      : HEX_CIRCUMRADIUS * 2;

  // Evaluate how actively predators are pursuing our faction right now
  let predPursuingCount = 0;
  for (const pred of predList) {
    const spd = Math.hypot(pred.vx, pred.vz);
    if (spd < 0.4) continue;
    const toOwnX = ownCentroid.x - pred.x;
    const toOwnZ = ownCentroid.z - pred.z;
    const dOwn = Math.hypot(toOwnX, toOwnZ) || 1;
    const align = (pred.vx * toOwnX + pred.vz * toOwnZ) / (spd * dOwn);
    if (align > 0.35 || pred.aiState === 'HUNT') {
      predPursuingCount += 1;
    }
  }
  const predatorPursuingOwnRatio =
    predCount > 0 ? predPursuingCount / predCount : 0;

  const preyEscapeClearance =
    preyCount > 0 ? preyClearanceSum / preyCount : 0;

  // Standings pressure (behind leader slightly elevates urgency/risk-taking)
  let pointsBehindLeader = 0;
  if (standings) {
    const maxPts = Math.max(
      standings.rock.points,
      standings.paper.points,
      standings.scissors.points,
    );
    pointsBehindLeader = Math.max(0, maxPts - standings[faction].points);
  }

  const remainingTime = Math.max(0, maxMatchSeconds - clock);

  // Anti-deadlock urgency score [0, 1]: grows with overtime, lull since last elimination, and clock
  const lullFactor = clamp((timeSinceLastElim - 4.5) / 12.0, 0, 0.62);
  const timeFactor = clamp(clock / 85.0, 0, 0.35);
  const standingsUrgency = clamp(pointsBehindLeader / 18, 0, 0.12);
  const urgency = clamp(
    overtimeProgress * 0.85 + lullFactor + timeFactor * 0.45 + standingsUrgency,
    0,
    1,
  );

  // Predator threat level [0, 1]
  let predatorThreat = 0;
  if (predCount > 0 && ownCount > 0) {
    const strengthRatio = predStrength / Math.max(0.5, ownStrength);
    const proximity = clamp(1 - distOwnToPred / 34, 0, 1);
    const noProtectorPenalty = preyCount === 0 ? 0.35 : preyCount <= 2 ? 0.15 : 0;
    predatorThreat = clamp(
      0.24 * clamp(predCount / 8, 0, 1.2) +
        0.26 * clamp(strengthRatio * 0.72, 0, 1.1) +
        0.24 * proximity +
        0.14 * predatorPursuingOwnRatio +
        0.12 * overtimeProgress +
        noProtectorPenalty,
      0,
      1,
    );
  }

  // Prey elimination potential against our predator [0, 1]
  const preyProximityToPred =
    preyCount > 0 && predCount > 0
      ? clamp(1 - distPreyToPred / 32, 0, 1)
      : 0;
  const preyAvgQuality = preyCount > 0 ? preySpeedAggSum / preyCount : 0;
  const preyElimPotential =
    preyCount > 0 && predCount > 0
      ? clamp(
          0.42 * preyProximityToPred +
            0.33 * preyAvgQuality +
            0.25 * (preyAvgStamina / 100),
          0,
          1,
        )
      : 0;

  // Dynamic Prey Preservation Value [0, 1]
  // Modest when prey is abundant (7-11), rising sharply when prey declines while predators remain strong.
  let preyPreservation = 0;
  if (predCount > 0 && preyCount > 0 && ownCount > 0) {
    const predPresence = clamp(predCount / 7, 0.18, 1.0);
    const preyScarcity =
      preyCount === 1
        ? 1.0
        : preyCount === 2
          ? 0.9
          : preyCount === 3
            ? 0.74
            : preyCount === 4
              ? 0.54
              : preyCount === 5
                ? 0.36
                : clamp(0.28 - (preyCount - 6) * 0.045, 0.06, 0.28);
    const ownVulnerability = clamp(
      (predStrength - ownStrength * 0.72) / Math.max(1.5, ownStrength) +
        (1 - ownAvgStamina / 100) * 0.25,
      0,
      1,
    );
    const intelFactor =
      0.72 +
      ((coach.personality.strategicIntelligence * 0.4 +
        coach.personality.patience * 0.35 +
        coach.personality.foresight * 0.25) /
        100) *
        0.48;

    // Suppress preservation if prey is abundant & snowballing while predators are weak
    const abundanceDamp =
      preyCount >= 7 ? 0.58 : preyCount >= ownCount + 3 && predCount <= 3 ? 0.48 : 1.0;

    // Critical protector awareness when only 1-2 prey remain against >= 3 predators (fades in deep overtime)
    const crisisFloor = preyCount <= 2 && predCount >= 3 ? 0.56 : 0;
    const rawPreservation =
      (0.3 * predPresence +
        0.34 * preyScarcity +
        0.2 * preyElimPotential +
        0.16 * ownVulnerability) *
        intelFactor *
        abundanceDamp +
      coach.learning.preyPreservationBias;

    const urgencyDamped = rawPreservation * (1 - urgency * 0.62);
    preyPreservation = clamp(
      Math.max(crisisFloor * (1 - overtimeProgress * 0.78), urgencyDamped),
      0,
      1,
    );
  }

  return {
    faction,
    preyFaction,
    predFaction,
    ownCount,
    predCount,
    preyCount,
    ownStrength,
    predStrength,
    preyStrength,
    ownAvgStamina,
    predAvgStamina,
    preyAvgStamina,
    ownCentroid,
    predCentroid,
    preyCentroid,
    distOwnToPred,
    distOwnToPrey,
    distPreyToPred,
    predatorPursuingOwnRatio,
    preyEscapeClearance,
    preyElimPotential,
    predatorThreat,
    preyPreservation,
    urgency,
    remainingTime,
    overtimeActive,
    overtimeProgress,
    pointsBehindLeader,
  };
}

function determineStrategicPhase(
  model: FactionWorldModel,
  coach: CoachState,
  prevPhase: StrategicPhaseId,
  clock: number,
): StrategicPhaseId {
  // Exact terminal-state phases (highest priority, immediate transition)
  if (model.predCount === 0 && model.preyCount > 0) {
    return 'EXECUTION';
  }
  if (model.preyCount === 0 && model.predCount > 0) {
    return 'DESPERATE_SURVIVAL';
  }
  if (model.ownCount === 0) {
    return prevPhase;
  }

  // Opening assessment window
  if (
    clock < 6.0 &&
    model.ownCount >= 9 &&
    model.predCount >= 9 &&
    model.preyCount >= 9
  ) {
    return 'OPENING';
  }

  // Protector crisis: prey is critically low while multiple predators still threaten us
  const crisisEnter = model.preyCount <= 3 && model.predCount >= 2 && model.preyPreservation >= 0.44;
  const crisisStay =
    prevPhase === 'PROTECTOR_CRISIS' &&
    model.preyCount <= 4 &&
    model.predCount >= 2 &&
    model.preyPreservation >= 0.36;
  if (crisisEnter || crisisStay) {
    return 'PROTECTOR_CRISIS';
  }

  // Betrayal window: predators are almost eliminated (1-2 left) while prey still exists
  const betrayalThreshold =
    coach.personality.riskTolerance + coach.learning.betrayalTimingBias * 100 >= 76
      ? 3
      : 2;
  const betrayalEnter =
    model.predCount <= betrayalThreshold &&
    model.predCount >= 1 &&
    model.preyCount >= Math.max(2, model.predCount);
  const betrayalStay =
    prevPhase === 'BETRAYAL_WINDOW' &&
    model.predCount <= betrayalThreshold &&
    model.predCount >= 1 &&
    model.preyCount >= 1;
  if (betrayalEnter || betrayalStay) {
    return 'BETRAYAL_WINDOW';
  }

  return 'INDIRECT_WARFARE';
}

function buildObjectiveText(
  doctrine: StrategicDoctrineId,
  faction: FactionId,
  model: FactionWorldModel,
): string {
  const preyName = FACTIONS[model.preyFaction].name;
  const predName = FACTIONS[model.predFaction].name;
  switch (doctrine) {
    case 'sandwich':
      return `Drive ${preyName} into ${predName} (${model.predCount} active)`;
    case 'living_shield':
      return `Keep ${preyName} between ${FACTIONS[faction].shortCode} and ${predName}`;
    case 'bait':
      return `Lure ${predName} pursuers into ${preyName} intercept zone`;
    case 'protected_prey':
      return `Preserve ${model.preyCount} surviving ${preyName} vs ${model.predCount} ${predName}`;
    case 'let_them_fight':
      return `Conserve stamina while ${preyName} & ${predName} clash`;
    case 'betrayal':
      return `Stage ambush on ${preyName} (${model.predCount} ${predName} left)`;
    case 'scattered_survival':
      return `Disperse & evade ${model.predCount} ${predName} hunters`;
    case 'total_execution':
      return `${predName} eliminated — sweep remaining ${model.preyCount} ${preyName}`;
  }
}

function buildTacticalArrows(
  faction: FactionId,
  doctrine: StrategicDoctrineId,
  model: FactionWorldModel,
  baitRunner: LiveAthleteState | null,
): TacticalArrowData[] {
  const arrows: TacticalArrowData[] = [];
  if (model.ownCount === 0) return arrows;

  const clampPt = (x: number, z: number) =>
    closestPointInHexagon(x, z, HEX_CIRCUMRADIUS, 2.2);

  if (doctrine === 'total_execution' && model.preyCount > 0) {
    arrows.push({
      faction,
      kind: 'execute',
      fromX: model.ownCentroid.x,
      fromZ: model.ownCentroid.z,
      toX: model.preyCentroid.x,
      toZ: model.preyCentroid.z,
      label: 'EXECUTE',
    });
  } else if (doctrine === 'scattered_survival' && model.predCount > 0) {
    const dx = model.ownCentroid.x - model.predCentroid.x;
    const dz = model.ownCentroid.z - model.predCentroid.z;
    const len = Math.hypot(dx, dz) || 1;
    const dest = clampPt(
      model.ownCentroid.x + (dx / len) * 11,
      model.ownCentroid.z + (dz / len) * 11,
    );
    arrows.push({
      faction,
      kind: 'retreat',
      fromX: model.ownCentroid.x,
      fromZ: model.ownCentroid.z,
      toX: dest.x,
      toZ: dest.z,
      label: 'SCATTER',
    });
  } else if (doctrine === 'sandwich' && model.preyCount > 0 && model.predCount > 0) {
    // Own -> behind prey -> drive toward predator
    const dx = model.preyCentroid.x - model.predCentroid.x;
    const dz = model.preyCentroid.z - model.predCentroid.z;
    const len = Math.hypot(dx, dz) || 1;
    const driveFrom = clampPt(
      model.preyCentroid.x + (dx / len) * 5.2,
      model.preyCentroid.z + (dz / len) * 5.2,
    );
    arrows.push({
      faction,
      kind: 'pressure',
      fromX: driveFrom.x,
      fromZ: driveFrom.z,
      toX: model.predCentroid.x,
      toZ: model.predCentroid.z,
      label: 'SANDWICH',
    });
  } else if (doctrine === 'living_shield' && model.preyCount > 0 && model.predCount > 0) {
    const dx = model.preyCentroid.x - model.predCentroid.x;
    const dz = model.preyCentroid.z - model.predCentroid.z;
    const len = Math.hypot(dx, dz) || 1;
    const shelter = clampPt(
      model.preyCentroid.x + (dx / len) * 7.8,
      model.preyCentroid.z + (dz / len) * 7.8,
    );
    arrows.push({
      faction,
      kind: 'shield',
      fromX: model.ownCentroid.x,
      fromZ: model.ownCentroid.z,
      toX: shelter.x,
      toZ: shelter.z,
      label: 'SHIELD',
    });
  } else if (doctrine === 'bait' && model.preyCount > 0 && model.predCount > 0) {
    const fromX = baitRunner ? baitRunner.x : model.ownCentroid.x;
    const fromZ = baitRunner ? baitRunner.z : model.ownCentroid.z;
    arrows.push({
      faction,
      kind: 'bait',
      fromX,
      fromZ,
      toX: model.preyCentroid.x,
      toZ: model.preyCentroid.z,
      label: 'BAIT',
    });
  } else if (doctrine === 'betrayal' && model.preyCount > 0) {
    arrows.push({
      faction,
      kind: 'flank',
      fromX: model.ownCentroid.x,
      fromZ: model.ownCentroid.z,
      toX: model.preyCentroid.x,
      toZ: model.preyCentroid.z,
      label: 'BETRAYAL',
    });
  } else if (
    (doctrine === 'let_them_fight' || doctrine === 'protected_prey') &&
    model.predCount > 0
  ) {
    const midX =
      model.preyCount > 0
        ? (model.predCentroid.x + model.preyCentroid.x) * 0.5
        : model.predCentroid.x;
    const midZ =
      model.preyCount > 0
        ? (model.predCentroid.z + model.preyCentroid.z) * 0.5
        : model.predCentroid.z;
    const dx = model.ownCentroid.x - midX;
    const dz = model.ownCentroid.z - midZ;
    const len = Math.hypot(dx, dz) || 1;
    const dest = clampPt(
      model.ownCentroid.x + (dx / len) * 8.5,
      model.ownCentroid.z + (dz / len) * 8.5,
    );
    arrows.push({
      faction,
      kind: 'retreat',
      fromX: model.ownCentroid.x,
      fromZ: model.ownCentroid.z,
      toX: dest.x,
      toZ: dest.z,
      label: doctrine === 'protected_prey' ? 'HOLD FIRE' : 'CONSERVE',
    });
  }

  return arrows;
}

/**
 * Dynamically assigns tactical roles to all alive athletes of a faction based on
 * the active doctrine, formation, athlete attributes, stamina, and positioning.
 * Purely deterministic and array-order independent.
 */
export function assignAthleteRoles(
  faction: FactionId,
  doctrine: StrategicDoctrineId,
  formation: CoachTacticId,
  aliveOwn: readonly LiveAthleteState[],
  profileMap: ReadonlyMap<string, AthleteProfile>,
): { roles: Map<string, AthleteTacticalRole>; baitRunnerIds: string[] } {
  const roles = new Map<string, AthleteTacticalRole>();
  const baitRunnerIds: string[] = [];
  if (aliveOwn.length === 0) return { roles, baitRunnerIds };

  // Canonical ID-sorted ranking helpers
  const scored = aliveOwn.map((ath) => {
    const p = profileMap.get(ath.id);
    const speed = p ? p.attributes.speed : 80;
    const agility = p ? p.attributes.agility : 80;
    const aggression = p ? p.attributes.aggression : 80;
    const tactics = p ? p.attributes.tactics : 80;
    const staminaAttr = p ? p.attributes.stamina : 80;
    const clutch = p ? p.attributes.clutch : 80;
    return {
      ath,
      speedScore: speed * 0.55 + agility * 0.45 + ath.stamina * 0.15,
      anchorScore: staminaAttr * 0.45 + tactics * 0.35 + clutch * 0.2,
      flankScore: tactics * 0.5 + agility * 0.35 + speed * 0.15,
      huntScore: aggression * 0.48 + speed * 0.34 + clutch * 0.18,
    };
  });

  if (doctrine === 'total_execution') {
    const byHunt = [...scored].sort(
      (a, b) => b.huntScore - a.huntScore || a.ath.id.localeCompare(b.ath.id),
    );
    byHunt.forEach((item, idx) => {
      if (idx < Math.ceil(byHunt.length * 0.5)) {
        roles.set(item.ath.id, 'endgame_finisher');
      } else if (idx % 2 === 0) {
        roles.set(item.ath.id, 'interceptor');
      } else {
        roles.set(item.ath.id, 'flanker');
      }
    });
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'scattered_survival') {
    for (const item of scored) {
      roles.set(item.ath.id, 'escape_runner');
    }
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'bait') {
    const bySpeed = [...scored].sort(
      (a, b) => b.speedScore - a.speedScore || a.ath.id.localeCompare(b.ath.id),
    );
    const baitCount = Math.min(2, Math.max(1, Math.floor(bySpeed.length / 4)));
    bySpeed.forEach((item, idx) => {
      if (idx < baitCount) {
        roles.set(item.ath.id, 'bait_runner');
        baitRunnerIds.push(item.ath.id);
      } else if (idx < baitCount + 3) {
        roles.set(item.ath.id, 'flanker');
      } else if (item.ath.stamina < 42) {
        roles.set(item.ath.id, 'escape_runner');
      } else {
        roles.set(item.ath.id, 'formation_anchor');
      }
    });
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'sandwich') {
    const byHunt = [...scored].sort(
      (a, b) => b.huntScore - a.huntScore || a.ath.id.localeCompare(b.ath.id),
    );
    const bySpeed = [...scored].sort(
      (a, b) => b.speedScore - a.speedScore || a.ath.id.localeCompare(b.ath.id),
    );
    const secondaryBaitId =
      bySpeed.length >= 5 ? bySpeed[0].ath.id : null;
    if (secondaryBaitId) {
      roles.set(secondaryBaitId, 'bait_runner');
      baitRunnerIds.push(secondaryBaitId);
    }
    let pressureAssigned = 0;
    for (const item of byHunt) {
      if (roles.has(item.ath.id)) continue;
      if (pressureAssigned < Math.ceil(byHunt.length * 0.45)) {
        roles.set(item.ath.id, 'pressure_runner');
        pressureAssigned += 1;
      } else if (item.flankScore > item.anchorScore) {
        roles.set(item.ath.id, 'flanker');
      } else {
        roles.set(item.ath.id, 'interceptor');
      }
    }
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'living_shield') {
    const byAnchor = [...scored].sort(
      (a, b) => b.anchorScore - a.anchorScore || a.ath.id.localeCompare(b.ath.id),
    );
    byAnchor.forEach((item, idx) => {
      if (idx < Math.ceil(byAnchor.length * 0.55)) {
        roles.set(item.ath.id, 'formation_anchor');
      } else if (idx < Math.ceil(byAnchor.length * 0.8)) {
        roles.set(item.ath.id, 'flanker');
      } else {
        roles.set(item.ath.id, 'escape_runner');
      }
    });
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'protected_prey') {
    for (const item of scored) {
      if (item.ath.stamina < 48) {
        roles.set(item.ath.id, 'escape_runner');
      } else if (item.anchorScore >= item.flankScore) {
        roles.set(item.ath.id, 'formation_anchor');
      } else {
        roles.set(item.ath.id, 'interceptor');
      }
    }
    return { roles, baitRunnerIds };
  }

  if (doctrine === 'let_them_fight') {
    for (const item of scored) {
      if (item.ath.stamina < 72) {
        roles.set(item.ath.id, 'escape_runner');
      } else {
        roles.set(item.ath.id, 'formation_anchor');
      }
    }
    return { roles, baitRunnerIds };
  }

  // betrayal: stage interceptors + hunters + flankers around prey
  const byHunt = [...scored].sort(
    (a, b) => b.huntScore - a.huntScore || a.ath.id.localeCompare(b.ath.id),
  );
  byHunt.forEach((item, idx) => {
    if (idx < Math.ceil(byHunt.length * 0.4)) {
      roles.set(item.ath.id, 'interceptor');
    } else if (formation === 'wing_flank' || idx % 2 === 1) {
      roles.set(item.ath.id, 'flanker');
    } else {
      roles.set(item.ath.id, 'hunter');
    }
  });
  return { roles, baitRunnerIds };
}

/**
 * Evaluates a coach's real-time strategic phase, doctrine, optional formation adjustment,
 * and athlete tactical roles using hysteresis and cooldowns to prevent rapid oscillation.
 */
export function evaluateCoachStrategy(
  coach: CoachState,
  runtime: CoachRuntimeState,
  canonicalAthletes: readonly LiveAthleteState[],
  profileMap: ReadonlyMap<string, AthleteProfile>,
  clock: number,
  maxMatchSeconds: number,
  overtimeActive: boolean,
  overtimeProgress: number,
  timeSinceLastElim: number,
  seed: number,
  tickCount: number,
  standings?: Record<FactionId, FactionStanding>,
  opposingPredatorDoctrine?: StrategicDoctrineId,
): StrategyEvaluationResult {
  const faction = coach.faction;
  const model = buildFactionWorldModel(
    faction,
    coach,
    canonicalAthletes,
    profileMap,
    clock,
    maxMatchSeconds,
    overtimeActive,
    overtimeProgress,
    timeSinceLastElim,
    standings,
  );

  const previousPhase = runtime.phase;
  const previousDoctrine = runtime.doctrine;
  const previousFormation = runtime.formation;

  const nextPhase = determineStrategicPhase(model, coach, previousPhase, clock);
  const p = coach.personality;
  const l = coach.learning;

  // Score all 8 doctrines deterministically using actual world model + coach personality + learning
  const scores: Record<StrategicDoctrineId, number> = {
    sandwich: 0,
    living_shield: 0,
    bait: 0,
    protected_prey: 0,
    let_them_fight: 0,
    betrayal: 0,
    scattered_survival: -10,
    total_execution: -10,
  };

  if (nextPhase === 'EXECUTION') {
    scores.total_execution = 10;
  } else if (nextPhase === 'DESPERATE_SURVIVAL') {
    scores.scattered_survival = 10;
  } else {
    const oppKey = (d: StrategicDoctrineId) =>
      opposingPredatorDoctrine ? `${opposingPredatorDoctrine}:${d}` : '';
    const oppBias = (d: StrategicDoctrineId) =>
      opposingPredatorDoctrine ? (l.vsOpponentDoctrineBias[oppKey(d)] ?? 0) : 0;

    // 1. SANDWICH: strong when prey & predators are within herding range and urgency is rising
    scores.sandwich =
      0.52 +
      (1 - clamp(model.distPreyToPred / 34, 0, 1)) * 0.28 +
      model.urgency * 0.34 +
      (p.strategicIntelligence / 100) * 0.2 +
      (p.deception / 100) * 0.14 +
      (nextPhase === 'INDIRECT_WARFARE' ? 0.14 : 0) +
      (nextPhase === 'PROTECTOR_CRISIS' ? -0.18 : 0) +
      l.doctrinePreference.sandwich +
      oppBias('sandwich');

    // 2. LIVING SHIELD: strong when predators threaten us and prey can act as physical barrier
    scores.living_shield =
      0.46 +
      model.predatorThreat * 0.34 +
      model.preyPreservation * 0.24 +
      (p.discipline / 100) * 0.22 +
      (p.patience / 100) * 0.14 +
      (nextPhase === 'PROTECTOR_CRISIS' ? 0.18 : 0) -
      model.urgency * 0.12 +
      l.doctrinePreference.living_shield +
      oppBias('living_shield');

    // 3. BAIT: strong when predators actively pursue us and we have stamina/deception to drag them to prey
    scores.bait =
      0.44 +
      model.predatorPursuingOwnRatio * 0.32 +
      (model.ownAvgStamina / 100) * 0.2 +
      (p.deception / 100) * 0.24 +
      (p.riskTolerance / 100) * 0.16 +
      model.urgency * 0.18 +
      (nextPhase === 'INDIRECT_WARFARE' ? 0.12 : 0) +
      l.doctrinePreference.bait +
      oppBias('bait');

    // 4. PROTECTED PREY: spikes during Protector Crisis or high prey preservation value
    scores.protected_prey =
      0.24 +
      model.preyPreservation * 0.68 +
      (model.preyCount <= 2 && model.predCount >= 2 ? 0.38 : 0) +
      (p.patience / 100) * 0.18 +
      (p.foresight / 100) * 0.18 +
      (nextPhase === 'PROTECTOR_CRISIS' ? 0.28 : 0) -
      model.urgency * 0.32 +
      l.doctrinePreference.protected_prey +
      oppBias('protected_prey');

    // 5. LET THEM FIGHT: strong when prey & predators are already close/clashing or our stamina is low
    const clashActive = clamp(1 - model.distPreyToPred / 24, 0, 1);
    scores.let_them_fight =
      0.44 +
      clashActive * 0.36 +
      (1 - model.ownAvgStamina / 100) * 0.32 +
      (p.patience / 100) * 0.22 +
      (p.emotionalControl / 100) * 0.14 +
      (nextPhase === 'OPENING' ? 0.14 : 0) -
      model.urgency * 0.58 -
      (model.overtimeActive ? 0.38 : 0) +
      l.doctrinePreference.let_them_fight +
      oppBias('let_them_fight');

    // 6. BETRAYAL: strong in Betrayal Window (predators almost gone) or high-urgency aggressive strike
    scores.betrayal =
      0.16 +
      (nextPhase === 'BETRAYAL_WINDOW' ? 0.78 : 0) +
      (model.predCount <= 2 ? 0.32 : -0.22) +
      model.urgency * 0.42 +
      (p.riskTolerance / 100) * 0.2 +
      (p.foresight / 100) * 0.12 +
      l.betrayalTimingBias +
      l.doctrinePreference.betrayal +
      oppBias('betrayal');
  }

  // Choose highest-scoring doctrine with deterministic faction-neutral tie-breaking
  let bestDoctrine: StrategicDoctrineId = previousDoctrine;
  let bestScore = -Infinity;
  for (const d of DOCTRINE_LIST) {
    const s = scores[d];
    const tieBetter =
      Math.abs(s - bestScore) <= 1e-9 &&
      hashSeed(seed, tickCount, 'doc_tie', d) <
        hashSeed(seed, tickCount, 'doc_tie', bestDoctrine);
    if (s > bestScore + 1e-9 || tieBetter) {
      bestScore = s;
      bestDoctrine = d;
    }
  }

  const isEmergencyPhase =
    nextPhase === 'EXECUTION' ||
    nextPhase === 'DESPERATE_SURVIVAL' ||
    previousPhase === 'EXECUTION' ||
    previousPhase === 'DESPERATE_SURVIVAL';

  // Hysteresis & decision cooldown prevent rapid oscillation between doctrines
  const reactionCooldown = 3.2 - (p.adaptability / 100) * 1.4; // ~1.8s - 2.6s
  const hysteresisMargin = 0.13 - (p.adaptability / 100) * 0.04;
  const elapsedSinceSwitch = clock - runtime.lastDoctrineSwitchTime;
  const currentScore = scores[previousDoctrine] ?? -10;

  let chosenDoctrine = previousDoctrine;
  if (isEmergencyPhase) {
    chosenDoctrine = bestDoctrine;
  } else if (
    bestDoctrine !== previousDoctrine &&
    elapsedSinceSwitch >= reactionCooldown &&
    (bestScore > currentScore + hysteresisMargin ||
      (nextPhase === 'PROTECTOR_CRISIS' && previousPhase !== 'PROTECTOR_CRISIS') ||
      (nextPhase === 'BETRAYAL_WINDOW' && previousPhase !== 'BETRAYAL_WINDOW'))
  ) {
    chosenDoctrine = bestDoctrine;
  }

  const changedDoctrine = chosenDoctrine !== previousDoctrine;
  const changedPhase = nextPhase !== previousPhase;
  if (changedDoctrine) {
    runtime.lastDoctrineSwitchTime = clock;
  }

  // Optional mid-match formation shift on major phase transitions (longer 9s cooldown)
  let chosenFormation = previousFormation;
  const formationCooldown = 10.5 - (p.adaptability / 100) * 2.5;
  if (clock - runtime.lastFormationSwitchTime >= formationCooldown) {
    if (nextPhase === 'DESPERATE_SURVIVAL' && previousFormation !== 'evasive_kite') {
      chosenFormation = 'evasive_kite';
    } else if (
      nextPhase === 'EXECUTION' &&
      previousFormation !== 'blitz_rush' &&
      previousFormation !== 'wing_flank'
    ) {
      chosenFormation = p.riskTolerance >= 70 ? 'blitz_rush' : 'wing_flank';
    } else if (
      nextPhase === 'PROTECTOR_CRISIS' &&
      previousFormation === 'blitz_rush'
    ) {
      chosenFormation = p.discipline >= 80 ? 'phalanx_shield' : 'evasive_kite';
    }
  }
  const changedFormation = chosenFormation !== previousFormation;
  if (changedFormation) {
    runtime.lastFormationSwitchTime = clock;
  }

  // Assign tactical roles to all alive athletes of this faction
  const aliveOwn = canonicalAthletes.filter(
    (a) => a.alive && a.faction === faction,
  );
  const { roles, baitRunnerIds } = assignAthleteRoles(
    faction,
    chosenDoctrine,
    chosenFormation,
    aliveOwn,
    profileMap,
  );

  const primaryBaitRunner =
    baitRunnerIds.length > 0
      ? (aliveOwn.find((a) => a.id === baitRunnerIds[0]) ?? null)
      : null;

  const objective = buildObjectiveText(chosenDoctrine, faction, model);
  let lastInstruction = runtime.lastInstruction;
  if (changedDoctrine) {
    lastInstruction = `${DOCTRINE_PROFILES[previousDoctrine].label} -> ${DOCTRINE_PROFILES[chosenDoctrine].label} (${Math.round(clock)}s)`;
  } else if (changedFormation) {
    lastInstruction = `Formation shift to ${TACTIC_PROFILES[chosenFormation].label} (${Math.round(clock)}s)`;
  }

  // Detect authentic strategic events for live commentary
  const executionTriggered =
    changedDoctrine && chosenDoctrine === 'total_execution';
  const desperateTriggered =
    changedDoctrine && chosenDoctrine === 'scattered_survival';
  const betrayalTriggered =
    changedDoctrine && chosenDoctrine === 'betrayal';
  const restraintTriggered =
    (chosenDoctrine === 'protected_prey' || chosenDoctrine === 'living_shield') &&
    model.preyPreservation >= 0.62 &&
    model.predCount >= 2 &&
    model.preyCount >= 1 &&
    clock - runtime.lastRestraintEventTime >= 11.0;
  if (restraintTriggered) {
    runtime.lastRestraintEventTime = clock;
  }

  runtime.phase = nextPhase;
  runtime.doctrine = chosenDoctrine;
  runtime.formation = chosenFormation;
  runtime.objective = objective;
  runtime.lastInstruction = lastInstruction;
  runtime.predatorThreat = model.predatorThreat;
  runtime.preyPreservation = model.preyPreservation;
  runtime.urgency = model.urgency;
  runtime.rolesByAthleteId = roles;
  runtime.baitRunnerIds = baitRunnerIds;
  runtime.arrows = buildTacticalArrows(
    faction,
    chosenDoctrine,
    model,
    primaryBaitRunner,
  );

  return {
    changedDoctrine,
    previousDoctrine,
    changedPhase,
    previousPhase,
    changedFormation,
    previousFormation,
    restraintTriggered,
    betrayalTriggered,
    desperateTriggered,
    executionTriggered,
    model,
  };
}

export function buildFactionStrategicSnapshot(
  runtime: CoachRuntimeState,
): FactionStrategicSnapshot {
  const roleCounts: Partial<Record<AthleteTacticalRole, number>> = {};
  for (const role of runtime.rolesByAthleteId.values()) {
    roleCounts[role] = (roleCounts[role] ?? 0) + 1;
  }
  return {
    faction: runtime.faction,
    formation: runtime.formation,
    formationLabel: TACTIC_PROFILES[runtime.formation].label,
    doctrine: runtime.doctrine,
    doctrineLabel: DOCTRINE_PROFILES[runtime.doctrine].label,
    phase: runtime.phase,
    predatorThreat: Number(runtime.predatorThreat.toFixed(2)),
    preyPreservation: Number(runtime.preyPreservation.toFixed(2)),
    urgency: Number(runtime.urgency.toFixed(2)),
    objective: runtime.objective,
    lastInstruction: runtime.lastInstruction,
    lastDoctrineSwitchTime: Number(runtime.lastDoctrineSwitchTime.toFixed(1)),
    roleCounts,
    arrows: runtime.arrows.map((a) => ({ ...a })),
  };
}

/**
 * Deterministic, bounded post-match coach learning & pre-match planning.
 * Evaluates premature prey wipeouts, facilitated predator eliminations,
 * successful baits/escapes, failed formation changes, per-doctrine losses,
 * betrayal timing, and opponent coach matchup effectiveness.
 */
export function adaptCoachAfterMatch(
  rawCoach: CoachState,
  archive: MatchArchiveRecord,
  standings: Record<FactionId, FactionStanding>,
  allCoaches?: Record<FactionId, CoachState>,
): CoachState {
  const coach = normalizeCoachState(rawCoach);
  const faction = coach.faction;
  const prey = FACTIONS[faction].prey;
  const predator = FACTIONS[faction].predator;

  const won = !archive.isDraw && archive.winner === faction;
  const drew = archive.isDraw && archive.tiedFactions.includes(faction);
  const eliminations = archive.eliminationsByFaction[faction];
  const survivors = archive.finalCounts[faction];
  const telemetry = archive.strategicTelemetry;

  const primaryDoctrine: StrategicDoctrineId =
    telemetry?.primaryDoctrine[faction] ??
    archive.doctrinesUsed?.[faction] ??
    coach.currentDoctrine;
  const prematureWipe =
    telemetry?.prematurePreyWipeouts.includes(faction) ?? false;
  const facilitatedPredWipe =
    telemetry?.predatorWipeFacilitated.includes(faction) ?? false;
  const baits = telemetry?.successfulBaits[faction] ?? 0;
  const escapes = telemetry?.successfulEscapes[faction] ?? 0;
  const failedFormChanges = telemetry?.failedFormationChanges[faction] ?? 0;
  const betrayalScore = telemetry?.betrayalTimingScore[faction] ?? 0;
  const lossesByDoc = telemetry?.doctrineLosses[faction];
  const predPrimaryDoc =
    telemetry?.primaryDoctrine[predator] ??
    allCoaches?.[predator]?.currentDoctrine;

  const updatedHistory = [
    {
      matchId: archive.id,
      won,
      drew,
      eliminations,
      survivors,
      duration: archive.durationSeconds,
      doctrineUsed: primaryDoctrine,
      prematurePreyWipeout: prematureWipe,
    },
    ...coach.recentResults,
  ].slice(0, 6);

  // Clone learning state for bounded, deterministic updates
  const p = coach.personality;
  const lr = 0.025 + (p.learningAbility / 100) * 0.04; // 0.04 - 0.065 bounded step
  const baselineDocPrefs = createBaselineDoctrinePreferences(p);

  const nextDocPref: Record<StrategicDoctrineId, number> = {
    ...coach.learning.doctrinePreference,
  };
  const nextFormPref: Record<CoachTacticId, number> = {
    ...coach.learning.formationPreference,
  };
  const nextUsage: Record<StrategicDoctrineId, number> = {
    ...coach.learning.doctrineUsageCount,
  };
  const nextDocWins: Record<StrategicDoctrineId, number> = {
    ...coach.learning.doctrineWinCount,
  };
  const nextVsOpp: Record<string, number> = {
    ...coach.learning.vsOpponentDoctrineBias,
  };

  nextUsage[primaryDoctrine] = (nextUsage[primaryDoctrine] ?? 0) + 1;
  if (won) {
    nextDocWins[primaryDoctrine] = (nextDocWins[primaryDoctrine] ?? 0) + 1;
  }

  // 1. Outcome reinforcement for primary doctrine & opening formation
  const outcomeSignal = won ? 1.0 : drew ? 0.15 : -0.65;
  nextDocPref[primaryDoctrine] = clamp(
    nextDocPref[primaryDoctrine] + outcomeSignal * lr,
    -0.42,
    0.42,
  );
  const usedFormation = archive.tacticsUsed[faction] ?? coach.currentTactic;
  nextFormPref[usedFormation] = clamp(
    nextFormPref[usedFormation] + outcomeSignal * lr * 0.85,
    -0.32,
    0.32,
  );

  // 2. Premature prey elimination penalty -> reinforce prey preservation & indirect doctrines
  let nextPreyBias = coach.learning.preyPreservationBias;
  if (prematureWipe) {
    nextPreyBias = clamp(nextPreyBias + lr * 1.15, -0.25, 0.25);
    nextDocPref.protected_prey = clamp(nextDocPref.protected_prey + lr * 0.75, -0.42, 0.42);
    nextDocPref.living_shield = clamp(nextDocPref.living_shield + lr * 0.55, -0.42, 0.42);
    nextDocPref.sandwich = clamp(nextDocPref.sandwich + lr * 0.4, -0.42, 0.42);
    nextFormPref.blitz_rush = clamp(nextFormPref.blitz_rush - lr * 0.6, -0.32, 0.32);
  } else if (!won && archive.winner === prey) {
    // Prey won the match -> coach was slightly too passive toward prey
    nextPreyBias = clamp(nextPreyBias - lr * 0.6, -0.25, 0.25);
  }

  // 3. Facilitated predator wipeout reward
  if (facilitatedPredWipe) {
    nextDocPref[primaryDoctrine] = clamp(
      nextDocPref[primaryDoctrine] + lr * 0.65,
      -0.42,
      0.42,
    );
  }

  // 4. Successful baits & escapes reinforcement
  if (baits > 0) {
    nextDocPref.bait = clamp(nextDocPref.bait + lr * 0.55 * Math.min(2, baits), -0.42, 0.42);
  }
  if (escapes > 0) {
    nextFormPref.evasive_kite = clamp(
      nextFormPref.evasive_kite + lr * 0.35 * Math.min(2, escapes),
      -0.32,
      0.32,
    );
  }

  // 5. Per-doctrine athlete loss penalties & failed formation shift penalty
  if (lossesByDoc) {
    for (const d of DOCTRINE_LIST) {
      if (d === 'scattered_survival' || d === 'total_execution') continue;
      const losses = lossesByDoc[d] ?? 0;
      if (losses >= 4) {
        nextDocPref[d] = clamp(nextDocPref[d] - lr * 0.32 * (losses - 3), -0.42, 0.42);
      }
    }
  }
  if (failedFormChanges > 0) {
    nextFormPref[usedFormation] = clamp(
      nextFormPref[usedFormation] - lr * 0.35 * failedFormChanges,
      -0.32,
      0.32,
    );
  }

  // 6. Betrayal timing adjustment
  let nextBetrayalBias = coach.learning.betrayalTimingBias;
  if (Math.abs(betrayalScore) > 0.01) {
    nextBetrayalBias = clamp(
      nextBetrayalBias + betrayalScore * lr * 0.7,
      -0.25,
      0.25,
    );
    nextDocPref.betrayal = clamp(
      nextDocPref.betrayal + betrayalScore * lr * 0.5,
      -0.42,
      0.42,
    );
  }

  // 7. Opponent-coach matchup learning (bounded)
  if (predPrimaryDoc) {
    const mKey = `${predPrimaryDoc}:${primaryDoctrine}`;
    const prevVal = nextVsOpp[mKey] ?? 0;
    nextVsOpp[mKey] = clamp(prevVal + outcomeSignal * lr * 0.65, -0.24, 0.24);
  }

  // 8. Gentle personality-anchor regularization (prevents all coaches collapsing into clones!)
  for (const d of DOCTRINE_LIST) {
    if (d === 'scattered_survival' || d === 'total_execution') continue;
    nextDocPref[d] = clamp(
      nextDocPref[d] + (baselineDocPrefs[d] - nextDocPref[d]) * 0.035,
      -0.42,
      0.42,
    );
  }

  // Select next fixture's opening formation & opening strategic doctrine
  const candidateOpenDoctrines: StrategicDoctrineId[] = [
    'sandwich',
    'living_shield',
    'bait',
    'protected_prey',
    'let_them_fight',
  ];

  let nextDoctrine: StrategicDoctrineId = coach.currentDoctrine;
  let bestDocScore = -Infinity;
  for (const d of candidateOpenDoctrines) {
    const oppMod = predPrimaryDoc ? (nextVsOpp[`${predPrimaryDoc}:${d}`] ?? 0) : 0;
    const score =
      nextDocPref[d] +
      baselineDocPrefs[d] * 0.65 +
      oppMod +
      (d === coach.currentDoctrine && won ? 0.08 : 0) +
      (d === 'protected_prey' && prematureWipe ? 0.12 : 0);
    const tieBetter =
      Math.abs(score - bestDocScore) <= 1e-9 &&
      hashSeed(archive.seed, 'next_doc', faction, d) <
        hashSeed(archive.seed, 'next_doc', faction, nextDoctrine);
    if (score > bestDocScore + 1e-9 || tieBetter) {
      bestDocScore = score;
      nextDoctrine = d;
    }
  }

  // Select next opening formation cleanly paired with doctrine + standings + learned preference
  const predatorWon = !archive.isDraw && archive.winner === predator;
  const preyWon = !archive.isDraw && archive.winner === prey;
  const myStanding = standings[faction];

  const formScores: Record<CoachTacticId, number> = {
    blitz_rush:
      nextFormPref.blitz_rush +
      (p.riskTolerance / 100) * 0.22 +
      (preyWon ? 0.16 : 0) -
      (prematureWipe ? 0.2 : 0),
    phalanx_shield:
      nextFormPref.phalanx_shield +
      (p.discipline / 100) * 0.24 +
      (nextDoctrine === 'living_shield' ? 0.18 : 0) +
      (prematureWipe ? 0.1 : 0),
    wing_flank:
      nextFormPref.wing_flank +
      (p.deception / 100) * 0.22 +
      (nextDoctrine === 'sandwich' ? 0.18 : 0),
    evasive_kite:
      nextFormPref.evasive_kite +
      (p.patience / 100) * 0.2 +
      (nextDoctrine === 'bait' || nextDoctrine === 'let_them_fight' ? 0.16 : 0) +
      (predatorWon ? 0.16 : 0),
    balanced_press:
      nextFormPref.balanced_press +
      (p.strategicIntelligence / 100) * 0.2 +
      (nextDoctrine === 'protected_prey' ? 0.16 : 0),
  };

  if (won && myStanding.winStreak >= 1) {
    formScores[coach.currentTactic] += 0.1;
  }

  let nextFormation: CoachTacticId = coach.currentTactic;
  let bestFormScore = -Infinity;
  for (const fId of FORMATION_LIST) {
    const s = formScores[fId];
    const tieBetter =
      Math.abs(s - bestFormScore) <= 1e-9 &&
      hashSeed(archive.seed, 'next_form', faction, fId) <
        hashSeed(archive.seed, 'next_form', faction, nextFormation);
    if (s > bestFormScore + 1e-9 || tieBetter) {
      bestFormScore = s;
      nextFormation = fId;
    }
  }

  const adapted =
    nextFormation !== coach.currentTactic || nextDoctrine !== coach.currentDoctrine;

  let rationale: string;
  if (prematureWipe) {
    rationale = `Eliminated ${FACTIONS[prey].name} too early while ${FACTIONS[predator].name} remained strong. Pairing ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label} to preserve our natural predator counter.`;
  } else if (won && facilitatedPredWipe) {
    rationale = `Indirect warfare worked cleanly against ${FACTIONS[predator].name}. Staying sharp with ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label}.`;
  } else if (baits > 0) {
    rationale = `Logged ${baits} successful bait maneuver${baits === 1 ? '' : 's'} into ${FACTIONS[prey].name}. Deploying ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label} next fixture.`;
  } else if (drew) {
    rationale = `Following a ${Math.round(archive.durationSeconds)}s draw, adjusting to ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label} to force separation.`;
  } else if (predatorWon) {
    rationale = `${FACTIONS[predator].teamName} closed too cleanly last match. Shifting to ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label} to leverage ${FACTIONS[prey].name} against them.`;
  } else if (preyWon) {
    rationale = `${FACTIONS[prey].teamName} escaped our containment to take the match. Tuning betrayal timing with ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label}.`;
  } else {
    rationale = `Running ${TACTIC_PROFILES[nextFormation].label} + ${DOCTRINE_PROFILES[nextDoctrine].label} (Prey preservation bias ${nextPreyBias >= 0 ? '+' : ''}${(nextPreyBias * 100).toFixed(0)}%).`;
  }

  return {
    ...coach,
    currentTactic: nextFormation,
    tacticLabel: TACTIC_PROFILES[nextFormation].label,
    currentDoctrine: nextDoctrine,
    doctrineLabel: DOCTRINE_PROFILES[nextDoctrine].label,
    personality: p,
    learning: {
      doctrinePreference: nextDocPref,
      formationPreference: nextFormPref,
      preyPreservationBias: nextPreyBias,
      betrayalTimingBias: nextBetrayalBias,
      doctrineUsageCount: nextUsage,
      doctrineWinCount: nextDocWins,
      prematureWipeoutsCommitted:
        coach.learning.prematureWipeoutsCommitted + (prematureWipe ? 1 : 0),
      predatorWipesFacilitated:
        coach.learning.predatorWipesFacilitated + (facilitatedPredWipe ? 1 : 0),
      successfulBaits: coach.learning.successfulBaits + baits,
      successfulEscapes: coach.learning.successfulEscapes + escapes,
      failedFormationChanges:
        coach.learning.failedFormationChanges + failedFormChanges,
      vsOpponentDoctrineBias: nextVsOpp,
    },
    rationale,
    adaptationCount: coach.adaptationCount + (adapted ? 1 : 0),
    recentResults: updatedHistory,
  };
}
