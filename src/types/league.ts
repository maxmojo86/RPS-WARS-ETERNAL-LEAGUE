export type FactionId = 'rock' | 'paper' | 'scissors';

export type ArenaVersion = 'classic_rectangular_v1' | 'hexagonal_v1';

export type DrawReason = 'arena_wipeout' | 'time_limit' | null;

export type CoachTacticId =
  | 'blitz_rush'
  | 'phalanx_shield'
  | 'wing_flank'
  | 'evasive_kite'
  | 'balanced_press';

export type StrategicDoctrineId =
  | 'sandwich'
  | 'living_shield'
  | 'bait'
  | 'protected_prey'
  | 'let_them_fight'
  | 'betrayal'
  | 'scattered_survival'
  | 'total_execution';

export type StrategicPhaseId =
  | 'OPENING'
  | 'INDIRECT_WARFARE'
  | 'PROTECTOR_CRISIS'
  | 'BETRAYAL_WINDOW'
  | 'EXECUTION'
  | 'DESPERATE_SURVIVAL';

export type AthleteTacticalRole =
  | 'hunter'
  | 'bait_runner'
  | 'escape_runner'
  | 'flanker'
  | 'interceptor'
  | 'formation_anchor'
  | 'pressure_runner'
  | 'endgame_finisher';

export type BroadcastPhase = 'pre_match' | 'live_match' | 'post_match';

export type CameraMode =
  | 'auto'
  | 'broadcast_wide'
  | 'action_follow'
  | 'overhead_tactical'
  | 'sideline_low'
  | 'analyst_booth';

export type CommentatorId = 'vance' | 'mara' | 'brix';

export type AthleteAIState =
  | 'HUNT'
  | 'EVADE'
  | 'FLANK'
  | 'REGROUP'
  | 'CLUTCH_DUEL';

export interface AthleteAttributes {
  speed: number;      // 60-99: top movement velocity
  agility: number;    // 60-99: turning & juke responsiveness
  aggression: number; // 60-99: willingness to chase prey through risk
  tactics: number;    // 60-99: flanking & positioning quality
  stamina: number;    // 60-99: sprint duration & recovery
  clutch: number;     // 60-99: performance boost when outnumbered or in overtime
}

export interface AthleteCareerStats {
  matchesPlayed: number;
  matchesWon: number;
  eliminations: number;
  eliminatedCount: number;
  survivalSeconds: number;
  mvps: number;
  bestMatchElims: number;
  clutchElims: number;
  currentKillStreak: number;
  fantasyPointsTotal: number;
}

export interface AthleteProfile {
  id: string;
  name: string;
  nickname: string;
  number: number;
  faction: FactionId;
  archetype: 'Sprinter' | 'Enforcer' | 'Tactician' | 'Sweeper' | 'Anchor';
  salary: number; // Fantasy draft cost (10-28)
  attributes: AthleteAttributes;
  career: AthleteCareerStats;
}

export interface LiveAthleteState {
  id: string;
  faction: FactionId;
  number: number;
  name: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  alive: boolean;
  eliminatedAt: number | null;
  eliminatedBy: string | null;
  stamina: number; // 0-100
  sprinting: boolean;
  aiState: AthleteAIState;
  tacticalRole: AthleteTacticalRole;
  strategicRestraint: number; // 0-1 live prey-preservation damping applied
  targetId: string | null;
  matchElims: number;
  clutchElims: number;
  attackAnim: number; // 0-1 decay timer
  hitFlash: number;   // 0-1 decay timer
  stridePhase: number;
}

export interface CoachPersonality {
  strategicIntelligence: number; // 40-99
  patience: number;              // 40-99
  riskTolerance: number;         // 40-99
  adaptability: number;          // 40-99
  foresight: number;             // 40-99
  discipline: number;            // 40-99
  deception: number;             // 40-99
  emotionalControl: number;      // 40-99
  learningAbility: number;       // 40-99
}

export interface CounterDoctrineStat {
  attempts: number;
  wins: number;
  assists: number;
}

