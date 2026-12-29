import {
  AftershowDebateCard,
  AthleteProfile,
  BroadcastConfig,
  BroadcastHighlight,
  BroadcastPhase,
  BroadcastSegment,
  BroadcastSpeakerId,
  CoachState,
  CommentaryLine,
  CommentatorId,
  CommentatorMemory,
  CrowdDisturbanceEvent,
  EliminationEvent,
  FactionId,
  FactionStanding,
  FanEvent,
  FantasyRosterState,
  LeaguePersistentState,
  LegendsProfileFeature,
  LiveMatchSnapshot,
  MatchArchiveRecord,
  MikeCheckInterviewState,
  OfflineCatchupReport,
  PersistentFan,
  PunditId,
  RefereeDisplayState,
  RefereeEvent,
  RefereeSignalType,
  RpsnProgrammeId,
  SchedulePresetId,
  SocialPost,
  StrategicEvent,
  SystemDiagnosticsSnapshot,
} from '../types/league';
import { StadiumAudioEngine } from './audio/stadiumAudio';
import { FanEventManager } from './broadcast/fanEventManager';
import { broadcastHealthMonitor } from './broadcast/healthMonitor';
import {
  ensurePersistentFans,
  mergeAdoptedSupportersIntoFans,
  updatePersistentFansAfterMatch,
} from './broadcast/persistentFans';
import {
  getActiveSeasonTargets,
  getProgrammeForSegment,
  resolveSeasonTargetsForNewSeason,
} from './broadcast/programmeDirector';
import {
  buildProgrammeSponsorAcknowledgement,
  ensureIndividualMemories,
  generateAftershowDebate,
  generateLegendsFeature,
  generateMikeCheckInterview,
  generatePreMatchPredictions,
  generateSportsCenterLines,
  recordCompletedMatchInVoiceMemories,
  recordFanIncidentInVoiceMemories,
  retrieveVerifiedMemorySnippet,
} from './broadcast/punditEngine';
import type { ActiveBroadcastCommercialFeed } from '../shared/fanzoneTypes';
import { ProceduralCommentaryProvider } from './commentary/proceduralProvider';
import { SpeechManager, SpeechManagerOptions } from './commentary/speechManager';
import { CommentaryContext, ICommentaryProvider } from './commentary/types';
import { leagueDB } from './persistence/db';
import { CURRENT_VENUE_NAME } from './simulation/arenaGeometry';
import {
  BattleSimulation,
  CURRENT_RULESET_VERSION,
  OVERTIME_START_SEC,
  runHeadlessMatch,
  SIM_FIXED_DT,
} from './simulation/battleSim';
import {
  adaptCoachAfterMatch,
  DOCTRINE_PROFILES,
  recordCoachSeasonSnapshot,
} from './simulation/coachAI';
import {
  calculateAthleteMatchFantasyPoints,
  calculateRosterAthleteFantasyAward,
} from './simulation/fantasyScoring';
import {
  buildUpcomingSchedule,
  createInitialAthletes,
  createInitialCommentatorMemory,
  createInitialFantasyState,
  createInitialLeagueState,
  createInitialStandings,
  createStableMatchId,
  FACTION_LIST,
  FACTIONS,
  MATCHES_PER_WEEK,
} from './simulation/leagueData';

/**
 * Authoritative Standings & Draw Scoring Rules for RPS Wars: The Eternal League.
 *
 * Decisive Match (1 surviving faction):
 * - Winner:     +3 standings points, wins + 1, winStreak + 1
 * - Runner-up:  +1 standings point, secondPlaces + 1, losses + 1, winStreak = 0
 * - Third:      0 standings points, thirdPlaces + 1, losses + 1, winStreak = 0
 *
 * Explicit Draw (complete arena wipeout or overtime stalemate cap):
 * - Tied factions (in archive.tiedFactions):
 *     +1 standings point, draws + 1, winStreak = 0
 * - Prior-eliminated faction (not in archive.tiedFactions):
 *     0 standings points, thirdPlaces + 1, losses + 1, winStreak = 0
 * - Fantasy scoring on a draw:
 *     Match Win bonus (+8) is 0 for all athletes. Eliminations (+6),
 *     clutch bonuses (+4), and survival points (+10 if alive, else floor(eliminatedAt / 8))
 *     remain active, with Captain 2x applied as usual.
 */
export const LEAGUE_SCORING_RULES = {
  DECISIVE_WIN_POINTS: 3,
  DECISIVE_SECOND_POINTS: 1,
  DECISIVE_THIRD_POINTS: 0,
  DRAW_TIED_POINTS: 1,
  DRAW_ELIMINATED_POINTS: 0,
} as const;

export interface CompletedFixtureSnapshot {
  matchId: string;
  season: number;
  week: number;
  matchInWeek: number;
  standings: Record<FactionId, FactionStanding>;
  coaches: Record<FactionId, CoachState>;
  archive: MatchArchiveRecord;
  isSeasonFinale: boolean;
  seasonChampion: { season: number; champion: FactionId; points: number } | null;
}

export interface MatchCommitResult {
  committed: boolean;
  fantasyEarned: number;
  seasonChamp: { season: number; champion: FactionId } | null;
  commentaryStandings: Record<FactionId, FactionStanding>;
  completedFixture: CompletedFixtureSnapshot | null;
}

export interface LeagueUIState {
  ready: boolean;
  leagueState: LeaguePersistentState;
  athletes: AthleteProfile[];
  matches: MatchArchiveRecord[];
  memory: CommentatorMemory;
  fantasy: FantasyRosterState;
  persistentFans: PersistentFan[];
  snapshot: LiveMatchSnapshot;
  simSpeed: number;
  paused: boolean;
  fastForwarding: boolean;
  voiceEnabled: boolean;
  sfxEnabled: boolean;
  catchupReport: OfflineCatchupReport | null;
  broadcastConfig: BroadcastConfig;
  fantasyLocked: boolean;
  commercialFeed: ActiveBroadcastCommercialFeed | null;
}

type StateListener = (state: LeagueUIState) => void;

const PRE_MATCH_SECONDS = 5.5;
const POST_MATCH_WRAP_SECONDS = 2.5;
const POST_MATCH_MAX_SAFETY_SECONDS = 90.0;
const MAX_RENDER_FRAME_DT = 0.1;
const MAX_FIXED_STEPS_PER_FRAME = 12;

// Autonomous RPSN Broadcast Segment Durations (seconds)
const BROADCAST_DURATIONS: Record<
  Exclude<BroadcastSegment, 'live_match' | 'post_match_discussion'>,
  number
> = {
  sportscenter_desk: 7.5,
  pre_match_analysis: 6.0,
  team_introductions: 5.0,
  referee_review: 4.5,
  match_highlights: 6.0,
  from_the_stands_feature: 11.0,
  the_final_cut_debate: 13.0,
  rpsn_legends_feature: 9.0,
  league_standings: 6.0,
  historical_statistics: 6.0,
  next_fixture_preview: 5.0,
  intermission_slate: 15.0,
  maintenance_slate: 15.0,
};

export const DEFAULT_BROADCAST_CONFIG: BroadcastConfig = {
  broadcastMode: false,
  targetFps: 60,
  creatorSupportUrl: '',
  creatorSupportLabel: 'Support RPSN Broadcast',
  diagnosticsEnabled: false,
  schedulePreset: 'development',
  commentaryVolume: 0.92,
  crowdVolume: 0.85,
  broadcastQuality: 'high',
  operationMode: 'normal',
  maintenanceMessage: 'Scheduled RPSN Broadcast Maintenance — Returning Shortly',
  externalStreamConfirmed: false,
  experimentalCompetitiveSuspensionEnabled: false,
  reliabilityTestMode: false,
  reducedMotion: false,
  reducedEffects: false,
};

function cloneStandings(
  st: Record<FactionId, FactionStanding>,
): Record<FactionId, FactionStanding> {
  return {
    rock: { ...st.rock },
    paper: { ...st.paper },
    scissors: { ...st.scissors },
  };
}

function cloneCoaches(
  coaches: Record<FactionId, CoachState>,
): Record<FactionId, CoachState> {
  const cloneOne = (c: CoachState): CoachState => {
    const counterCopy: Record<string, { attempts: number; wins: number; assists: number }> = {};
    if (c.learning.counterDoctrineStats) {
      for (const [k, v] of Object.entries(c.learning.counterDoctrineStats)) {
        counterCopy[k] = { ...v };
      }
    }
    return {
      ...c,
      personality: { ...c.personality },
      learning: {
        ...c.learning,
        doctrinePreference: { ...c.learning.doctrinePreference },
        formationPreference: { ...c.learning.formationPreference },
        doctrineUsageCount: { ...c.learning.doctrineUsageCount },
        doctrineWinCount: { ...c.learning.doctrineWinCount },
        vsOpponentDoctrineBias: { ...c.learning.vsOpponentDoctrineBias },
        counterDoctrineStats: counterCopy,
        seasonSnapshots: Array.isArray(c.learning.seasonSnapshots)
          ? c.learning.seasonSnapshots.map((s) => ({ ...s }))
          : [],
      },
      recentResults: c.recentResults.map((r) => ({ ...r })),
    };
  };
  return {
    rock: cloneOne(coaches.rock),
    paper: cloneOne(coaches.paper),
    scissors: cloneOne(coaches.scissors),
  };
}

function createInitialRefereeState(): RefereeDisplayState {
  return {
    signal: 'play_on',
    label: 'THE HAND · READY',
    detail: 'Official neutral referee standing by for kickoff.',
    faction: null,
    updatedAt: Date.now(),
    observationOnly: true,
    varTriggered: false,
    varSummary: null,
  };
}

function createInactiveMikeCheckState(): MikeCheckInterviewState {
  return {
    active: false,
    animation: 'hidden',
    subjectType: 'fan',
    subjectId: null,
    subjectName: '',
    subjectRole: '',
    subjectFaction: null,
    question: '',
    answer: '',
    stage: 'question',
    startedAt: 0,
    durationSec: 0,
  };
}

export class LeagueController {
  private leagueState: LeaguePersistentState;
  private athletes: AthleteProfile[];
  private matches: MatchArchiveRecord[] = [];
  private memory: CommentatorMemory;
  private fantasy: FantasyRosterState;
  private persistentFans: PersistentFan[];

  private sim: BattleSimulation;
  private simAccumulator = 0;
  private phase: BroadcastPhase = 'pre_match';
  private phaseCountdown = PRE_MATCH_SECONDS;
  private broadcastSegment: BroadcastSegment = 'pre_match_analysis';
  private activeProgramme: RpsnProgrammeId = 'matchday';
  private segmentCountdown = PRE_MATCH_SECONDS;
  private broadcastConfig: BroadcastConfig;

  private simSpeed = 1;
  private paused = false;
  private ready = false;
  private fastForwardInProgress = false;
  private currentMatchFinalized = false;
  private finalizedMatchIds = new Set<string>();
  private lockedKickoffFantasy: {
    matchId: string;
    rosterIds: readonly string[];
    captainId: string | null;
  } | null = null;
  private commercialFeed: ActiveBroadcastCommercialFeed | null = null;
  private acknowledgedProgrammeSponsors = new Set<string>();
  public onProgrammeSponsorAcknowledged:
    | ((programmeId: RpsnProgrammeId, campaignId: string, placementId: string) => void)
    | null = null;

