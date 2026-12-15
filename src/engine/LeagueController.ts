import {
  AthleteProfile,
  BroadcastPhase,
  CoachState,
  CommentaryLine,
  CommentatorId,
  CommentatorMemory,
  EliminationEvent,
  FactionId,
  FactionStanding,
  FantasyRosterState,
  LeaguePersistentState,
  LiveMatchSnapshot,
  MatchArchiveRecord,
  OfflineCatchupReport,
  SocialPost,
  StrategicEvent,
} from '../types/league';
import { StadiumAudioEngine } from './audio/stadiumAudio';
import { ProceduralCommentaryProvider } from './commentary/proceduralProvider';
import { SpeechManager, SpeechManagerOptions } from './commentary/speechManager';
import { CommentaryContext, ICommentaryProvider } from './commentary/types';
import { leagueDB } from './persistence/db';
import {
  BattleSimulation,
  runHeadlessMatch,
  SIM_FIXED_DT,
} from './simulation/battleSim';
import { adaptCoachAfterMatch } from './simulation/coachAI';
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
  WEEKS_PER_SEASON,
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
  snapshot: LiveMatchSnapshot;
  simSpeed: number;
  paused: boolean;
  fastForwarding: boolean;
  voiceEnabled: boolean;
  sfxEnabled: boolean;
  catchupReport: OfflineCatchupReport | null;
}

type StateListener = (state: LeagueUIState) => void;

const PRE_MATCH_SECONDS = 5.5;
const POST_MATCH_WRAP_SECONDS = 2.5;
const POST_MATCH_MAX_SAFETY_SECONDS = 90.0;
const MAX_RENDER_FRAME_DT = 0.1;
const MAX_FIXED_STEPS_PER_FRAME = 12;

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
  const cloneOne = (c: CoachState): CoachState => ({
    ...c,
    personality: { ...c.personality },
    learning: {
      ...c.learning,
      doctrinePreference: { ...c.learning.doctrinePreference },
      formationPreference: { ...c.learning.formationPreference },
      doctrineUsageCount: { ...c.learning.doctrineUsageCount },
      doctrineWinCount: { ...c.learning.doctrineWinCount },
      vsOpponentDoctrineBias: { ...c.learning.vsOpponentDoctrineBias },
    },
    recentResults: c.recentResults.map((r) => ({ ...r })),
  });
  return {
    rock: cloneOne(coaches.rock),
    paper: cloneOne(coaches.paper),
    scissors: cloneOne(coaches.scissors),
  };
}

export class LeagueController {
  private leagueState: LeaguePersistentState;
  private athletes: AthleteProfile[];
  private matches: MatchArchiveRecord[] = [];
  private memory: CommentatorMemory;
  private fantasy: FantasyRosterState;

  private sim: BattleSimulation;
  private simAccumulator = 0;
  private phase: BroadcastPhase = 'pre_match';
  private phaseCountdown = PRE_MATCH_SECONDS;
  private simSpeed = 1;
  private paused = false;
  private ready = false;
  private fastForwardInProgress = false;
  private currentMatchFinalized = false;
  private finalizedMatchIds = new Set<string>();

  private commentaryProvider: ICommentaryProvider = new ProceduralCommentaryProvider();
  private speechManager: SpeechManager;
  private audioEngine = new StadiumAudioEngine();

  private currentCommentaryMatchId = '';
  private activeSpeaker: CommentatorId | null = null;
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
  private lastWinner: FactionId | null = null;
  private lastMatchWasDraw = false;
  private lastArchive: MatchArchiveRecord | null = null;
  private lastColorCallTime = 0;
  private lastElimCallTime = -5;
  private lastDoctrineCallTime = -6;
  private catchupReport: OfflineCatchupReport | null = null;

  private listeners = new Set<StateListener>();
  private uiNotifyAccum = 0;

  constructor(speechOptions?: SpeechManagerOptions) {
    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    this.memory = createInitialCommentatorMemory();
    this.fantasy = createInitialFantasyState(this.athletes);

    this.speechManager = new SpeechManager(
      {
        onStart: (speaker, line) => {
          // Strict cross-match guard: ignore any line not belonging to active fixture
          if (line.matchId && line.matchId !== this.currentCommentaryMatchId) {
            return;
          }
          this.activeSpeaker = speaker;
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
          if (
            this.phase === 'post_match' &&
            this.postMatchFinalLineId !== null &&
            line.id === this.postMatchFinalLineId
          ) {
            this.postMatchSequenceComplete = true;
            this.phaseCountdown = POST_MATCH_WRAP_SECONDS;
          }
          this.notify();
        },
      },
      speechOptions,
    );

    this.sim = this.createSimulationForCurrentSlot();
    this.currentCommentaryMatchId = this.sim.matchId;
  }