export interface CoachSeasonSnapshot {
  season: number;
  matchesCompleted: number;
  topDoctrine: StrategicDoctrineId;
  preyPreservationBias: number;
  aggressionBias: number;
  patienceBias: number;
  doctrineWinRates: Partial<Record<StrategicDoctrineId, number>>;
}

export interface CoachLearningProfile {
  doctrinePreference: Record<StrategicDoctrineId, number>;
  formationPreference: Record<CoachTacticId, number>;
  preyPreservationBias: number; // bounded [-0.25, +0.25]
  betrayalTimingBias: number;   // bounded [-0.25, +0.25]
  aggressionBias?: number;      // bounded [-0.22, +0.22]
  patienceBias?: number;        // bounded [-0.22, +0.22]
  doctrineUsageCount: Record<StrategicDoctrineId, number>;
  doctrineWinCount: Record<StrategicDoctrineId, number>;
  prematureWipeoutsCommitted: number;
  predatorWipesFacilitated: number;
  indirectAssists?: number;
  passivityWarningsReceived?: number;
  successfulBaits: number;
  successfulEscapes: number;
  failedFormationChanges: number;
  vsOpponentDoctrineBias: Record<string, number>;
  counterDoctrineStats?: Record<string, CounterDoctrineStat>;
  seasonSnapshots?: CoachSeasonSnapshot[];
}

export interface CoachState {
  faction: FactionId;
  name: string;
  title: string;
  currentTactic: CoachTacticId;
  tacticLabel: string;
  currentDoctrine: StrategicDoctrineId;
  doctrineLabel: string;
  personality: CoachPersonality;
  learning: CoachLearningProfile;
  rationale: string;
  adaptationCount: number;
  recentResults: Array<{
    matchId: string;
    won: boolean;
    drew?: boolean;
    eliminations: number;
    survivors: number;
    duration: number;
    doctrineUsed?: StrategicDoctrineId;
    prematurePreyWipeout?: boolean;
  }>;
}

export interface TacticalArrowData {
  faction: FactionId;
  kind: 'pressure' | 'shield' | 'bait' | 'retreat' | 'execute' | 'flank';
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  label: string;
}

export interface FactionStrategicSnapshot {
  faction: FactionId;
  formation: CoachTacticId;
  formationLabel: string;
  doctrine: StrategicDoctrineId;
  doctrineLabel: string;
  phase: StrategicPhaseId;
  predatorThreat: number;   // 0-1
  preyPreservation: number; // 0-1
  urgency: number;          // 0-1
  objective: string;
  lastInstruction: string;
  lastDoctrineSwitchTime: number;
  counterTargetFaction?: FactionId | null;
  counterTargetDoctrine?: StrategicDoctrineId | null;
  counterReason?: string | null;
  roleCounts: Partial<Record<AthleteTacticalRole, number>>;
  arrows: TacticalArrowData[];
}

export type StrategicEventType =
  | 'doctrine_change'
  | 'prey_restraint'
  | 'premature_prey_wipe'
  | 'predator_eliminated'
  | 'bait_success'
  | 'betrayal_launch'
  | 'desperate_survival';

export interface StrategicEvent {
  id: string;
  time: number;
  faction: FactionId;
  type: StrategicEventType;
  fromDoctrine?: StrategicDoctrineId;
  toDoctrine?: StrategicDoctrineId;
  phase?: StrategicPhaseId;
  athleteName?: string;
  detail: string;
}

export type RefereeEventType =
  | 'PLAY_ON'
  | 'PASSIVITY_WARNING'
  | 'ENGAGEMENT_ORDER'
  | 'WARNING_CLEARED';

export interface RefereeEvent {
  id: string;
  time: number;
  faction: FactionId;
  type: RefereeEventType;
  inactiveSeconds: number;
  doctrine: StrategicDoctrineId;
  detail: string;
}

export interface FactionActivePlayMetrics {
  meaningfulPursuitTicks: number;
  necessaryEvasionTicks: number;
  successfulBaitTicks: number;
  screeningTicks: number;
  tacticalRepositioningTicks: number;
  opponentMovementShiftTicks: number;
  validRestraintTicks: number;
  safeOpportunitiesIgnored: number;
  longestInactivePeriodSeconds: number;
  totalInactiveSeconds: number;
  passivityWarnings: number;
  engagementOrders: number;
  warningsCleared: number;
  currentStatus: RefereeEventType;
}