  private commentaryProvider: ICommentaryProvider = new ProceduralCommentaryProvider();
  private speechManager: SpeechManager;
  private audioEngine = new StadiumAudioEngine();
  private fanEventManager = new FanEventManager();

  // The Hand Referee & Living Broadcast presentation state
  private refereeState: RefereeDisplayState = createInitialRefereeState();
  private refereeSignalHoldSec = 0;
  private overtimeAnnounced = false;
  private pendingPostMatchScript: CommentaryLine[] = [];
  private pendingPostMatchContext: CommentaryContext | null = null;
  private pendingPostMatchArchive: MatchArchiveRecord | null = null;
  private matchHighlights: BroadcastHighlight[] = [];
  private activeFanEvent: FanEvent | null = null;
  private activeDisturbance: CrowdDisturbanceEvent | null = null;
  private mikeCheck: MikeCheckInterviewState = createInactiveMikeCheckState();
  private aftershowDebate: AftershowDebateCard | null = null;
  private legendsFeature: LegendsProfileFeature | null = null;
  private currentMatchPredictions: Record<CommentatorId | PunditId, FactionId> | null = null;

  // Watchdog telemetry for continuous 24/7 operation
  private lastObservedSimTick = 0;
  private simStallWatchSec = 0;
  private lastEliminationWallTime = 0;

  private currentCommentaryMatchId = '';
  private activeSpeaker: CommentatorId | null = null;
  private activeVoiceId: BroadcastSpeakerId | null = null;
  private activeLine: CommentaryLine | null = null;
  private commentaryFeed: CommentaryLine[] = [];
  private postMatchPanelLines: CommentaryLine[] = [];
  private postMatchLineIndex = -1;
  private postMatchFinalLineId: string | null = null;
  private postMatchSequenceComplete = true;
  private postMatchElapsed = 0;
  private socialPosts: SocialPost[] = [];
  private recentElims: EliminationEvent[] = [];
  private recentStrategicEvents: StrategicEvent[] = [];
  private recentRefereeEvents: RefereeEvent[] = [];
  private lastWinner: FactionId | null = null;
  private lastMatchWasDraw = false;
  private lastArchive: MatchArchiveRecord | null = null;
  private lastColorCallTime = 0;
  private lastElimCallTime = -5;
  private lastDoctrineCallTime = -6;
  private catchupReport: OfflineCatchupReport | null = null;

  private listeners = new Set<StateListener>();
  private uiNotifyAccum = 0;

  constructor(
    speechOptions?: SpeechManagerOptions,
    initialBroadcastConfig?: Partial<BroadcastConfig>,
  ) {
    this.broadcastConfig = {
      ...DEFAULT_BROADCAST_CONFIG,
      ...initialBroadcastConfig,
    };
    broadcastHealthMonitor.setTargetFps(this.broadcastConfig.targetFps);
    broadcastHealthMonitor.setExternalStreamConfirmed(
      this.broadcastConfig.externalStreamConfirmed,
    );
    broadcastHealthMonitor.setReliabilityTestMode(
      this.broadcastConfig.reliabilityTestMode,
    );
    this.audioEngine.setCrowdVolume(this.broadcastConfig.crowdVolume);
    this.fanEventManager.setExperimentalSuspensionEnabled(
      this.broadcastConfig.experimentalCompetitiveSuspensionEnabled,
    );

    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    this.memory = createInitialCommentatorMemory();
    ensureIndividualMemories(this.memory);
    this.fantasy = createInitialFantasyState(this.athletes);
    this.persistentFans = ensurePersistentFans(null, this.athletes);

    this.speechManager = new SpeechManager(
      {
        onStart: (speaker, line) => {
          if (line.matchId && line.matchId !== this.currentCommentaryMatchId) {
            return;
          }
          broadcastHealthMonitor.markCommentaryHealthy();
          this.activeSpeaker = speaker;
          this.activeVoiceId = line.voiceId ?? speaker;
          this.activeLine = line;
          if (this.commentaryFeed[0]?.id !== line.id) {
            this.commentaryFeed = [line, ...this.commentaryFeed].slice(0, 40);
          }
          if (this.phase === 'post_match') {
            const panelIdx = this.postMatchPanelLines.findIndex(
              (p) => p.id === line.id,
            );
            if (panelIdx >= 0) {
              this.postMatchLineIndex = panelIdx;
            }
          }
          this.notify();
        },
        onEnd: (_speaker, line) => {
          if (line.matchId && line.matchId !== this.currentCommentaryMatchId) {
            return;
          }
          this.activeSpeaker = null;
          this.activeVoiceId = null;
          if (
            this.phase === 'post_match' &&
            this.postMatchFinalLineId !== null &&
            line.id === this.postMatchFinalLineId
          ) {
            this.postMatchSequenceComplete = true;
            this.phaseCountdown = POST_MATCH_WRAP_SECONDS;
            this.segmentCountdown = POST_MATCH_WRAP_SECONDS;
          }
          this.notify();
        },
        onFailure: (reason) => {
          broadcastHealthMonitor.recordSpeechQueueFailure(reason);
        },
      },
      speechOptions,
    );
    this.speechManager.setVolume(this.broadcastConfig.commentaryVolume);

    this.sim = this.createSimulationForCurrentSlot();
    this.currentCommentaryMatchId = this.sim.matchId;
  }

  public getSpeechManager(): SpeechManager {
    return this.speechManager;
  }

  public getPersistentFans(): PersistentFan[] {
    return this.persistentFans;
  }

  public applyCommercialFeed(feed: ActiveBroadcastCommercialFeed): void {
    this.commercialFeed = feed;
    if (feed.adoptedSupporters && feed.adoptedSupporters.length > 0) {
      this.persistentFans = mergeAdoptedSupportersIntoFans(
        this.persistentFans,
        feed.adoptedSupporters,
        this.athletes,
      );
    }
    this.notify();
  }

  public setCommentaryProvider(provider: ICommentaryProvider): void {
    this.commentaryProvider = provider;
  }

  public getBroadcastConfig(): BroadcastConfig {
    return { ...this.broadcastConfig };
  }

  /**
   * Updates the TV schedule preset for future seasons.
   * Strictly preserves the length of the currently active season.
   */
  public setSchedulePreset(preset: SchedulePresetId): void {
    this.broadcastConfig = {
      ...this.broadcastConfig,
      schedulePreset: preset,
    };
    this.leagueState.schedulePreset = preset;
    this.persistState([]);
    this.notify();
  }

  public updateBroadcastConfig(patch: Partial<BroadcastConfig>): void {
    const prevMode = this.broadcastConfig.operationMode;
    this.broadcastConfig = {
      ...this.broadcastConfig,
      ...patch,
    };
    if (patch.targetFps !== undefined) {
      broadcastHealthMonitor.setTargetFps(patch.targetFps);
    }
    if (patch.commentaryVolume !== undefined) {
      this.speechManager.setVolume(patch.commentaryVolume);
    }
    if (patch.crowdVolume !== undefined) {
      this.audioEngine.setCrowdVolume(patch.crowdVolume);
    }
    if (patch.schedulePreset !== undefined) {
      // Never mutate currentSeasonMatchesTarget/currentSeasonWeeksTarget of active season
      this.leagueState.schedulePreset = patch.schedulePreset;
      this.persistState([]);
    }
    if (patch.externalStreamConfirmed !== undefined) {
      broadcastHealthMonitor.setExternalStreamConfirmed(patch.externalStreamConfirmed);
    }
    if (patch.experimentalCompetitiveSuspensionEnabled !== undefined) {
      this.fanEventManager.setExperimentalSuspensionEnabled(
        patch.experimentalCompetitiveSuspensionEnabled,
      );
    }
    if (patch.reliabilityTestMode !== undefined) {
      broadcastHealthMonitor.setReliabilityTestMode(patch.reliabilityTestMode);
    }
    if (
      patch.operationMode !== undefined &&
      patch.operationMode !== prevMode
    ) {
      if (patch.operationMode === 'intermission') {
        this.setBroadcastSegment('intermission_slate');
      } else if (patch.operationMode === 'maintenance') {
        this.setBroadcastSegment('maintenance_slate');
      } else if (
        this.broadcastSegment === 'intermission_slate' ||
        this.broadcastSegment === 'maintenance_slate'
      ) {
        this.startNewPreMatch();
      }
    }
    if (this.broadcastConfig.broadcastMode && this.catchupReport) {
      this.catchupReport = null;
    }
    this.notify();
  }

  public triggerEmergencyRecovery(): void {
    this.speechManager.resetSession();
    this.activeSpeaker = null;
    this.activeVoiceId = null;
    this.activeLine = null;
    this.fanEventManager.clear();
    this.activeFanEvent = null;
    this.activeDisturbance = null;
    this.mikeCheck = createInactiveMikeCheckState();
    this.paused = false;
    this.broadcastConfig = {
      ...this.broadcastConfig,
      operationMode: 'normal',
    };
    broadcastHealthMonitor.recordUnexpectedReset(
      'Operator triggered emergency broadcast recovery; reset live pipeline without losing persisted league records.',
    );
    this.startNewPreMatch();
    this.notify();
  }

  public async exportLeagueRecordsJSON(): Promise<string> {
    await leagueDB.saveBundle(
      this.leagueState,
      this.athletes,
      this.memory,
      this.fantasy,
      [],
      this.persistentFans,
    );
    return leagueDB.exportLeagueRecordsJSON();
  }