  public getSpeechManager(): SpeechManager {
    return this.speechManager;
  }

  public setCommentaryProvider(provider: ICommentaryProvider): void {
    this.commentaryProvider = provider;
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getUIState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): LiveMatchSnapshot {
    return {
      matchId: this.sim.matchId,
      seed: this.sim.seed,
      arenaVersion: this.sim.arenaVersion,
      season: this.leagueState.season,
      week: this.leagueState.week,
      matchInWeek: this.leagueState.matchInWeek,
      phase: this.phase,
      phaseCountdown: Math.max(0, this.phaseCountdown),
      matchClock: this.sim.clock,
      overtimeRadius: this.sim.overtimeRadius,
      overtimeActive: this.sim.overtimeActive,
      crowdHype: this.sim.crowdHype,
      counts: this.sim.getAliveCounts(),
      eliminations: this.sim.getEliminationCounts(),
      athletes: this.sim.athletes,
      recentEliminations: this.recentElims,
      strategicStates: this.sim.getStrategicSnapshots(),
      recentStrategicEvents: this.recentStrategicEvents,
      lastWinner: this.lastWinner,
      lastMatchWasDraw: this.lastMatchWasDraw,
      lastArchive: this.lastArchive,
      activeSpeaker: this.activeSpeaker,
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
      snapshot: this.getSnapshot(),
      simSpeed: this.simSpeed,
      paused: this.paused,
      fastForwarding: this.fastForwardInProgress,
      voiceEnabled: this.speechManager.isEnabled(),
      sfxEnabled: this.audioEngine.isEnabled(),
      catchupReport: this.catchupReport,
    };
  }