export type IndirectAssistChainType = 'bait_lure' | 'herding_pressure';

export interface IndirectAssistRecord {
  id: string;
  time: number;
  assistingFaction: FactionId;
  initiatingAthleteId: string;
  initiatingAthleteName: string;
  pursuingPredatorId: string;
  pursuingPredatorName: string;
  preyAthleteId: string;
  preyAthleteName: string;
  chainType: IndirectAssistChainType;
  doctrine: StrategicDoctrineId;
  pursuitDurationSeconds: number;
  headingChangeDeg: number;
  interceptionDistReductionMeters: number;
  eliminationEventId: string;
  attributionBasis: 'observed_facilitation';
}

export interface MatchStrategicTelemetry {
  primaryDoctrine: Record<FactionId, StrategicDoctrineId>;
  finalDoctrine: Record<FactionId, StrategicDoctrineId>;
  doctrineTicks: Record<FactionId, Record<StrategicDoctrineId, number>>;
  doctrineLosses: Record<FactionId, Record<StrategicDoctrineId, number>>;
  firstEliminatedFaction: FactionId | null;
  timeToFirstEliminationSeconds?: number | null;
  prematurePreyWipeouts: FactionId[];
  prematureWipeoutDoctrine?: Partial<Record<FactionId, StrategicDoctrineId>>;
  predatorWipeFacilitated: FactionId[];
  indirectAssists?: Record<FactionId, number>;
  indirectAssistsByDoctrine?: Record<FactionId, Record<StrategicDoctrineId, number>>;
  indirectAssistRecords?: IndirectAssistRecord[];
  herdingEffectiveness?: Record<FactionId, number>;
  herdingPressuredTicks?: Record<FactionId, number>;
  herdingClosureMeters?: Record<FactionId, number>;
  shieldingAlignment?: Record<FactionId, number>;
  shieldingAlignmentByDoctrine?: Record<
    FactionId,
    Partial<Record<StrategicDoctrineId, number>>
  >;
  activePlay?: Record<FactionId, FactionActivePlayMetrics>;
  refereeEvents?: RefereeEvent[];
  successfulBaits: Record<FactionId, number>;
  successfulEscapes: Record<FactionId, number>;
  failedFormationChanges: Record<FactionId, number>;
  betrayalTimingScore: Record<FactionId, number>;
  doctrineSwitches: Record<FactionId, number>;
}

export interface FactionStanding {
  faction: FactionId;
  teamName: string;
  shortCode: string;
  matches: number;
  wins: number;
  draws: number;
  secondPlaces: number;
  thirdPlaces: number;
  points: number; // Decisive: 3 win / 1 2nd / 0 3rd. Draw: 1 pt to each drawn faction, 0 to previously eliminated faction.
  eliminations: number;
  losses: number;
  survivorsTotal: number;
  winStreak: number;
  bestStreak: number;
}

export interface EliminationEvent {
  id: string;
  time: number;
  killerId: string;
  killerName: string;
  killerFaction: FactionId;
  victimId: string;
  victimName: string;
  victimFaction: FactionId;
  x: number;
  z: number;
  wasClutch: boolean;
  killerMatchElims: number;
  remainingCounts: Record<FactionId, number>;
}

export interface MatchArchiveRecord {
  id: string;
  seed: number;
  arenaVersion: ArenaVersion;
  season: number;
  week: number;
  matchInWeek: number;
  timestamp: number;
  simulatedOffline: boolean;
  isDraw: boolean;
  drawReason: DrawReason;
  tiedFactions: FactionId[];
  winner: FactionId | null;
  runnerUp: FactionId | null;
  thirdPlace: FactionId | null;
  durationSeconds: number;
  overtimeTriggered: boolean;
  finalCounts: Record<FactionId, number>;
  eliminationsByFaction: Record<FactionId, number>;
  tacticsUsed: Record<FactionId, CoachTacticId>;
  doctrinesUsed?: Record<FactionId, StrategicDoctrineId>;
  strategicTelemetry?: MatchStrategicTelemetry;
  mvp: {
    athleteId: string;
    name: string;
    faction: FactionId;
    eliminations: number;
    survived: boolean;
    fantasyPoints: number;
  };
  turningPoint: string;
  headline: string;
  postMatchSummary: string[];
  topPerformers: Array<{
    athleteId: string;
    name: string;
    faction: FactionId;
    eliminations: number;
    survived: boolean;
    fantasyPoints: number;
  }>;
}