  public getDiagnostics(): SystemDiagnosticsSnapshot {
    const dbStatus = leagueDB.getStatus();
    if (dbStatus.lastSuccessfulSaveAt !== null) {
      broadcastHealthMonitor.updatePersistenceStatus(
        dbStatus.saveFailures === 0 || dbStatus.backend !== 'memory',
        dbStatus.lastSuccessfulSaveAt,
        dbStatus.backend,
        null,
        dbStatus.saveFailures,
        this.matches.length,
        dbStatus.estimatedDbSizeKB,
      );
    }
    return broadcastHealthMonitor.getSnapshot(
      this.leagueState.totalMatchesCompleted,
    );
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getUIState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setBroadcastSegment(segment: BroadcastSegment): void {
    const prevProg = this.activeProgramme;
    this.broadcastSegment = segment;
    const nextProg = getProgrammeForSegment(segment);
    this.activeProgramme = nextProg;
    if (this.broadcastConfig.broadcastMode && nextProg !== prevProg) {
      this.audioEngine.playProgrammeSting(nextProg);
    }
    // Emit a single concise approved programme title sponsor acknowledgement on transition
    if (
      segment !== 'live_match' &&
      segment !== 'maintenance_slate' &&
      this.commercialFeed?.programmeSponsors?.[nextProg]
    ) {
      const sponsor = this.commercialFeed.programmeSponsors[nextProg]!;
      const ackKey = `${this.currentCommentaryMatchId || 'init'}:${nextProg}:${sponsor.campaignId}`;
      if (!this.acknowledgedProgrammeSponsors.has(ackKey)) {
        this.acknowledgedProgrammeSponsors.add(ackKey);
        if (this.acknowledgedProgrammeSponsors.size > 120) {
          this.acknowledgedProgrammeSponsors.clear();
          this.acknowledgedProgrammeSponsors.add(ackKey);
        }
        const ackLine = buildProgrammeSponsorAcknowledgement(
          nextProg,
          sponsor.brandName,
          sponsor.tagline,
          this.currentCommentaryMatchId,
        );
        this.pushCommentary(ackLine);
        this.onProgrammeSponsorAcknowledged?.(
          nextProg,
          sponsor.campaignId,
          sponsor.placementId,
        );
      }
    }
  }

  public getSnapshot(): LiveMatchSnapshot {
    const targets = getActiveSeasonTargets(this.leagueState);
    return {
      matchId: this.sim.matchId,
      seed: this.sim.seed,
      arenaVersion: this.sim.arenaVersion,
      venueName: CURRENT_VENUE_NAME,
      rulesetVersion: CURRENT_RULESET_VERSION,
      regulationSeconds: OVERTIME_START_SEC,
      season: this.leagueState.season,
      week: this.leagueState.week,
      matchInWeek: this.leagueState.matchInWeek,
      seasonMatchesTarget: targets.matchesTarget,
      seasonWeeksTarget: targets.weeksTarget,
      schedulePreset: this.broadcastConfig.schedulePreset,
      operationMode: this.broadcastConfig.operationMode,
      maintenanceMessage: this.broadcastConfig.maintenanceMessage,
      phase: this.phase,
      activeProgramme: this.activeProgramme,
      phaseCountdown: Math.max(0, this.phaseCountdown),
      broadcastSegment: this.broadcastSegment,
      segmentCountdown: Math.max(0, this.segmentCountdown),
      matchClock: this.sim.clock,
      overtimeRadius: this.sim.overtimeRadius,
      overtimeActive: this.sim.overtimeActive,
      crowdHype: this.sim.crowdHype,
      counts: this.sim.getAliveCounts(),
      eliminations: this.sim.getEliminationCounts(),
      indirectAssists: this.sim.getLiveIndirectAssists(),
      athletes: this.sim.athletes,
      recentEliminations: this.recentElims,
      strategicStates: this.sim.getStrategicSnapshots(),
      recentStrategicEvents: this.recentStrategicEvents,
      recentRefereeEvents: this.recentRefereeEvents,
      refereeState: { ...this.refereeState },
      activeFanEvent: this.activeFanEvent ? { ...this.activeFanEvent } : null,
      activeDisturbance: this.activeDisturbance ? { ...this.activeDisturbance } : null,
      mikeCheck: { ...this.mikeCheck },
      aftershowDebate: this.aftershowDebate,
      legendsFeature: this.legendsFeature,
      matchHighlights: this.matchHighlights,
      lastWinner: this.lastWinner,
      lastMatchWasDraw: this.lastMatchWasDraw,
      lastArchive: this.lastArchive,
      activeSpeaker: this.activeSpeaker,
      activeVoiceId: this.activeVoiceId,
      activeLine: this.activeLine,
      commentaryFeed: this.commentaryFeed,
      postMatchPanelLines: this.postMatchPanelLines,
      postMatchLineIndex: this.postMatchLineIndex,
      socialPosts: this.socialPosts,
      nextScheduled: buildUpcomingSchedule(
        this.leagueState.season,
        this.leagueState.week,
        this.leagueState.matchInWeek,
        5,
        targets.weeksTarget,
      ),
    };
  }

  public getUIState(): LeagueUIState {
    return {
      ready: this.ready,
      leagueState: this.leagueState,
      athletes: this.athletes,
      matches: this.matches,
      memory: this.memory,
      fantasy: this.fantasy,
      persistentFans: this.persistentFans,
      snapshot: this.getSnapshot(),
      simSpeed: this.simSpeed,
      paused: this.paused,
      fastForwarding: this.fastForwardInProgress,
      voiceEnabled: this.speechManager.isEnabled(),
      sfxEnabled: this.audioEngine.isEnabled(),
      catchupReport: this.catchupReport,
      broadcastConfig: { ...this.broadcastConfig },
      fantasyLocked: this.phase === 'live_match',
      commercialFeed: this.commercialFeed,
    };
  }

  private notify(): void {
    const state = this.getUIState();
    this.listeners.forEach((l) => l(state));
  }

  private setRefereeSignal(
    signal: RefereeSignalType,
    label: string,
    detail: string,
    faction: FactionId | null,
    holdSec: number,
    whistlePattern?: 'kickoff' | 'warning' | 'engagement' | 'overtime' | 'var' | 'final',
    varInfo?: { triggered: boolean; summary: string | null },
  ): void {
    this.refereeState = {
      signal,
      label,
      detail,
      faction,
      updatedAt: Date.now(),
      observationOnly: true,
      varTriggered: varInfo ? varInfo.triggered : this.refereeState.varTriggered,
      varSummary: varInfo ? varInfo.summary : this.refereeState.varSummary,
    };
    this.refereeSignalHoldSec = holdSec;
    if (whistlePattern) {
      this.audioEngine.playRefereeWhistle(whistlePattern);
    }
  }

  private getCommentaryContext(
    overrides?: {
      standings?: Record<FactionId, FactionStanding>;
      coaches?: Record<FactionId, CoachState>;
      season?: number;
      week?: number;
      matchInWeek?: number;
      isSeasonFinale?: boolean;
      seasonChampion?: { season: number; champion: FactionId; points: number } | null;
    },
  ): CommentaryContext {
    return {
      season: overrides?.season ?? this.leagueState.season,
      week: overrides?.week ?? this.leagueState.week,
      matchInWeek: overrides?.matchInWeek ?? this.leagueState.matchInWeek,
      standings: overrides?.standings ?? this.leagueState.standings,
      coaches: overrides?.coaches ?? this.leagueState.coaches,
      athletes: this.athletes,
      memory: this.memory,
      recentArchives: this.matches.slice(0, 10),
      isSeasonFinale: overrides?.isSeasonFinale,
      seasonChampion: overrides?.seasonChampion,
    };
  }

  private safeRunCommentary<T>(label: string, fn: () => T, fallback: T): T {
    try {
      const result = fn();
      broadcastHealthMonitor.markCommentaryHealthy();
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      broadcastHealthMonitor.recordCommentaryFailure(`${label}: ${msg}`);
      return fallback;
    }
  }

  private pushCommentary(line: CommentaryLine): void {
    this.safeRunCommentary(
      'enqueue_commentary',
      () => {
        const tagged: CommentaryLine = line.matchId
          ? line
          : { ...line, matchId: this.currentCommentaryMatchId };
        this.speechManager.enqueue(tagged);
      },
      undefined,
    );
  }

  private pushSocial(posts: SocialPost[]): void {
    if (posts.length === 0) return;
    this.socialPosts = [...posts, ...this.socialPosts].slice(0, 45);
  }

  private persistState(newMatches: MatchArchiveRecord[]): void {
    leagueDB
      .saveBundle(
        this.leagueState,
        this.athletes,
        this.memory,
        this.fantasy,
        newMatches,
        this.persistentFans,
      )
      .then((ok) => {
        const st = leagueDB.getStatus();
        broadcastHealthMonitor.updatePersistenceStatus(
          ok,
          st.lastSuccessfulSaveAt,
          st.backend,
          st.lastError,
          st.saveFailures,
          this.matches.length,
          st.estimatedDbSizeKB,
        );
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Persistence save rejected';
        const st = leagueDB.getStatus();
        broadcastHealthMonitor.updatePersistenceStatus(
          false,
          null,
          'memory',
          msg,
          st.saveFailures + 1,
          this.matches.length,
          st.estimatedDbSizeKB,
        );
      });
  }

  public async initialize(): Promise<void> {
    const persisted = await leagueDB.loadAll();
    if (persisted) {
      this.leagueState = persisted.leagueState;
      this.athletes = persisted.athletes;
      this.matches = persisted.matches;
      this.memory = persisted.commentatorMemory;
      ensureIndividualMemories(this.memory);
      this.fantasy = persisted.fantasyState;
      this.persistentFans = ensurePersistentFans(persisted.persistentFans, this.athletes);

      if (this.leagueState.schedulePreset) {
        this.broadcastConfig.schedulePreset = this.leagueState.schedulePreset;
      }

      this.finalizedMatchIds.clear();
      for (const m of this.matches) {
        this.finalizedMatchIds.add(m.id);
      }

      // Offline catch-up simulation if user was away >= 90 seconds
      const elapsedMs = Date.now() - (this.leagueState.lastSavedAt || Date.now());
      if (elapsedMs >= 90_000) {
        const missedMatches = Math.min(12, Math.max(1, Math.floor(elapsedMs / 120_000)));
        this.fastForwardInProgress = true;
        try {
          const report = await this.simulateOfflineBatch(
            missedMatches,
            Math.round(elapsedMs / 60_000),
          );
          // In autonomous Broadcast Mode, never block OBS with a modal dialog
          this.catchupReport = this.broadcastConfig.broadcastMode ? null : report;
          if (this.broadcastConfig.broadcastMode && report.matchesSimulated > 0) {
            broadcastHealthMonitor.recordIncident(
              'browser_reload_recovery',
              `Recovered Eternal League after reload; headlessly caught up ${report.matchesSimulated} fixture(s).`,
              true,
            );
          }
        } finally {
          this.fastForwardInProgress = false;
        }
      }
    } else {
      await leagueDB.saveBundle(
        this.leagueState,
        this.athletes,
        this.memory,
        this.fantasy,
        [],
        this.persistentFans,
      );
      const st = leagueDB.getStatus();
      broadcastHealthMonitor.updatePersistenceStatus(
        true,
        st.lastSuccessfulSaveAt,
        st.backend,
        st.lastError,
        st.saveFailures,
        this.matches.length,
        st.estimatedDbSizeKB,
      );
    }

    this.ready = true;
    this.startNewPreMatch();
    this.notify();
  }

  public dismissCatchupReport(): void {
    this.catchupReport = null;
    this.notify();
  }

  /**
   * Simulates N upcoming matches headlessly at fixed 30Hz.
   * Serialized via fastForwardInProgress lock so concurrent triggers cannot overlap.
   */
  public async fastForwardMatches(count: number): Promise<boolean> {
    if (this.fastForwardInProgress) {
      return false;
    }
    this.fastForwardInProgress = true;
    this.speechManager.resetSession();
    this.activeSpeaker = null;
    this.activeLine = null;
    this.notify();

    try {
      const clamped = Math.max(1, Math.min(10, count));
      const report = await this.simulateOfflineBatch(clamped, 0);
      this.catchupReport = this.broadcastConfig.broadcastMode ? null : report;
      this.speechManager.resetSession();
      this.startNewPreMatch();
      return true;
    } finally {
      this.fastForwardInProgress = false;
      this.notify();
    }
  }

  public isFastForwardInProgress(): boolean {
    return this.fastForwardInProgress;
  }

  private getStableMatchIdForCurrentSlot(): string {
    const baseId = createStableMatchId(
      this.leagueState.season,
      this.leagueState.week,
      this.leagueState.matchInWeek,
    );
    if (!this.finalizedMatchIds.has(baseId)) {
      return baseId;
    }
    let suffix = 2;
    while (this.finalizedMatchIds.has(`${baseId}-R${suffix}`)) {
      suffix += 1;
    }
    return `${baseId}-R${suffix}`;
  }

  private async simulateOfflineBatch(
    matchCount: number,
    elapsedMinutes: number,
  ): Promise<OfflineCatchupReport> {
    const createdRecords: MatchArchiveRecord[] = [];
    const seasonTransitions: Array<{ season: number; champion: FactionId }> = [];
    let totalFantasyEarned = 0;

    for (let i = 0; i < matchCount; i++) {
      const matchId = this.getStableMatchIdForCurrentSlot();
      this.lockedKickoffFantasy = {
        matchId,
        rosterIds: [...this.fantasy.rosterIds],
        captainId: this.fantasy.captainId,
      };
      const { sim, archive } = runHeadlessMatch(
        matchId,
        this.leagueState.season,
        this.leagueState.week,
        this.leagueState.matchInWeek,
        this.athletes,
        this.leagueState.coaches,
        undefined,
        this.leagueState.standings,
      );

      const commitRes = this.commitMatchResults(sim, archive);
      if (commitRes.committed) {
        totalFantasyEarned += commitRes.fantasyEarned;
        if (commitRes.seasonChamp) {
          seasonTransitions.push(commitRes.seasonChamp);
        }
        createdRecords.push(archive);
      }
    }

    const ok = await leagueDB.saveBundle(
      this.leagueState,
      this.athletes,
      this.memory,
      this.fantasy,
      createdRecords,
      this.persistentFans,
    );
    const st = leagueDB.getStatus();
    broadcastHealthMonitor.updatePersistenceStatus(
      ok,
      st.lastSuccessfulSaveAt,
      st.backend,
      st.lastError,
      st.saveFailures,
      this.matches.length,
      st.estimatedDbSizeKB,
    );

    return {
      elapsedMinutes,
      matchesSimulated: createdRecords.length,
      records: createdRecords,
      fantasyPointsEarned: totalFantasyEarned,
      seasonTransitions,
    };
  }

  private createSimulationForCurrentSlot(): BattleSimulation {
    const matchId = this.getStableMatchIdForCurrentSlot();
    return new BattleSimulation(
      matchId,
      this.leagueState.season,
      this.leagueState.week,
      this.leagueState.matchInWeek,
      this.athletes,
      this.leagueState.coaches,
      undefined,
      this.leagueState.standings,
    );
  }

  private startNewPreMatch(): void {
    // Strictly terminate and invalidate any commentary/timers from the prior match
    this.speechManager.resetSession();
    this.activeSpeaker = null;
    this.activeVoiceId = null;
    this.activeLine = null;
    this.fanEventManager.clear();
    this.activeFanEvent = null;
    this.activeDisturbance = null;
    this.mikeCheck = createInactiveMikeCheckState();
    this.aftershowDebate = null;
    this.legendsFeature = null;

    this.sim = this.createSimulationForCurrentSlot();
    this.currentCommentaryMatchId = this.sim.matchId;
    this.simAccumulator = 0;
    this.currentMatchFinalized = false;
    this.overtimeAnnounced = false;
    this.lastObservedSimTick = 0;
    this.simStallWatchSec = 0;
    this.lastEliminationWallTime = Date.now();

    // Generate honest pre-match winner predictions for all 6 persistent voices
    this.currentMatchPredictions = generatePreMatchPredictions(
      this.leagueState.standings,
      this.leagueState.coaches,
      this.sim.seed,
    );

    this.phase = 'pre_match';
    if (this.broadcastConfig.operationMode === 'intermission') {
      this.setBroadcastSegment('intermission_slate');
      this.segmentCountdown = BROADCAST_DURATIONS.intermission_slate;
      this.phaseCountdown = this.segmentCountdown;
    } else if (this.broadcastConfig.operationMode === 'maintenance') {
      this.setBroadcastSegment('maintenance_slate');
      this.segmentCountdown = BROADCAST_DURATIONS.maintenance_slate;
      this.phaseCountdown = this.segmentCountdown;
    } else if (this.broadcastConfig.broadcastMode) {
      this.setBroadcastSegment('sportscenter_desk');
      this.segmentCountdown = BROADCAST_DURATIONS.sportscenter_desk;
      this.phaseCountdown = this.segmentCountdown;
    } else {
      this.setBroadcastSegment('pre_match_analysis');
      this.segmentCountdown = PRE_MATCH_SECONDS;
      this.phaseCountdown = PRE_MATCH_SECONDS;
    }

    this.recentElims = [];
    this.recentStrategicEvents = [];
    this.recentRefereeEvents = [];
    this.matchHighlights = [];
    this.pendingPostMatchScript = [];
    this.pendingPostMatchContext = null;
    this.pendingPostMatchArchive = null;
    this.lastWinner = null;
    this.lastMatchWasDraw = false;
    this.lastColorCallTime = 0;
    this.lastElimCallTime = -5;
    this.lastDoctrineCallTime = -6;
    this.postMatchPanelLines = [];
    this.postMatchLineIndex = -1;
    this.postMatchFinalLineId = null;
    this.postMatchSequenceComplete = true;
    this.postMatchElapsed = 0;

    this.setRefereeSignal(
      'play_on',
      'THE HAND · PRE-MATCH CHECK',
      `Officiating S${this.leagueState.season} W${this.leagueState.week} Match ${this.leagueState.matchInWeek} (Rules v1.1 · 42s Regulation).`,
      null,
      0,
      undefined,
      { triggered: false, summary: null },
    );

    if (this.broadcastConfig.operationMode === 'normal') {
      const ctx = this.getCommentaryContext();
      if (this.broadcastConfig.broadcastMode && this.broadcastSegment === 'sportscenter_desk') {
        const scLines = generateSportsCenterLines(
          this.leagueState.season,
          this.leagueState.week,
          this.leagueState.matchInWeek,
          this.leagueState.standings,
          this.memory,
          this.matches.slice(0, 8),
        ).map((line) => ({ ...line, matchId: this.currentCommentaryMatchId }));
        this.safeRunCommentary(
          'sportscenter_enqueue',
          () =>
            this.speechManager.enqueueSequence(scLines, {
              interrupt: true,
              guaranteed: false,
            }),
          undefined,
        );
      } else {
        const introLines = this.safeRunCommentary(
          'pre_match_intro',
          () =>
            this.commentaryProvider
              .generatePreMatchIntro(ctx)
              .map((line) => ({ ...line, matchId: this.currentCommentaryMatchId })),
          [],
        );
        if (introLines.length > 0) {
          this.safeRunCommentary(
            'pre_match_enqueue',
            () =>
              this.speechManager.enqueueSequence(introLines, {
                interrupt: true,
                guaranteed: false,
              }),
            undefined,
          );
        }
      }
      this.pushSocial(
        this.safeRunCommentary(
          'pre_match_social',
          () => this.commentaryProvider.generateSocialBurst({ type: 'pre_match' }, ctx),
          [],
        ),
      );
    }
    this.notify();
  }

  public skipPhase(): void {
    if (this.fastForwardInProgress) return;

    if (this.phase === 'pre_match') {
      this.beginLiveMatch();
    } else if (this.phase === 'post_match') {
      this.speechManager.resetSession();
      this.startNewPreMatch();
    } else if (this.phase === 'live_match') {
      // Complete current live match using the exact fixed 30Hz step loop
      while (!this.sim.finished) {
        this.sim.stepFixed();
      }
      this.simAccumulator = 0;
      this.concludeLiveMatch();
    }
  }

  private beginLiveMatch(): void {
    this.simAccumulator = 0;
    this.phase = 'live_match';
    this.lockedKickoffFantasy = {
      matchId: this.sim.matchId,
      rosterIds: [...this.fantasy.rosterIds],
      captainId: this.fantasy.captainId,
    };
    this.setBroadcastSegment('live_match');
    this.mikeCheck = createInactiveMikeCheckState();
    this.phaseCountdown = 0;
    this.segmentCountdown = 0;
    this.lastObservedSimTick = this.sim.tickCount;
    this.simStallWatchSec = 0;
    this.lastEliminationWallTime = Date.now();
    this.setRefereeSignal(
      'kickoff',
      'KICK-OFF · PLAY ON',
      'The Hand signals live three-way combat under Official Rules v1.1 (42s Regulation).',
      null,
      3.0,
      'kickoff',
    );
    this.notify();
  }

  private enterPostMatchSegment(segment: BroadcastSegment): void {
    this.setBroadcastSegment(segment);
    if (segment !== 'from_the_stands_feature') {
      this.mikeCheck = createInactiveMikeCheckState();
    }

    if (segment === 'referee_review') {
      this.segmentCountdown = BROADCAST_DURATIONS.referee_review;
      this.phaseCountdown = this.segmentCountdown;
      this.setRefereeSignal(
        'var_review',
        'OFFICIAL VAR REVIEW',
        this.refereeState.varSummary ??
          'The Hand verifies simultaneous collisions and interaction chains.',
        null,
        BROADCAST_DURATIONS.referee_review,
        'var',
      );
    } else if (segment === 'match_highlights') {
      this.segmentCountdown = BROADCAST_DURATIONS.match_highlights;
      this.phaseCountdown = this.segmentCountdown;
      this.setRefereeSignal(
        'play_on',
        'MATCH HIGHLIGHTS',
        'Reviewing decisive eliminations, indirect assists, and tactical pivots.',
        this.lastWinner,
        0,
      );
    } else if (segment === 'from_the_stands_feature') {
      this.segmentCountdown = BROADCAST_DURATIONS.from_the_stands_feature;
      this.phaseCountdown = this.segmentCountdown;
      const arch = this.pendingPostMatchArchive ?? this.lastArchive;
      const seed = (arch?.seed ?? this.sim.seed) + this.leagueState.totalMatchesCompleted * 31;
      const { interview, lines } = generateMikeCheckInterview(
        seed,
        this.currentCommentaryMatchId,
        arch?.season ?? this.leagueState.season,
        arch?.week ?? this.leagueState.week,
        this.persistentFans,
        this.leagueState.coaches,
        this.athletes,
        this.matches.slice(0, 8),
      );
      this.mikeCheck = interview;
      // Feature a cosmetic Kiss Cam / Fan Cam card alongside Mike Check
      this.activeFanEvent = this.fanEventManager.triggerFeatureEvent(
        Date.now(),
        {
          segment: 'from_the_stands_feature',
          matchClock: this.sim.clock,
          overtimeActive: false,
          aliveCounts: this.sim.getAliveCounts(),
          recentEliminationAgeSec: 10,
          refereeActive: false,
          crowdHype: 72,
          leaderFaction: this.getStandingsLeader(),
          fans: this.persistentFans,
          matchId: this.currentCommentaryMatchId,
        },
        seed % 2 === 0 ? 'kiss_cam' : undefined,
      );
      if (lines.length > 0) {
        this.safeRunCommentary(
          'mike_check_enqueue',
          () => this.speechManager.enqueueSequence(lines, { interrupt: true }),
          undefined,
        );
      }
      this.persistState([]);
    } else if (segment === 'post_match_discussion') {
      this.beginPostMatchDiscussionPlayback();
    } else if (segment === 'the_final_cut_debate') {
      this.segmentCountdown = BROADCAST_DURATIONS.the_final_cut_debate;
      this.phaseCountdown = this.segmentCountdown;
      const arch = this.pendingPostMatchArchive ?? this.lastArchive;
      if (arch) {
        const debate = generateAftershowDebate(
          arch,
          this.pendingPostMatchContext?.coaches ?? this.leagueState.coaches,
          this.memory,
        );
        this.aftershowDebate = debate.card;
        this.safeRunCommentary(
          'final_cut_enqueue',
          () => this.speechManager.enqueueSequence(debate.lines, { interrupt: true }),
          undefined,
        );
      }
    } else if (segment === 'rpsn_legends_feature') {
      this.segmentCountdown = BROADCAST_DURATIONS.rpsn_legends_feature;
      this.phaseCountdown = this.segmentCountdown;
      const seed = this.sim.seed + this.leagueState.totalMatchesCompleted * 47;
      const leg = generateLegendsFeature(this.athletes, this.memory, seed);
      this.legendsFeature = leg.feature;
      const tagged = leg.lines.map((l) => ({
        ...l,
        matchId: this.currentCommentaryMatchId,
      }));
      this.safeRunCommentary(
        'legends_enqueue',
        () => this.speechManager.enqueueSequence(tagged, { interrupt: true }),
        undefined,
      );
    } else if (segment === 'league_standings') {
      this.segmentCountdown = BROADCAST_DURATIONS.league_standings;
      this.phaseCountdown = this.segmentCountdown;
    } else if (segment === 'historical_statistics') {
      this.segmentCountdown = BROADCAST_DURATIONS.historical_statistics;
      this.phaseCountdown = this.segmentCountdown;
    } else if (segment === 'next_fixture_preview') {
      this.segmentCountdown = BROADCAST_DURATIONS.next_fixture_preview;
      this.phaseCountdown = this.segmentCountdown;
    }
    this.notify();
  }

  private beginPostMatchDiscussionPlayback(): void {
    this.setBroadcastSegment('post_match_discussion');
    this.postMatchElapsed = 0;
    const script = this.pendingPostMatchScript;
    this.postMatchFinalLineId = script[script.length - 1]?.id ?? null;
    this.postMatchSequenceComplete = script.length === 0;

    if (script.length > 0) {
      this.safeRunCommentary(
        'post_match_enqueue',
        () => this.speechManager.enqueueSequence(script, { interrupt: true }),
        undefined,
      );
    }

    const estSec = Math.max(
      POST_MATCH_WRAP_SECONDS,
      this.speechManager.getEstimatedRemainingMs() / 1000 + POST_MATCH_WRAP_SECONDS,
    );
    this.phaseCountdown = estSec;
    this.segmentCountdown = estSec;
  }

  private advancePostMatchBroadcastSegment(): void {
    if (!this.broadcastConfig.broadcastMode) {
      // Standard interactive mode keeps compact post-match flow (preserves Commentary Tests 1-5)
      if (this.broadcastSegment === 'referee_review') {
        this.enterPostMatchSegment('post_match_discussion');
      } else {
        this.startNewPreMatch();
      }
      return;
    }

    // Full 5-programme RPSN Television Network progression
    switch (this.broadcastSegment) {
      case 'referee_review':
        this.enterPostMatchSegment('match_highlights');
        break;
      case 'match_highlights':
        this.enterPostMatchSegment('from_the_stands_feature');
        break;
      case 'from_the_stands_feature':
        this.enterPostMatchSegment('post_match_discussion');
        break;
      case 'post_match_discussion':
        this.enterPostMatchSegment('the_final_cut_debate');
        break;
      case 'the_final_cut_debate':
        this.enterPostMatchSegment('rpsn_legends_feature');
        break;
      case 'rpsn_legends_feature':
        this.enterPostMatchSegment('league_standings');
        break;
      case 'league_standings':
        this.enterPostMatchSegment('historical_statistics');
        break;
      case 'historical_statistics':
        this.enterPostMatchSegment('next_fixture_preview');
        break;
      case 'next_fixture_preview':
      default:
        this.startNewPreMatch();
        break;
    }
  }

  private getStandingsLeader(): FactionId {
    const st = this.leagueState.standings;
    return [...FACTION_LIST].sort((a, b) => {
      if (st[b].points !== st[a].points) return st[b].points - st[a].points;
      if (st[b].wins !== st[a].wins) return st[b].wins - st[a].wins;
      return st[b].eliminations - st[a].eliminations;
    })[0];
  }

  /**
   * Called every render frame by BroadcastEngine.
   * Uses a fixed 30Hz timestep accumulator so rendering frame rate, camera selection,
   * broadcast overlays, and simulation speed NEVER alter simulation outcomes.
   */
  public tick(dt: number): void {
    if (!this.ready || this.paused || this.fastForwardInProgress) return;

    const clampedDt = Math.min(MAX_RENDER_FRAME_DT, Math.max(0, dt));

    // Expire transient referee gestures back to calm Play On during live match
    if (this.phase === 'live_match' && this.refereeSignalHoldSec > 0) {
      this.refereeSignalHoldSec = Math.max(0, this.refereeSignalHoldSec - clampedDt);
      if (
        this.refereeSignalHoldSec === 0 &&
        this.refereeState.signal !== 'play_on' &&
        this.refereeState.signal !== 'overtime'
      ) {
        this.refereeState = {
          ...this.refereeState,
          signal: this.sim.overtimeActive ? 'overtime' : 'play_on',
          label: this.sim.overtimeActive ? 'OVERTIME · ACTIVE COLLAPSE' : 'PLAY ON',
          detail: this.sim.overtimeActive
            ? 'Hexagonal arena boundary contracting.'
            : 'The Hand monitors Active Play engagement across all sectors.',
          faction: null,
          updatedAt: Date.now(),
        };
      }
    }

    if (
      this.broadcastConfig.operationMode === 'intermission' ||
      this.broadcastConfig.operationMode === 'maintenance'
    ) {
      broadcastHealthMonitor.recordPresentationTime(clampedDt);
      this.uiNotifyAccum += clampedDt;
      if (this.uiNotifyAccum >= 0.25) {
        this.uiNotifyAccum = 0;
        this.notify();
      }
      return;
    }

    // Animate Mike Check interview stage transitions (question -> answer -> wrap)
    if (this.mikeCheck.active && this.mikeCheck.durationSec > 0) {
      const mikeElapsed = (Date.now() - this.mikeCheck.startedAt) / 1000;
      if (mikeElapsed > this.mikeCheck.durationSec - 1.8) {
        this.mikeCheck.stage = 'wrap';
        this.mikeCheck.animation = 'signoff';
      } else if (mikeElapsed > 3.6) {
        this.mikeCheck.stage = 'answer';
        this.mikeCheck.animation = 'interviewing';
      } else {
        this.mikeCheck.stage = 'question';
        this.mikeCheck.animation = 'interviewing';
      }
    }

    if (this.phase === 'pre_match') {
      broadcastHealthMonitor.recordPresentationTime(clampedDt);
      this.segmentCountdown -= clampedDt;
      this.phaseCountdown = Math.max(0, this.segmentCountdown);
      if (this.segmentCountdown <= 0) {
        if (
          this.broadcastConfig.broadcastMode &&
          this.broadcastSegment === 'sportscenter_desk'
        ) {
          this.setBroadcastSegment('pre_match_analysis');
          this.segmentCountdown = BROADCAST_DURATIONS.pre_match_analysis;
          this.phaseCountdown = this.segmentCountdown;
          const ctx = this.getCommentaryContext();
          const introLines = this.safeRunCommentary(
            'pre_match_intro',
            () =>
              this.commentaryProvider
                .generatePreMatchIntro(ctx)
                .map((line) => ({ ...line, matchId: this.currentCommentaryMatchId })),
            [],
          );
          if (introLines.length > 0) {
            this.safeRunCommentary(
              'pre_match_enqueue',
              () =>
                this.speechManager.enqueueSequence(introLines, {
                  interrupt: true,
                  guaranteed: false,
                }),
              undefined,
            );
          }
          this.notify();
        } else if (
          this.broadcastConfig.broadcastMode &&
          this.broadcastSegment === 'pre_match_analysis'
        ) {
          this.setBroadcastSegment('team_introductions');
          this.segmentCountdown = BROADCAST_DURATIONS.team_introductions;
          this.phaseCountdown = this.segmentCountdown;
          this.notify();
        } else {
          this.beginLiveMatch();
        }
      }
    } else if (this.phase === 'live_match') {
      // Experimental competitive suspension flag (strictly OFF by default; zero impact when disabled)
      const suspendedByExperimentalDisturbance = Boolean(
        this.activeDisturbance?.competitiveSuspensionActive,
      );

      if (!suspendedByExperimentalDisturbance) {
        this.simAccumulator += clampedDt * this.simSpeed;

        let steps = 0;
        while (
          this.simAccumulator >= SIM_FIXED_DT &&
          !this.sim.finished &&
          steps < MAX_FIXED_STEPS_PER_FRAME
        ) {
          this.simAccumulator -= SIM_FIXED_DT;
          steps += 1;
          const res = this.sim.stepFixed();
          broadcastHealthMonitor.recordSimStep(SIM_FIXED_DT);

          if (!this.overtimeAnnounced && this.sim.overtimeActive) {
            this.overtimeAnnounced = true;
            this.setRefereeSignal(
              'overtime',
              'OVERTIME · ARENA COLLAPSE',
              'The Hand initiates hexagonal perimeter contraction (42s regulation expired).',
              null,
              4.0,
              'overtime',
            );
          }

          if (res.newRefereeEvents.length > 0) {
            this.handleLiveRefereeEvents(res.newRefereeEvents);
          }
          if (res.newEliminations.length > 0) {
            this.lastEliminationWallTime = Date.now();
            this.handleLiveEliminations(res.newEliminations);
          }
          if (res.newStrategicEvents.length > 0) {
            this.handleLiveStrategicEvents(res.newStrategicEvents);
          }
          if (res.finished) {
            this.simAccumulator = 0;
            this.concludeLiveMatch();
            break;
          }
        }
      }

      // Stalled-simulation watchdog (recovers automatically if accumulator/loop freezes for >6s)
      if (this.phase === 'live_match' && !suspendedByExperimentalDisturbance) {
        if (this.sim.tickCount === this.lastObservedSimTick) {
          this.simStallWatchSec += clampedDt;
          if (this.simStallWatchSec >= 6.0) {
            this.simStallWatchSec = 0;
            this.simAccumulator = SIM_FIXED_DT;
            broadcastHealthMonitor.markSimulationDegraded(
              `Simulation stall detected on ${this.sim.matchId}; nudged fixed 30Hz step loop.`,
            );
          }
        } else {
          this.lastObservedSimTick = this.sim.tickCount;
          this.simStallWatchSec = 0;
        }
      }

      // Periodic mid-match color commentary (with verified memory retrieval)
      if (
        this.phase === 'live_match' &&
        this.sim.clock - this.lastColorCallTime >= 11
      ) {
        this.lastColorCallTime = this.sim.clock;
        const ctx = this.getCommentaryContext();
        const line = this.safeRunCommentary(
          'mid_match_color',
          () => {
            const base = this.commentaryProvider.generateMidMatchColor(
              this.sim.clock,
              this.sim.getAliveCounts(),
              this.sim.overtimeActive,
              ctx,
            );
            if (!base) return null;
            const snippet = retrieveVerifiedMemorySnippet(
              this.memory,
              base.speaker,
              this.finalizedMatchIds,
            );
            if (snippet && Math.floor(this.sim.clock) % 2 === 0) {
              return {
                ...base,
                text: `${base.text} By the way, ${snippet}.`,
              };
            }
            return base;
          },
          null,
        );
        if (line) this.pushCommentary(line);
      }

      this.audioEngine.updateCrowdHype(this.sim.crowdHype);
    } else if (this.phase === 'post_match') {
      broadcastHealthMonitor.recordPresentationTime(clampedDt);
      if (this.broadcastSegment === 'post_match_discussion') {
        this.postMatchElapsed += clampedDt;

        if (this.postMatchSequenceComplete) {
          this.segmentCountdown -= clampedDt;
          this.phaseCountdown = Math.max(0, this.segmentCountdown);
          if (this.segmentCountdown <= 0) {
            this.advancePostMatchBroadcastSegment();
          }
        } else {
          const remainingSec =
            this.speechManager.getEstimatedRemainingMs() / 1000 +
            POST_MATCH_WRAP_SECONDS;
          this.phaseCountdown = Math.max(POST_MATCH_WRAP_SECONDS, remainingSec);
          this.segmentCountdown = this.phaseCountdown;

          // Absolute safety ceiling so background-throttled speech can never stall 24/7 broadcast
          if (this.postMatchElapsed >= POST_MATCH_MAX_SAFETY_SECONDS) {
            broadcastHealthMonitor.recordCommentaryFailure(
              'Post-match speech reached 90s safety ceiling; advanced broadcast cleanly.',
            );
            this.postMatchSequenceComplete = true;
            this.speechManager.resetSession();
            this.advancePostMatchBroadcastSegment();
          }
        }
      } else {
        this.segmentCountdown -= clampedDt;
        this.phaseCountdown = Math.max(0, this.segmentCountdown);
        if (this.segmentCountdown <= 0) {
          this.advancePostMatchBroadcastSegment();
        }
      }
    }

    // Cosmetic-only Living Crowd Fan Events & Rare Stylised Crowd Disturbances
    const nowMs = Date.now();
    const refBlocking =
      this.refereeState.signal === 'passivity_warning' ||
      this.refereeState.signal === 'engagement_order' ||
      this.refereeState.signal === 'var_review';
    const crowdTick = this.fanEventManager.tick(nowMs, {
      segment: this.broadcastSegment,
      matchClock: this.sim.clock,
      overtimeActive: this.sim.overtimeActive,
      aliveCounts: this.sim.getAliveCounts(),
      recentEliminationAgeSec: (nowMs - this.lastEliminationWallTime) / 1000,
      refereeActive: refBlocking,
      crowdHype: this.sim.crowdHype,
      leaderFaction: this.getStandingsLeader(),
      fans: this.persistentFans,
      matchId: this.sim.matchId,
    });
    this.activeFanEvent = crowdTick.fanEvent;
    this.activeDisturbance = crowdTick.disturbance;
    if (crowdTick.newFanIncident) {
      recordFanIncidentInVoiceMemories(
        this.memory,
        this.sim.matchId,
        crowdTick.newFanIncident.fanId,
        crowdTick.newFanIncident.fanName,
        crowdTick.newFanIncident.eventType,
        crowdTick.newFanIncident.summary,
      );
    }

    // Throttle React HUD notifications to ~12 Hz so UI stays razor-smooth without overhead
    this.uiNotifyAccum += clampedDt;
    if (this.uiNotifyAccum >= 0.085) {
      this.uiNotifyAccum = 0;
      this.notify();
    }
  }

  private handleLiveRefereeEvents(events: RefereeEvent[]): void {
    for (const ev of events) {
      this.recentRefereeEvents = [ev, ...this.recentRefereeEvents].slice(0, 10);
      const factionName = FACTIONS[ev.faction].teamName;
      if (ev.type === 'PASSIVITY_WARNING') {
        this.setRefereeSignal(
          'passivity_warning',
          `ACTIVE PLAY WARNING · ${FACTIONS[ev.faction].name.toUpperCase()}`,
          `${factionName} logged ${ev.inactiveSeconds.toFixed(1)}s passivity (Observation-only — no penalty).`,
          ev.faction,
          3.8,
          'warning',
        );
      } else if (ev.type === 'ENGAGEMENT_ORDER') {
        this.setRefereeSignal(
          'engagement_order',
          `ENGAGEMENT ORDER · ${FACTIONS[ev.faction].name.toUpperCase()}`,
          `The Hand beckons ${factionName} into active combat (${ev.inactiveSeconds.toFixed(1)}s stall; observation-only).`,
          ev.faction,
          4.5,
          'engagement',
        );
      } else if (ev.type === 'WARNING_CLEARED') {
        this.setRefereeSignal(
          this.sim.overtimeActive ? 'overtime' : 'play_on',
          `PLAY ON · ${FACTIONS[ev.faction].name.toUpperCase()} ENGAGED`,
          `${factionName} re-entered active combat cleanly.`,
          ev.faction,
          2.2,
        );
      }
    }
  }

  private handleLiveEliminations(events: EliminationEvent[]): void {
    const ctx = this.getCommentaryContext();

    for (const ev of events) {
      this.recentElims = [ev, ...this.recentElims].slice(0, 12);
      const isWipeout = ev.remainingCounts[ev.victimFaction] === 0;
      this.audioEngine.playElimination(ev.killerFaction, isWipeout);

      const shouldCall =
        isWipeout ||
        ev.killerMatchElims >= 3 ||
        this.sim.clock - this.lastElimCallTime >= 3.0;

      if (shouldCall) {
        this.lastElimCallTime = this.sim.clock;
        const call = this.safeRunCommentary(
          'elim_call',
          () => this.commentaryProvider.generateEliminationCall(ev, ctx),
          null,
        );
        if (call) this.pushCommentary(call);
      }

      const social = this.safeRunCommentary(
        'elim_social',
        () =>
          this.commentaryProvider.generateSocialBurst(
            { type: 'elimination', event: ev },
            ctx,
          ),
        [],
      );
      this.pushSocial(social);
    }
  }

  private handleLiveStrategicEvents(events: StrategicEvent[]): void {
    const ctx = this.getCommentaryContext();

    for (const ev of events) {
      this.recentStrategicEvents = [ev, ...this.recentStrategicEvents].slice(0, 16);

      const isHighImpact =
        ev.type === 'predator_eliminated' ||
        ev.type === 'premature_prey_wipe' ||
        ev.type === 'prey_restraint' ||
        ev.type === 'bait_success' ||
        ev.type === 'betrayal_launch' ||
        ev.type === 'desperate_survival';

      const canCallRoutine = this.sim.clock - this.lastDoctrineCallTime >= 6.5;
      if (!isHighImpact && !canCallRoutine) continue;

      const line = this.safeRunCommentary(
        'strategic_call',
        () => this.commentaryProvider.generateStrategicCall(ev, ctx),
        null,
      );
      if (line) {
        this.lastDoctrineCallTime = this.sim.clock;
        this.pushCommentary(line);
      }
    }
  }

  private buildMatchHighlights(
    sim: BattleSimulation,
    archive: MatchArchiveRecord,
  ): BroadcastHighlight[] {
    const list: BroadcastHighlight[] = [];
    const st = archive.strategicTelemetry;

    // 1. Decisive Turning Point
    list.push({
      id: `${archive.id}_hl_tp`,
      timeSec: archive.durationSeconds,
      category: archive.overtimeTriggered ? 'overtime_clutch' : 'turning_point',
      title: archive.isDraw
        ? 'OFFICIAL DRAW RULING'
        : `${FACTIONS[archive.winner!].teamName.toUpperCase()} VICTORY`,
      detail: archive.turningPoint,
      faction: archive.winner,
    });

    // 2. Match MVP Showcase
    list.push({
      id: `${archive.id}_hl_mvp`,
      timeSec: archive.durationSeconds,
      category: 'mvp',
      title: `MATCH MVP · ${archive.mvp.name.toUpperCase()}`,
      detail: `${archive.mvp.eliminations} eliminations · ${archive.mvp.fantasyPoints} Fantasy Pts (${archive.mvp.survived ? 'Survived to final whistle' : 'Fell in action'}).`,
      faction: archive.mvp.faction,
    });

    // 3. Top Indirect Assist / Strategic Trap
    if (st && st.indirectAssistRecords && st.indirectAssistRecords.length > 0) {
      const topAssist = st.indirectAssistRecords[0];
      list.push({
        id: `${archive.id}_hl_assist`,
        timeSec: topAssist.time,
        category: 'indirect_assist',
        title: `INDIRECT ASSIST · ${FACTIONS[topAssist.assistingFaction].name.toUpperCase()}`,
        detail: `${topAssist.initiatingAthleteName} (${topAssist.chainType.replace('_', ' ')}) set up ${topAssist.preyAthleteName}'s elimination of ${topAssist.pursuingPredatorName}.`,
        faction: topAssist.assistingFaction,
      });
    } else if (sim.eliminationsLog.length > 0) {
      const firstElim = sim.eliminationsLog[0];
      list.push({
        id: `${archive.id}_hl_first`,
        timeSec: Number(firstElim.time.toFixed(1)),
        category: 'first_blood',
        title: `FIRST ELIMINATION · ${firstElim.time.toFixed(1)}s`,
        detail: `${firstElim.killerName} (${FACTIONS[firstElim.killerFaction].name}) struck first against ${firstElim.victimName}.`,
        faction: firstElim.killerFaction,
      });
    }

    // 4. Primary Winning Doctrine / Counterplay
    if (archive.winner && st) {
      const doc = st.primaryDoctrine[archive.winner];
      list.push({
        id: `${archive.id}_hl_doc`,
        timeSec: archive.durationSeconds,
        category: 'turning_point',
        title: `WINNING DOCTRINE · ${DOCTRINE_PROFILES[doc].label.toUpperCase()}`,
        detail: `${FACTIONS[archive.winner].teamName} closed with ${archive.finalCounts[archive.winner]} survivor(s) and ${st.indirectAssists?.[archive.winner] ?? 0} indirect assist(s).`,
        faction: archive.winner,
      });
    }

    return list.slice(0, 4);
  }

  private evaluateVarReviewNeed(
    sim: BattleSimulation,
    archive: MatchArchiveRecord,
  ): { needed: boolean; summary: string | null } {
    const st = archive.strategicTelemetry;
    const simultaneousWipe = sim.factionEliminationBatches.some(
      (b) => b.factions.length >= 2,
    );
    const totalWarnings = st?.activePlay
      ? FACTION_LIST.reduce(
          (sum, f) =>
            sum +
            (st.activePlay?.[f]?.passivityWarnings ?? 0) +
            (st.activePlay?.[f]?.engagementOrders ?? 0),
          0,
        )
      : 0;
    const totalAssists = st?.indirectAssists
      ? st.indirectAssists.rock + st.indirectAssists.paper + st.indirectAssists.scissors
      : 0;

    if (archive.isDraw) {
      return {
        needed: true,
        summary: `Official VAR confirmed explicit ${archive.drawReason === 'arena_wipeout' ? 'complete arena wipeout' : 'overtime stalemate'} draw — zero fabricated winners.`,
      };
    }
    if (simultaneousWipe) {
      return {
        needed: true,
        summary: `The Hand reviewed simultaneous collision wipeout tick — two-stage resolution verified cleanly.`,
      };
    }
    if (totalWarnings > 0) {
      return {
        needed: true,
        summary: `Active Play Monitor logged ${totalWarnings} observation-only advisory event(s) during the match.`,
      };
    }
    if (totalAssists >= 2) {
      return {
        needed: true,
        summary: `Official interaction-chain review verified ${totalAssists} attributed indirect assist(s).`,
      };
    }
    return { needed: false, summary: null };
  }

  private concludeLiveMatch(): void {
    // Strictly refuse to finalise unfinished matches or commit the same match twice
    if (!this.sim.finished || this.currentMatchFinalized) {
      return;
    }

    const preliminaryArchive = this.sim.buildArchiveRecord(false, []);
    const commitRes = this.commitMatchResults(this.sim, preliminaryArchive);
    if (!commitRes.committed || !commitRes.completedFixture) {
      return;
    }

    const completed = commitRes.completedFixture;
    this.currentMatchFinalized = true;
    this.phase = 'post_match';
    this.lastWinner = preliminaryArchive.winner;
    this.lastMatchWasDraw = preliminaryArchive.isDraw;
    this.currentCommentaryMatchId = completed.matchId;

    // Build post-match commentary strictly from the completed fixture snapshot
    // (before coach adaptation and before season rollover resets standings).
    const ctx = this.getCommentaryContext({
      standings: completed.standings,
      coaches: completed.coaches,
      season: completed.season,
      week: completed.week,
      matchInWeek: completed.matchInWeek,
      isSeasonFinale: completed.isSeasonFinale,
      seasonChampion: completed.seasonChampion,
    });

    const victoryLine: CommentaryLine = this.safeRunCommentary(
      'victory_call',
      () => ({
        ...this.commentaryProvider.generateVictoryCall(preliminaryArchive, ctx),
        matchId: completed.matchId,
      }),
      {
        id: `${completed.matchId}_fallback_win`,
        matchId: completed.matchId,
        speaker: 'vance',
        speakerName: 'Vance Sterling',
        speakerRole: 'Play-by-Play',
        text: preliminaryArchive.headline,
        timestamp: Date.now(),
        priority: 'high',
      },
    );

    const panelLines: CommentaryLine[] = this.safeRunCommentary(
      'post_match_panel',
      () =>
        this.commentaryProvider
          .generatePostMatchPanel(preliminaryArchive, ctx)
          .map((l) => ({ ...l, matchId: completed.matchId })),
      [],
    );

    preliminaryArchive.postMatchSummary = panelLines.map(
      (l) => `${l.speakerName}: ${l.text}`,
    );
    this.lastArchive = preliminaryArchive;
    this.postMatchPanelLines = panelLines;
    this.postMatchLineIndex = -1;
    this.postMatchElapsed = 0;
    this.matchHighlights = this.buildMatchHighlights(this.sim, preliminaryArchive);

    const postMatchScript = [victoryLine, ...panelLines];
    this.pendingPostMatchScript = postMatchScript;
    this.pendingPostMatchContext = ctx;
    this.pendingPostMatchArchive = preliminaryArchive;

    const varCheck = this.evaluateVarReviewNeed(this.sim, preliminaryArchive);
    this.setRefereeSignal(
      'final_whistle',
      preliminaryArchive.isDraw
        ? 'FINAL WHISTLE · OFFICIAL DRAW'
        : `FINAL WHISTLE · ${FACTIONS[preliminaryArchive.winner!].teamName.toUpperCase()}`,
      preliminaryArchive.headline,
      preliminaryArchive.winner,
      3.5,
      'final',
      { triggered: varCheck.needed, summary: varCheck.summary },
    );

    this.pushSocial(
      this.safeRunCommentary(
        'victory_social',
        () =>
          this.commentaryProvider.generateSocialBurst(
            { type: 'victory', archive: preliminaryArchive },
            ctx,
          ),
        [],
      ),
    );
    this.audioEngine.playVictoryFanfare();

    // Broadcast Mode runs: referee_review (if applicable) -> match_highlights -> post_match_discussion -> standings -> history -> preview
    // Interactive Mode jumps straight into speech-completion-driven post_match_discussion
    if (this.broadcastConfig.broadcastMode) {
      if (varCheck.needed) {
        this.enterPostMatchSegment('referee_review');
      } else {
        this.enterPostMatchSegment('match_highlights');
      }
    } else {
      this.beginPostMatchDiscussionPlayback();
    }

    // Auto-save full state with resilient fallback + health tracking
    this.persistState([preliminaryArchive]);

    this.notify();
  }

  /**
   * Authoritative match finalisation entry point.
   * Guarantees:
   * - Unfinished simulations are rejected and never archived.
   * - Each completed match ID is committed at most once.
   * - Explicit draws are recorded honestly without fabricating a winning faction.
   * - Fantasy scoring uses the single authoritative calculation module.
   */
  public commitMatchResults(
    sim: BattleSimulation,
    archive: MatchArchiveRecord,
  ): MatchCommitResult {
    if (!sim.finished) {
      return {
        committed: false,
        fantasyEarned: 0,
        seasonChamp: null,
        commentaryStandings: this.leagueState.standings,
        completedFixture: null,
      };
    }

    if (this.finalizedMatchIds.has(archive.id)) {
      broadcastHealthMonitor.recordDuplicateCommitPrevented(archive.id);
      return {
        committed: false,
        fantasyEarned: 0,
        seasonChamp: null,
        commentaryStandings: this.leagueState.standings,
        completedFixture: null,
      };
    }

    this.finalizedMatchIds.add(archive.id);

    const completedSeason = this.leagueState.season;
    const completedWeek = this.leagueState.week;
    const completedMatchInWeek = this.leagueState.matchInWeek;

    const isDraw = archive.isDraw || archive.winner === null;
    const winner = archive.winner;
    const runnerUp = archive.runnerUp;
    const third = archive.thirdPlace;

    // 1. Update Faction Standings (Explicit Decisive vs Explicit Draw Rules)
    const st = this.leagueState.standings;
    for (const f of FACTION_LIST) {
      st[f].matches += 1;
      st[f].eliminations += archive.eliminationsByFaction[f];
      st[f].survivorsTotal += archive.finalCounts[f];

      if (isDraw) {
        st[f].winStreak = 0;
        if (archive.tiedFactions.includes(f)) {
          st[f].draws += 1;
          st[f].points += LEAGUE_SCORING_RULES.DRAW_TIED_POINTS;
        } else {
          st[f].losses += 1;
          st[f].thirdPlaces += 1;
          st[f].points += LEAGUE_SCORING_RULES.DRAW_ELIMINATED_POINTS;
        }
      } else if (f === winner) {
        st[f].wins += 1;
        st[f].points += LEAGUE_SCORING_RULES.DECISIVE_WIN_POINTS;
        st[f].winStreak += 1;
        if (st[f].winStreak > st[f].bestStreak) {
          st[f].bestStreak = st[f].winStreak;
        }
      } else {
        st[f].losses += 1;
        st[f].winStreak = 0;
        if (f === runnerUp) {
          st[f].secondPlaces += 1;
          st[f].points += LEAGUE_SCORING_RULES.DECISIVE_SECOND_POINTS;
        } else if (f === third) {
          st[f].thirdPlaces += 1;
          st[f].points += LEAGUE_SCORING_RULES.DECISIVE_THIRD_POINTS;
        }
      }
    }

    // 2. Update Athlete Career Stats & Unified Fantasy Scoring
    // Strictly evaluate against the immutable kickoff roster snapshot when locked
    const scoredRosterIds =
      this.lockedKickoffFantasy && this.lockedKickoffFantasy.matchId === archive.id
        ? this.lockedKickoffFantasy.rosterIds
        : this.fantasy.rosterIds;
    const scoredCaptainId =
      this.lockedKickoffFantasy && this.lockedKickoffFantasy.matchId === archive.id
        ? this.lockedKickoffFantasy.captainId
        : this.fantasy.captainId;
    if (this.lockedKickoffFantasy?.matchId === archive.id) {
      this.lockedKickoffFantasy = null;
    }

    const fantasyBreakdown: FantasyRosterState['lastMatchBreakdown'] = [];
    let fantasyEarned = 0;

    for (const liveAth of sim.athletes) {
      const profile = this.athletes.find((a) => a.id === liveAth.id);
      if (!profile) continue;

      const survived = liveAth.alive;
      const survivalSecs = survived ? sim.clock : (liveAth.eliminatedAt ?? 0);

      const baseScore = calculateAthleteMatchFantasyPoints({
        faction: liveAth.faction,
        matchElims: liveAth.matchElims,
        clutchElims: liveAth.clutchElims,
        alive: survived,
        eliminatedAt: liveAth.eliminatedAt,
        winner,
        isDraw,
      });

      profile.career.matchesPlayed += 1;
      if (!isDraw && winner !== null && liveAth.faction === winner) {
        profile.career.matchesWon += 1;
      }
      profile.career.eliminations += liveAth.matchElims;
      if (!survived) profile.career.eliminatedCount += 1;
      profile.career.survivalSeconds += survivalSecs;
      profile.career.clutchElims += liveAth.clutchElims;
      profile.career.fantasyPointsTotal += baseScore.totalPoints;
      if (liveAth.matchElims > profile.career.bestMatchElims) {
        profile.career.bestMatchElims = liveAth.matchElims;
      }
      if (archive.mvp.athleteId === profile.id) {
        profile.career.mvps += 1;
      }
      profile.career.currentKillStreak =
        liveAth.matchElims > 0 ? profile.career.currentKillStreak + liveAth.matchElims : 0;

      // Check Fantasy Roster membership using immutable kickoff snapshot
      if (scoredRosterIds.includes(profile.id)) {
        const isCap = scoredCaptainId === profile.id;
        const award = calculateRosterAthleteFantasyAward(baseScore, {
          matchElims: liveAth.matchElims,
          alive: survived,
          isCaptain: isCap,
          isMvp: archive.mvp.athleteId === profile.id,
          isDraw,
        });
        fantasyEarned += award.points;
        fantasyBreakdown.push({
          athleteId: profile.id,
          name: profile.name,
          faction: profile.faction,
          points: award.points,
          isCaptain: isCap,
          reason: award.reason,
        });
      }
    }

    this.fantasy.lastMatchPoints = fantasyEarned;
    this.fantasy.seasonPoints += fantasyEarned;
    this.fantasy.allTimePoints += fantasyEarned;
    this.fantasy.lastMatchBreakdown = fantasyBreakdown.sort(
      (a, b) => b.points - a.points,
    );
    this.fantasy.history = [
      {
        matchId: archive.id,
        season: archive.season,
        week: archive.week,
        points: fantasyEarned,
      },
      ...this.fantasy.history,
    ].slice(0, 30);

    // 3. Update Persistent Commentator Memory (Rivalries, Streaks, Draws, Records, Milestones)
    this.memory.totalMatchesCalled += 1;

    if (isDraw) {
      this.memory.allTimeDraws += 1;
      const tiedNames = archive.tiedFactions
        .map((f) => FACTIONS[f].teamName)
        .join(' & ');
      this.memory.milestones = [
        {
          id: `ms_${archive.id}_draw`,
          timestamp: Date.now(),
          season: archive.season,
          week: archive.week,
          category: 'draw' as const,
          summary:
            archive.drawReason === 'arena_wipeout'
              ? `Complete arena wipeout in S${archive.season} W${archive.week}! ${tiedNames} split the draw points with zero survivors.`
              : `Overtime deadlock draw in S${archive.season} W${archive.week} between ${tiedNames}.`,
        },
        ...this.memory.milestones,
      ].slice(0, 30);
    } else if (winner !== null) {
      this.memory.factionAllTimeWins[winner] += 1;

      if (
        !this.memory.longestWinStreak ||
        st[winner].winStreak > this.memory.longestWinStreak.streak
      ) {
        this.memory.longestWinStreak = {
          faction: winner,
          streak: st[winner].winStreak,
          season: archive.season,
        };
        if (st[winner].winStreak >= 3) {
          this.memory.milestones = [
            {
              id: `ms_${archive.id}_streak`,
              timestamp: Date.now(),
              season: archive.season,
              week: archive.week,
              category: 'streak' as const,
              summary: `${FACTIONS[winner].teamName} set a new Eternal League record with ${st[winner].winStreak} consecutive victories.`,
            },
            ...this.memory.milestones,
          ].slice(0, 30);
        }
      }
    }

    if (
      !this.memory.highestSingleMatchElims ||
      archive.mvp.eliminations > this.memory.highestSingleMatchElims.eliminations
    ) {
      this.memory.highestSingleMatchElims = {
        athleteId: archive.mvp.athleteId,
        name: archive.mvp.name,
        faction: archive.mvp.faction,
        eliminations: archive.mvp.eliminations,
        season: archive.season,
      };
      if (archive.mvp.eliminations >= 4) {
        this.memory.milestones = [
          {
            id: `ms_${archive.id}_mvp`,
            timestamp: Date.now(),
            season: archive.season,
            week: archive.week,
            category: 'mvp' as const,
            summary: `${archive.mvp.name} (${FACTIONS[archive.mvp.faction].name}) logged a record ${archive.mvp.eliminations} eliminations in a single match.`,
          },
          ...this.memory.milestones,
        ].slice(0, 30);
      }
    }

    // Track athlete-vs-athlete rivalries from eliminationsLog
    for (const ev of sim.eliminationsLog) {
      const aFirst = ev.killerId < ev.victimId;
      const key = aFirst
        ? `${ev.killerId}__${ev.victimId}`
        : `${ev.victimId}__${ev.killerId}`;
      const existing = this.memory.rivalries[key];
      if (!existing) {
        this.memory.rivalries[key] = {
          key,
          athleteAId: aFirst ? ev.killerId : ev.victimId,
          athleteAName: aFirst ? ev.killerName : ev.victimName,
          athleteAFaction: aFirst ? ev.killerFaction : ev.victimFaction,
          athleteBId: aFirst ? ev.victimId : ev.killerId,
          athleteBName: aFirst ? ev.victimName : ev.killerName,
          athleteBFaction: aFirst ? ev.victimFaction : ev.killerFaction,
          aOverB: aFirst ? 1 : 0,
          bOverA: aFirst ? 0 : 1,
          lastMatchId: archive.id,
        };
      } else {
        if (aFirst) existing.aOverB += 1;
        else existing.bOverA += 1;
        existing.lastMatchId = archive.id;
      }
    }

    // 3b. Update Individual Persistent Commentator & Pundit Memories strictly from real archive
    recordCompletedMatchInVoiceMemories(
      this.memory,
      archive,
      this.currentMatchPredictions,
    );

    // Capture completed fixture standings & coach tactics BEFORE coach adaptation
    // and BEFORE advancing/resetting to the next season.
    const completedStandings = cloneStandings(st);
    const completedCoaches = cloneCoaches(this.leagueState.coaches);

    // 4. Adapt AI Coaches for the next fixture (passing completed opponent coaches for counter-doctrine learning)
    for (const f of FACTION_LIST) {
      this.leagueState.coaches[f] = adaptCoachAfterMatch(
        this.leagueState.coaches[f],
        archive,
        st,
        completedCoaches,
      );
    }

    // 5. Archive match & Advance Infinite Season Schedule (preserving active season's locked length!)
    this.matches = [archive, ...this.matches].slice(0, 120);
    this.leagueState.totalMatchesCompleted += 1;

    const activeTargets = getActiveSeasonTargets(this.leagueState);
    let seasonChamp: { season: number; champion: FactionId } | null = null;
    let seasonChampionDetail: {
      season: number;
      champion: FactionId;
      points: number;
    } | null = null;
    let isSeasonRollover = false;

    this.leagueState.matchInWeek += 1;
    if (this.leagueState.matchInWeek > MATCHES_PER_WEEK) {
      this.leagueState.matchInWeek = 1;
      this.leagueState.week += 1;
      if (this.leagueState.week > activeTargets.weeksTarget) {
        isSeasonRollover = true;
        // Crown Season Champion, record multi-season Coach Learning Snapshots, and launch next infinite season!
        const champ = [...FACTION_LIST].sort((a, b) => {
          if (st[b].points !== st[a].points) return st[b].points - st[a].points;
          if (st[b].wins !== st[a].wins) return st[b].wins - st[a].wins;
          return st[b].eliminations - st[a].eliminations;
        })[0];
        const champPts = st[champ].points;
        seasonChamp = { season: completedSeason, champion: champ };
        seasonChampionDetail = {
          season: completedSeason,
          champion: champ,
          points: champPts,
        };
        this.memory.seasonChampions.unshift({
          season: completedSeason,
          winner: champ,
          points: champPts,
        });
        this.memory.milestones = [
          {
            id: `ms_${archive.id}_champ`,
            timestamp: Date.now(),
            season: completedSeason,
            week: activeTargets.weeksTarget,
            category: 'season_champ' as const,
            summary: `${FACTIONS[champ].teamName} crowned Season ${completedSeason} Eternal Champions with ${champPts} points!`,
          },
          ...this.memory.milestones,
        ].slice(0, 30);

        for (const f of FACTION_LIST) {
          this.leagueState.coaches[f] = recordCoachSeasonSnapshot(
            this.leagueState.coaches[f],
            completedSeason,
            this.leagueState.totalMatchesCompleted,
          );
        }

        // Apply configured TV Schedule preset ONLY when launching the new season
        const nextSeasonTargets = resolveSeasonTargetsForNewSeason(
          this.broadcastConfig.schedulePreset,
        );
        this.leagueState.season += 1;
        this.leagueState.week = 1;
        this.leagueState.schedulePreset = this.broadcastConfig.schedulePreset;
        this.leagueState.currentSeasonMatchesTarget = nextSeasonTargets.matchesTarget;
        this.leagueState.currentSeasonWeeksTarget = nextSeasonTargets.weeksTarget;
        this.leagueState.standings = createInitialStandings();
        this.fantasy.seasonPoints = 0;
      }
    }

    // 6. Update 180 Persistent Adult Fans (attendance, coach opinions, season rollovers)
    updatePersistentFansAfterMatch(this.persistentFans, archive, isSeasonRollover);

    const completedFixture: CompletedFixtureSnapshot = {
      matchId: archive.id,
      season: completedSeason,
      week: completedWeek,
      matchInWeek: completedMatchInWeek,
      standings: completedStandings,
      coaches: completedCoaches,
      archive,
      isSeasonFinale: seasonChampionDetail !== null,
      seasonChampion: seasonChampionDetail,
    };

    this.leagueState.lastSavedAt = Date.now();
    return {
      committed: true,
      fantasyEarned,
      seasonChamp,
      commentaryStandings: completedStandings,
      completedFixture,
    };
  }

  // --- User Controls ---
  public setSimSpeed(speed: number): void {
    this.simSpeed = speed;
    this.notify();
  }

  public togglePause(): void {
    this.paused = !this.paused;
    this.notify();
  }

  public toggleVoice(): void {
    const next = !this.speechManager.isEnabled();
    this.speechManager.setEnabled(next);
    this.notify();
  }

  public toggleSfx(): void {
    const next = !this.audioEngine.isEnabled();
    this.audioEngine.setEnabled(next);
    this.notify();
  }

  // --- Fantasy Roster Management ---
  public isFantasyLocked(): boolean {
    return this.phase === 'live_match';
  }

  public getLockedKickoffFantasy(): {
    matchId: string;
    rosterIds: readonly string[];
    captainId: string | null;
  } | null {
    return this.lockedKickoffFantasy;
  }

  public toggleFantasyAthlete(athleteId: string): { ok: boolean; error?: string } {
    if (this.phase === 'live_match') {
      return {
        ok: false,
        error: 'Fantasy roster is locked during live match play. Edits reopen after the final whistle.',
      };
    }

    const idx = this.fantasy.rosterIds.indexOf(athleteId);
    if (idx >= 0) {
      const next = this.fantasy.rosterIds.filter((id) => id !== athleteId);
      this.fantasy.rosterIds = next;
      if (this.fantasy.captainId === athleteId) {
        this.fantasy.captainId = next[0] ?? null;
      }
      leagueDB.saveFantasyOnly(this.fantasy).catch(() => {});
      this.notify();
      return { ok: true };
    }

    if (this.fantasy.rosterIds.length >= 6) {
      return { ok: false, error: 'Roster full (max 6 athletes). Remove one first.' };
    }

    const athlete = this.athletes.find((a) => a.id === athleteId);
    if (!athlete) return { ok: false, error: 'Athlete not found.' };

    const usedSalary = this.fantasy.rosterIds.reduce((sum, id) => {
      const p = this.athletes.find((a) => a.id === id);
      return sum + (p?.salary ?? 0);
    }, 0);

    if (usedSalary + athlete.salary > this.fantasy.salaryCap) {
      return {
        ok: false,
        error: `Exceeds ${this.fantasy.salaryCap}M salary cap (${usedSalary + athlete.salary}M needed).`,
      };
    }

    this.fantasy.rosterIds = [...this.fantasy.rosterIds, athleteId];
    if (!this.fantasy.captainId) {
      this.fantasy.captainId = athleteId;
    }
    leagueDB.saveFantasyOnly(this.fantasy).catch(() => {});
    this.notify();
    return { ok: true };
  }

  public setFantasyCaptain(athleteId: string): { ok: boolean; error?: string } {
    if (this.phase === 'live_match') {
      return {
        ok: false,
        error: 'Fantasy captain is locked during live match play.',
      };
    }
    if (!this.fantasy.rosterIds.includes(athleteId)) {
      return { ok: false, error: 'Athlete is not on your active roster.' };
    }
    this.fantasy.captainId = athleteId;
    leagueDB.saveFantasyOnly(this.fantasy).catch(() => {});
    this.notify();
    return { ok: true };
  }

  public async resetLeague(): Promise<void> {
    if (this.fastForwardInProgress) return;
    this.speechManager.resetSession();
    this.activeSpeaker = null;
    this.activeVoiceId = null;
    this.activeLine = null;
    await leagueDB.resetAll();
    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    const targets = resolveSeasonTargetsForNewSeason(this.broadcastConfig.schedulePreset);
    this.leagueState.schedulePreset = this.broadcastConfig.schedulePreset;
    this.leagueState.currentSeasonMatchesTarget = targets.matchesTarget;
    this.leagueState.currentSeasonWeeksTarget = targets.weeksTarget;
    this.memory = createInitialCommentatorMemory();
    ensureIndividualMemories(this.memory);
    this.fantasy = createInitialFantasyState(this.athletes);
    this.lockedKickoffFantasy = null;
    this.persistentFans = ensurePersistentFans(null, this.athletes);
    this.matches = [];
    this.finalizedMatchIds.clear();
    this.currentMatchFinalized = false;
    this.simAccumulator = 0;
    this.lastWinner = null;
    this.lastMatchWasDraw = false;
    this.lastArchive = null;
    this.commentaryFeed = [];
    this.recentStrategicEvents = [];
    this.recentRefereeEvents = [];
    this.matchHighlights = [];
    this.socialPosts = [];
    this.catchupReport = null;
    this.aftershowDebate = null;
    this.legendsFeature = null;
    this.mikeCheck = createInactiveMikeCheckState();
    await leagueDB.saveBundle(
      this.leagueState,
      this.athletes,
      this.memory,
      this.fantasy,
      [],
      this.persistentFans,
    );
    this.startNewPreMatch();
    this.notify();
  }

  public dispose(): void {
    this.speechManager.resetSession();
    this.audioEngine.dispose();
  }
}