  private notify(): void {
    const state = this.getUIState();
    this.listeners.forEach((l) => l(state));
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

  private pushCommentary(line: CommentaryLine): void {
    const tagged: CommentaryLine = line.matchId
      ? line
      : { ...line, matchId: this.currentCommentaryMatchId };
    this.speechManager.enqueue(tagged);
  }

  private pushSocial(posts: SocialPost[]): void {
    if (posts.length === 0) return;
    this.socialPosts = [...posts, ...this.socialPosts].slice(0, 45);
  }

  public async initialize(): Promise<void> {
    const persisted = await leagueDB.loadAll();
    if (persisted) {
      this.leagueState = persisted.leagueState;
      this.athletes = persisted.athletes;
      this.matches = persisted.matches;
      this.memory = persisted.commentatorMemory;
      this.fantasy = persisted.fantasyState;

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
          this.catchupReport = await this.simulateOfflineBatch(
            missedMatches,
            Math.round(elapsedMs / 60_000),
          );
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
      this.catchupReport = report;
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

    await leagueDB.saveBundle(
      this.leagueState,
      this.athletes,
      this.memory,
      this.fantasy,
      createdRecords,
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
    this.activeLine = null;

    this.sim = this.createSimulationForCurrentSlot();
    this.currentCommentaryMatchId = this.sim.matchId;
    this.simAccumulator = 0;
    this.currentMatchFinalized = false;
    this.phase = 'pre_match';
    this.phaseCountdown = PRE_MATCH_SECONDS;
    this.recentElims = [];
    this.recentStrategicEvents = [];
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

    const ctx = this.getCommentaryContext();
    const introLines = this.commentaryProvider
      .generatePreMatchIntro(ctx)
      .map((line) => ({ ...line, matchId: this.currentCommentaryMatchId }));
    this.speechManager.enqueueSequence(introLines, {
      interrupt: true,
      guaranteed: false,
    });
    this.pushSocial(
      this.commentaryProvider.generateSocialBurst({ type: 'pre_match' }, ctx),
    );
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
    this.phaseCountdown = 0;
    this.audioEngine.playWhistle();
    this.notify();
  }

  /**
   * Called every render frame by BroadcastEngine.
   * Uses a fixed 30Hz timestep accumulator so rendering frame rate, camera selection,
   * and simulation speed NEVER alter simulation outcomes.
   */
  public tick(dt: number): void {
    if (!this.ready || this.paused || this.fastForwardInProgress) return;

    const clampedDt = Math.min(MAX_RENDER_FRAME_DT, Math.max(0, dt));

    if (this.phase === 'pre_match') {
      this.phaseCountdown -= clampedDt;
      if (this.phaseCountdown <= 0) {
        this.beginLiveMatch();
      }
    } else if (this.phase === 'live_match') {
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
        if (res.newEliminations.length > 0) {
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

      // Periodic mid-match color commentary
      if (
        this.phase === 'live_match' &&
        this.sim.clock - this.lastColorCallTime >= 11
      ) {
        this.lastColorCallTime = this.sim.clock;
        const ctx = this.getCommentaryContext();
        const line = this.commentaryProvider.generateMidMatchColor(
          this.sim.clock,
          this.sim.getAliveCounts(),
          this.sim.overtimeActive,
          ctx,
        );
        this.pushCommentary(line);
      }

      this.audioEngine.updateCrowdHype(this.sim.crowdHype);
    } else if (this.phase === 'post_match') {
      this.postMatchElapsed += clampedDt;

      if (this.postMatchSequenceComplete) {
        this.phaseCountdown -= clampedDt;
        if (this.phaseCountdown <= 0) {
          this.startNewPreMatch();
        }
      } else {
        // Keep HUD countdown aligned with remaining speech/visual duration; never cut off analyst turns early
        const remainingSec =
          this.speechManager.getEstimatedRemainingMs() / 1000 +
          POST_MATCH_WRAP_SECONDS;
        this.phaseCountdown = Math.max(POST_MATCH_WRAP_SECONDS, remainingSec);

        // Absolute safety ceiling so background-throttled timers can never stall the broadcast
        if (this.postMatchElapsed >= POST_MATCH_MAX_SAFETY_SECONDS) {
          this.postMatchSequenceComplete = true;
          this.startNewPreMatch();
        }
      }
    }

    // Throttle React HUD notifications to ~12 Hz so UI stays razor-smooth without overhead
    this.uiNotifyAccum += clampedDt;
    if (this.uiNotifyAccum >= 0.085) {
      this.uiNotifyAccum = 0;
      this.notify();
    }
  }

  private handleLiveEliminations(events: EliminationEvent[]): void {
    const ctx = this.getCommentaryContext();

    for (const ev of events) {
      this.recentElims = [ev, ...this.recentElims].slice(0, 12);
      const isWipeout = ev.remainingCounts[ev.victimFaction] === 0;
      this.audioEngine.playElimination(ev.killerFaction, isWipeout);

      // Call urgent wipeouts, multi-kills, or spaced eliminations
      const shouldCall =
        isWipeout ||
        ev.killerMatchElims >= 3 ||
        this.sim.clock - this.lastElimCallTime >= 3.0;

      if (shouldCall) {
        this.lastElimCallTime = this.sim.clock;
        const call = this.commentaryProvider.generateEliminationCall(ev, ctx);
        this.pushCommentary(call);
      }

      const social = this.commentaryProvider.generateSocialBurst(
        { type: 'elimination', event: ev },
        ctx,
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

      const line = this.commentaryProvider.generateStrategicCall(ev, ctx);
      if (line) {
        this.lastDoctrineCallTime = this.sim.clock;
        this.pushCommentary(line);
      }
    }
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

    const victoryLine: CommentaryLine = {
      ...this.commentaryProvider.generateVictoryCall(preliminaryArchive, ctx),
      matchId: completed.matchId,
    };
    const panelLines: CommentaryLine[] = this.commentaryProvider
      .generatePostMatchPanel(preliminaryArchive, ctx)
      .map((l) => ({ ...l, matchId: completed.matchId }));

    preliminaryArchive.postMatchSummary = panelLines.map(
      (l) => `${l.speakerName}: ${l.text}`,
    );
    this.lastArchive = preliminaryArchive;

    this.postMatchPanelLines = panelLines;
    this.postMatchLineIndex = -1;
    this.postMatchElapsed = 0;

    // Schedule victory announcement followed by ALL 5 analyst turns using
    // speech-completion-driven guaranteed sequencing (never dropped by live queue limits).
    const postMatchScript = [victoryLine, ...panelLines];
    this.postMatchFinalLineId =
      postMatchScript[postMatchScript.length - 1]?.id ?? null;
    this.postMatchSequenceComplete = postMatchScript.length === 0;

    this.speechManager.enqueueSequence(postMatchScript, { interrupt: true });
    this.phaseCountdown = Math.max(
      POST_MATCH_WRAP_SECONDS,
      this.speechManager.getEstimatedRemainingMs() / 1000 +
        POST_MATCH_WRAP_SECONDS,
    );

    this.pushSocial(
      this.commentaryProvider.generateSocialBurst(
        { type: 'victory', archive: preliminaryArchive },
        ctx,
      ),
    );
    this.audioEngine.playVictoryFanfare();

    // Auto-save full state to IndexedDB
    leagueDB
      .saveBundle(
        this.leagueState,
        this.athletes,
        this.memory,
        this.fantasy,
        [preliminaryArchive],
      )
      .catch(() => {});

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

      // Check Fantasy Roster membership using unified award calculator
      if (this.fantasy.rosterIds.includes(profile.id)) {
        const isCap = this.fantasy.captainId === profile.id;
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

    // Capture completed fixture standings & coach tactics BEFORE coach adaptation
    // and BEFORE advancing/resetting to the next season.
    const completedStandings = cloneStandings(st);
    const completedCoaches = cloneCoaches(this.leagueState.coaches);

    // 4. Adapt AI Coaches for the next fixture (passing completed opponent coaches for matchup learning)
    for (const f of FACTION_LIST) {
      this.leagueState.coaches[f] = adaptCoachAfterMatch(
        this.leagueState.coaches[f],
        archive,
        st,
        completedCoaches,
      );
    }

    // 5. Archive match & Advance Infinite Season Schedule
    this.matches = [archive, ...this.matches].slice(0, 120);
    this.leagueState.totalMatchesCompleted += 1;

    let seasonChamp: { season: number; champion: FactionId } | null = null;
    let seasonChampionDetail: {
      season: number;
      champion: FactionId;
      points: number;
    } | null = null;
    this.leagueState.matchInWeek += 1;
    if (this.leagueState.matchInWeek > MATCHES_PER_WEEK) {
      this.leagueState.matchInWeek = 1;
      this.leagueState.week += 1;
      if (this.leagueState.week > WEEKS_PER_SEASON) {
        // Crown Season Champion and launch next infinite season!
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
            week: WEEKS_PER_SEASON,
            category: 'season_champ' as const,
            summary: `${FACTIONS[champ].teamName} crowned Season ${completedSeason} Eternal Champions with ${champPts} points!`,
          },
          ...this.memory.milestones,
        ].slice(0, 30);

        this.leagueState.season += 1;
        this.leagueState.week = 1;
        this.leagueState.standings = createInitialStandings();
        this.fantasy.seasonPoints = 0;
      }
    }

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
  public toggleFantasyAthlete(athleteId: string): { ok: boolean; error?: string } {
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

  public setFantasyCaptain(athleteId: string): void {
    if (!this.fantasy.rosterIds.includes(athleteId)) return;
    this.fantasy.captainId = athleteId;
    leagueDB.saveFantasyOnly(this.fantasy).catch(() => {});
    this.notify();
  }

  public async resetLeague(): Promise<void> {
    if (this.fastForwardInProgress) return;
    this.speechManager.resetSession();
    this.activeSpeaker = null;
    this.activeLine = null;
    await leagueDB.resetAll();
    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    this.memory = createInitialCommentatorMemory();
    this.fantasy = createInitialFantasyState(this.athletes);
    this.matches = [];
    this.finalizedMatchIds.clear();
    this.currentMatchFinalized = false;
    this.simAccumulator = 0;
    this.lastWinner = null;
    this.lastMatchWasDraw = false;
    this.lastArchive = null;
    this.commentaryFeed = [];
    this.recentStrategicEvents = [];
    this.socialPosts = [];
    this.catchupReport = null;
    await leagueDB.saveBundle(
      this.leagueState,
      this.athletes,
      this.memory,
      this.fantasy,
      [],
    );
    this.startNewPreMatch();
    this.notify();
  }

  public dispose(): void {
    this.speechManager.resetSession();
    this.audioEngine.dispose();
  }
}