export interface ScheduledMatch {
  season: number;
  week: number;
  matchInWeek: number;
  label: string;
  stakes: string;
}

export interface RivalryRecord {
  key: string; // e.g. "athleteA__athleteB"
  athleteAId: string;
  athleteAName: string;
  athleteAFaction: FactionId;
  athleteBId: string;
  athleteBName: string;
  athleteBFaction: FactionId;
  aOverB: number;
  bOverA: number;
  lastMatchId: string;
}

export interface HistoricalMilestone {
  id: string;
  timestamp: number;
  season: number;
  week: number;
  category: 'streak' | 'upset' | 'mvp' | 'season_champ' | 'rivalry' | 'draw';
  summary: string;
}

export interface CommentatorMemory {
  totalMatchesCalled: number;
  allTimeDraws: number;
  factionAllTimeWins: Record<FactionId, number>;
  seasonChampions: Array<{ season: number; winner: FactionId; points: number }>;
  longestWinStreak: { faction: FactionId; streak: number; season: number } | null;
  highestSingleMatchElims: {
    athleteId: string;
    name: string;
    faction: FactionId;
    eliminations: number;
    season: number;
  } | null;
  rivalries: Record<string, RivalryRecord>;
  milestones: HistoricalMilestone[];
  recentTopicsUsed: string[];
}

export interface CommentaryLine {
  id: string;
  matchId?: string;
  speaker: CommentatorId;
  speakerName: string;
  speakerRole: string;
  text: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  historicalTag?: string;
  timestamp: number;
}

export interface SocialPost {
  id: string;
  handle: string;
  displayName: string;
  factionAffinity: FactionId | 'neutral';
  text: string;
  likes: number;
  reposts: number;
  timestamp: number;
  tag: string;
}

export interface FantasyRosterState {
  rosterIds: string[]; // up to 6 athletes
  captainId: string | null;
  salaryCap: number;
  seasonPoints: number;
  allTimePoints: number;
  lastMatchPoints: number;
  lastMatchBreakdown: Array<{
    athleteId: string;
    name: string;
    faction: FactionId;
    points: number;
    isCaptain: boolean;
    reason: string;
  }>;
  history: Array<{
    matchId: string;
    season: number;
    week: number;
    points: number;
  }>;
}

export interface LeaguePersistentState {
  season: number;
  week: number; // 1 to 6 per season (3 matches per week = 18 matches per season)
  matchInWeek: number; // 1 to 3
  totalMatchesCompleted: number;
  standings: Record<FactionId, FactionStanding>;
  coaches: Record<FactionId, CoachState>;
  lastSavedAt: number;
}

export interface OfflineCatchupReport {
  elapsedMinutes: number;
  matchesSimulated: number;
  records: MatchArchiveRecord[];
  fantasyPointsEarned: number;
  seasonTransitions: Array<{ season: number; champion: FactionId }>;
}

export type RefereeSignalType =
  | 'kickoff'
  | 'play_on'
  | 'passivity_warning'
  | 'engagement_order'
  | 'overtime'
  | 'var_review'
  | 'final_whistle';

export interface RefereeDisplayState {
  signal: RefereeSignalType;
  label: string;
  detail: string;
  faction: FactionId | null;
  updatedAt: number;
  observationOnly: true;
  varTriggered: boolean;
  varSummary: string | null;
}

export type BroadcastSegment =
  | 'pre_match_analysis'
  | 'team_introductions'
  | 'live_match'
  | 'referee_review'
  | 'match_highlights'
  | 'post_match_discussion'
  | 'league_standings'
  | 'historical_statistics'
  | 'next_fixture_preview';

export interface BroadcastHighlight {
  id: string;
  timeSec: number;
  category:
    | 'mvp'
    | 'wipeout'
    | 'indirect_assist'
    | 'overtime'
    | 'overtime_clutch'
    | 'var'
    | 'first_blood'
    | 'turning_point';
  faction: FactionId | null;
  title: string;
  detail: string;
}

export interface BroadcastConfig {
  broadcastMode: boolean;
  targetFps: number;
  creatorSupportLabel: string;
  creatorSupportUrl: string;
  diagnosticsEnabled: boolean;
}

export type FanEventType =
  | 'fan_reaction_closeup'
  | 'live_fan_interview'
  | 'kiss_cam'
  | 'coordinated_chant'
  | 'tifo_display'
  | 'crowd_protest';

export interface LivingCrowdConfig {
  enabled: boolean;
  minIntervalSec: number;
  /** Permanently disabled in Broadcast Foundation: zero competitive impact. */
  psychologicalEffectsEnabled: false;
  /** Permanently disabled in Broadcast Foundation: zero crowd penalties. */
  crowdPenaltiesEnabled: false;
}

export interface FanEvent {
  id: string;
  type: FanEventType;
  faction: FactionId | null;
  title: string;
  subtitle: string;
  badgeText: string;
  startedAt: number;
  durationSec: number;
  cosmeticOnly: true;
}

export type RecoveryIncidentCategory =
  | 'webgl_context_lost'
  | 'render_failure'
  | 'commentary_failure'
  | 'simulation_stall'
  | 'persistence_failure'
  | 'browser_reload_recovery'
  | 'duplicate_commit_prevented';

export interface RecoveryIncident {
  id: string;
  timestamp: number;
  category: RecoveryIncidentCategory;
  severity?: 'info' | 'warning' | 'critical';
  message: string;
  recovered: boolean;
}

export interface SystemDiagnosticsSnapshot {
  startedAt: number;
  uptimeSeconds: number;
  completedMatches: number;
  fps: number;
  targetFps: number;
  webglContextHealthy: boolean;
  webglContextLosses: number;
  simulationHealthy: boolean;
  lastSimStepAt: number;
  commentaryHealthy: boolean;
  commentaryRecoveries: number;
  persistenceHealthy: boolean;
  lastSuccessfulSaveAt: number | null;
  persistenceBackend: 'indexeddb' | 'localstorage_backup' | 'memory';
  duplicateCommitsPrevented: number;
  memoryUsedMB: number | null;
  memoryLimitMB: number | null;
  incidents: RecoveryIncident[];
}

export interface LiveMatchSnapshot {
  matchId: string;
  seed: number;
  arenaVersion: ArenaVersion;
  season: number;
  week: number;
  matchInWeek: number;
  phase: BroadcastPhase;
  broadcastSegment: BroadcastSegment;
  segmentCountdown: number;
  phaseCountdown: number; // seconds left in pre_match or post_match
  matchClock: number;     // seconds elapsed in live_match
  overtimeRadius: number; // Active hexagonal overtime circumradius (contracts when > 36s)
  overtimeActive: boolean;
  crowdHype: number;      // 0-100
  counts: Record<FactionId, number>;
  eliminations: Record<FactionId, number>;
  indirectAssists: Record<FactionId, number>;
  athletes: LiveAthleteState[];
  recentEliminations: EliminationEvent[];
  strategicStates: Record<FactionId, FactionStrategicSnapshot>;
  recentStrategicEvents: StrategicEvent[];
  recentRefereeEvents: RefereeEvent[];
  refereeState: RefereeDisplayState;
  activeFanEvent: FanEvent | null;
  matchHighlights: BroadcastHighlight[];
  lastWinner: FactionId | null;
  lastMatchWasDraw: boolean;
  lastArchive: MatchArchiveRecord | null;
  activeSpeaker: CommentatorId | null;
  activeLine: CommentaryLine | null;
  commentaryFeed: CommentaryLine[];
  postMatchPanelLines: CommentaryLine[];
  postMatchLineIndex: number;
  socialPosts: SocialPost[];
  nextScheduled: ScheduledMatch[];
}
