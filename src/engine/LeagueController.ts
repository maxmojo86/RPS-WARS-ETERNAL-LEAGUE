import {
  AthleteProfile,
  BroadcastPhase,
  CommentaryLine,
  CommentatorId,
  CommentatorMemory,
  EliminationEvent,
  FactionId,
  FantasyRosterState,
  LeaguePersistentState,
  LiveMatchSnapshot,
  MatchArchiveRecord,
  OfflineCatchupReport,
  SocialPost,
} from '../types/league';
import { StadiumAudioEngine } from './audio/stadiumAudio';
import { ProceduralCommentaryProvider } from './commentary/proceduralProvider';
import { SpeechManager } from './commentary/speechManager';
import { CommentaryContext, ICommentaryProvider } from './commentary/types';
import { leagueDB } from './persistence/db';
import { BattleSimulation, runHeadlessMatch } from './simulation/battleSim';
import { adaptCoachAfterMatch } from './simulation/coachAI';
import {
  buildUpcomingSchedule,
  createInitialAthletes,
  createInitialCommentatorMemory,
  createInitialFantasyState,
  createInitialLeagueState,
  createInitialStandings,
  FACTION_LIST,
  FACTIONS,
  MATCHES_PER_WEEK,
  WEEKS_PER_SEASON,
} from './simulation/leagueData';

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
  voiceEnabled: boolean;
  sfxEnabled: boolean;
  catchupReport: OfflineCatchupReport | null;
}

type StateListener = (state: LeagueUIState) => void;

const PRE_MATCH_SECONDS = 5.5;
const POST_MATCH_SECONDS = 24.0;

export class LeagueController {
  private leagueState: LeaguePersistentState;
  private athletes: AthleteProfile[];
  private matches: MatchArchiveRecord[] = [];
  private memory: CommentatorMemory;
  private fantasy: FantasyRosterState;

  private sim: BattleSimulation;
  private phase: BroadcastPhase = 'pre_match';
  private phaseCountdown = PRE_MATCH_SECONDS;
  private simSpeed = 1;
  private paused = false;
  private ready = false;

  private commentaryProvider: ICommentaryProvider = new ProceduralCommentaryProvider();
  private speechManager: SpeechManager;
  private audioEngine = new StadiumAudioEngine();

  private activeSpeaker: CommentatorId | null = null;
  private activeLine: CommentaryLine | null = null;
  private commentaryFeed: CommentaryLine[] = [];
  private postMatchPanelLines: CommentaryLine[] = [];
  private postMatchLineIndex = 0;
  private postMatchLineTimer = 0;
  private socialPosts: SocialPost[] = [];
  private recentElims: EliminationEvent[] = [];
  private lastWinner: FactionId | null = null;
  private lastArchive: MatchArchiveRecord | null = null;
  private lastColorCallTime = 0;
  private lastElimCallTime = -5;
  private catchupReport: OfflineCatchupReport | null = null;

  private listeners = new Set<StateListener>();
  private uiNotifyAccum = 0;

  constructor() {
    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    this.memory = createInitialCommentatorMemory();
    this.fantasy = createInitialFantasyState(this.athletes);

    this.speechManager = new SpeechManager({
      onStart: (speaker, line) => {
        this.activeSpeaker = speaker;
        this.activeLine = line;
        this.notify();
      },
      onEnd: () => {
        this.activeSpeaker = null;
        this.notify();
      },
    });

    this.sim = this.createSimulationForCurrentSlot();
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
      lastWinner: this.lastWinner,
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
      voiceEnabled: this.speechManager.isEnabled(),
      sfxEnabled: this.audioEngine.isEnabled(),
      catchupReport: this.catchupReport,
    };
  }

  private notify(): void {
    const state = this.getUIState();
    this.listeners.forEach((l) => l(state));
  }

  private getCommentaryContext(): CommentaryContext {
    return {
      season: this.leagueState.season,
      week: this.leagueState.week,
      matchInWeek: this.leagueState.matchInWeek,
      standings: this.leagueState.standings,
      coaches: this.leagueState.coaches,
      athletes: this.athletes,
      memory: this.memory,
      recentArchives: this.matches.slice(0, 10),
    };
  }

  private pushCommentary(line: CommentaryLine): void {
    this.commentaryFeed = [line, ...this.commentaryFeed].slice(0, 40);
    this.speechManager.enqueue(line);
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

      // Offline catch-up simulation if user was away >= 90 seconds
      const elapsedMs = Date.now() - (this.leagueState.lastSavedAt || Date.now());
      if (elapsedMs >= 90_000) {
        const missedMatches = Math.min(12, Math.max(1, Math.floor(elapsedMs / 120_000)));
        this.catchupReport = await this.simulateOfflineBatch(
          missedMatches,
          Math.round(elapsedMs / 60_000),
        );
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

  public async fastForwardMatches(count: number): Promise<void> {
    const clamped = Math.max(1, Math.min(10, count));
    const report = await this.simulateOfflineBatch(clamped, 0);
    this.catchupReport = report;
    this.speechManager.clearQueue();
    this.startNewPreMatch();
    this.notify();
  }

  private async simulateOfflineBatch(
    matchCount: number,
    elapsedMinutes: number,
  ): Promise<OfflineCatchupReport> {
    const createdRecords: MatchArchiveRecord[] = [];
    const seasonTransitions: Array<{ season: number; champion: FactionId }> = [];
    let totalFantasyEarned = 0;

    for (let i = 0; i < matchCount; i++) {
      const matchId = `m_${Date.now()}_${this.leagueState.totalMatchesCompleted + 1}`;
      const { sim, archive } = runHeadlessMatch(
        matchId,
        this.leagueState.season,
        this.leagueState.week,
        this.leagueState.matchInWeek,
        this.athletes,
        this.leagueState.coaches,
      );

      const { fantasyEarned, seasonChamp } = this.commitMatchResults(sim, archive);
      totalFantasyEarned += fantasyEarned;
      if (seasonChamp) {
        seasonTransitions.push(seasonChamp);
      }
      createdRecords.push(archive);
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
      matchesSimulated: matchCount,
      records: createdRecords,
      fantasyPointsEarned: totalFantasyEarned,
      seasonTransitions,
    };
  }

  private createSimulationForCurrentSlot(): BattleSimulation {
    const matchId = `m_${Date.now()}_${this.leagueState.totalMatchesCompleted + 1}`;
    return new BattleSimulation(
      matchId,
      this.leagueState.season,
      this.leagueState.week,
      this.leagueState.matchInWeek,
      this.athletes,
      this.leagueState.coaches,
    );
  }

  private startNewPreMatch(): void {
    this.sim = this.createSimulationForCurrentSlot();
    this.phase = 'pre_match';
    this.phaseCountdown = PRE_MATCH_SECONDS;
    this.recentElims = [];
    this.lastWinner = null;
    this.lastColorCallTime = 0;
    this.lastElimCallTime = -5;
    this.postMatchPanelLines = [];
    this.postMatchLineIndex = 0;

    const ctx = this.getCommentaryContext();
    const introLines = this.commentaryProvider.generatePreMatchIntro(ctx);
    introLines.forEach((line) => this.pushCommentary(line));
    this.pushSocial(
      this.commentaryProvider.generateSocialBurst({ type: 'pre_match' }, ctx),
    );
    this.notify();
  }

  public skipPhase(): void {
    if (this.phase === 'pre_match') {
      this.beginLiveMatch();
    } else if (this.phase === 'post_match') {
      this.speechManager.clearQueue();
      this.startNewPreMatch();
    } else if (this.phase === 'live_match') {
      // Fast-complete current live match
      let guard = 0;
      while (!this.sim.finished && guard < 2400) {
        this.sim.step(1 / 30);
        guard += 1;
      }
      this.concludeLiveMatch();
    }
  }

  private beginLiveMatch(): void {
    this.phase = 'live_match';
    this.phaseCountdown = 0;
    this.audioEngine.playWhistle();
    this.notify();
  }

  /**
   * Called every render frame by BroadcastEngine.
   */
  public tick(dt: number): void {
    if (!this.ready || this.paused) return;

    const scaledDt = dt * this.simSpeed;

    if (this.phase === 'pre_match') {
      this.phaseCountdown -= dt;
      if (this.phaseCountdown <= 0) {
        this.beginLiveMatch();
      }
    } else if (this.phase === 'live_match') {
      // Sub-step physics at high speeds for stability
      const subSteps = Math.max(1, Math.ceil(this.simSpeed));
      const subDt = scaledDt / subSteps;

      for (let s = 0; s < subSteps; s++) {
        const res = this.sim.step(subDt);
        if (res.newEliminations.length > 0) {
          this.handleLiveEliminations(res.newEliminations);
        }
        if (res.finished) {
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
      this.phaseCountdown -= dt;
      this.postMatchLineTimer += dt;

      // Step through the 3-analyst post-match debate turns
      if (
        this.postMatchLineIndex + 1 < this.postMatchPanelLines.length &&
        this.postMatchLineTimer >= 4.4
      ) {
        this.postMatchLineTimer = 0;
        this.postMatchLineIndex += 1;
        this.pushCommentary(this.postMatchPanelLines[this.postMatchLineIndex]);
      }

      if (this.phaseCountdown <= 0) {
        this.speechManager.clearQueue();
        this.startNewPreMatch();
      }
    }

    // Throttle React HUD notifications to ~12 Hz so UI stays razor-smooth without overhead
    this.uiNotifyAccum += dt;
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

  private concludeLiveMatch(): void {
    this.phase = 'post_match';
    this.phaseCountdown = POST_MATCH_SECONDS;
    this.lastWinner = this.sim.winner ?? 'rock';

    const preliminaryArchive = this.sim.buildArchiveRecord(false, []);
    this.commitMatchResults(this.sim, preliminaryArchive);

    const ctx = this.getCommentaryContext();
    const victoryLine = this.commentaryProvider.generateVictoryCall(
      preliminaryArchive,
      ctx,
    );
    const panelLines = this.commentaryProvider.generatePostMatchPanel(
      preliminaryArchive,
      ctx,
    );

    preliminaryArchive.postMatchSummary = panelLines.map(
      (l) => `${l.speakerName}: ${l.text}`,
    );
    this.lastArchive = preliminaryArchive;

    this.postMatchPanelLines = panelLines;
    this.postMatchLineIndex = 0;
    this.postMatchLineTimer = -2.2; // Give victory call a moment before panel turn 1

    this.pushCommentary(victoryLine);
    if (panelLines[0]) {
      this.pushCommentary(panelLines[0]);
    }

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

  private commitMatchResults(
    sim: BattleSimulation,
    archive: MatchArchiveRecord,
  ): {
    fantasyEarned: number;
    seasonChamp: { season: number; champion: FactionId } | null;
  } {
    const winner = archive.winner;
    const runnerUp = archive.runnerUp;
    const third = archive.thirdPlace;

    // 1. Update Faction Standings
    const st = this.leagueState.standings;
    for (const f of FACTION_LIST) {
      st[f].matches += 1;
      st[f].eliminations += archive.eliminationsByFaction[f];
      st[f].survivorsTotal += archive.finalCounts[f];
      if (f === winner) {
        st[f].wins += 1;
        st[f].points += 3;
        st[f].winStreak += 1;
        if (st[f].winStreak > st[f].bestStreak) {
          st[f].bestStreak = st[f].winStreak;
        }
      } else {
        st[f].losses += 1;
        st[f].winStreak = 0;
        if (f === runnerUp) {
          st[f].secondPlaces += 1;
          st[f].points += 1;
        } else if (f === third) {
          st[f].thirdPlaces += 1;
        }
      }
    }

    // 2. Update Athlete Career Stats & Fantasy Scoring
    const perfMap = new Map(archive.topPerformers.map((p) => [p.athleteId, p]));
    const fantasyBreakdown: FantasyRosterState['lastMatchBreakdown'] = [];
    let fantasyEarned = 0;

    for (const liveAth of sim.athletes) {
      const profile = this.athletes.find((a) => a.id === liveAth.id);
      if (!profile) continue;

      const survived = liveAth.alive;
      const survivalSecs = survived ? sim.clock : (liveAth.eliminatedAt ?? 0);
      const winBonus = liveAth.faction === winner ? 8 : 0;
      const survivalBonus = survived ? 10 : Math.floor(survivalSecs / 8);
      const pts =
        liveAth.matchElims * 6 +
        survivalBonus +
        winBonus +
        liveAth.clutchElims * 4;

      profile.career.matchesPlayed += 1;
      if (liveAth.faction === winner) profile.career.matchesWon += 1;
      profile.career.eliminations += liveAth.matchElims;
      if (!survived) profile.career.eliminatedCount += 1;
      profile.career.survivalSeconds += survivalSecs;
      profile.career.clutchElims += liveAth.clutchElims;
      profile.career.fantasyPointsTotal += pts;
      if (liveAth.matchElims > profile.career.bestMatchElims) {
        profile.career.bestMatchElims = liveAth.matchElims;
      }
      if (archive.mvp.athleteId === profile.id) {
        profile.career.mvps += 1;
      }
      profile.career.currentKillStreak =
        liveAth.matchElims > 0 ? profile.career.currentKillStreak + liveAth.matchElims : 0;

      // Check Fantasy Roster membership
      if (this.fantasy.rosterIds.includes(profile.id)) {
        const isCap = this.fantasy.captainId === profile.id;
        const finalPts = isCap ? pts * 2 : pts;
        fantasyEarned += finalPts;
        const reasonParts: string[] = [];
        if (liveAth.matchElims > 0) reasonParts.push(`${liveAth.matchElims} elim`);
        if (survived) reasonParts.push('survived');
        if (liveAth.faction === winner) reasonParts.push('win bonus');
        if (perfMap.has(profile.id) && archive.mvp.athleteId === profile.id) {
          reasonParts.push('MVP');
        }
        fantasyBreakdown.push({
          athleteId: profile.id,
          name: profile.name,
          faction: profile.faction,
          points: finalPts,
          isCaptain: isCap,
          reason: reasonParts.join(' · ') || 'participation',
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

    // 3. Update Persistent Commentator Memory (Rivalries, Streaks, Records, Milestones)
    this.memory.totalMatchesCalled += 1;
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
            id: `ms_${Date.now()}_streak`,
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
            id: `ms_${Date.now()}_mvp`,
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

    // 4. Adapt AI Coaches for the next fixture
    for (const f of FACTION_LIST) {
      this.leagueState.coaches[f] = adaptCoachAfterMatch(
        this.leagueState.coaches[f],
        archive,
        st,
      );
    }

    // 5. Archive match & Advance Infinite Season Schedule
    this.matches = [archive, ...this.matches].slice(0, 120);
    this.leagueState.totalMatchesCompleted += 1;

    let seasonChamp: { season: number; champion: FactionId } | null = null;
    this.leagueState.matchInWeek += 1;
    if (this.leagueState.matchInWeek > MATCHES_PER_WEEK) {
      this.leagueState.matchInWeek = 1;
      this.leagueState.week += 1;
      if (this.leagueState.week > WEEKS_PER_SEASON) {
        // Crown Season Champion and launch next infinite season!
        const champ = [...FACTION_LIST].sort((a, b) => {
          if (st[b].points !== st[a].points) return st[b].points - st[a].points;
          return st[b].eliminations - st[a].eliminations;
        })[0];
        const champPts = st[champ].points;
        seasonChamp = { season: this.leagueState.season, champion: champ };
        this.memory.seasonChampions.unshift({
          season: this.leagueState.season,
          winner: champ,
          points: champPts,
        });
        this.memory.milestones = [
          {
            id: `ms_${Date.now()}_champ`,
            timestamp: Date.now(),
            season: this.leagueState.season,
            week: WEEKS_PER_SEASON,
            category: 'season_champ' as const,
            summary: `${FACTIONS[champ].teamName} crowned Season ${this.leagueState.season} Eternal Champions with ${champPts} points!`,
          },
          ...this.memory.milestones,
        ].slice(0, 30);

        this.leagueState.season += 1;
        this.leagueState.week = 1;
        this.leagueState.standings = createInitialStandings();
        this.fantasy.seasonPoints = 0;
      }
    }

    this.leagueState.lastSavedAt = Date.now();
    return { fantasyEarned, seasonChamp };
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
    this.speechManager.clearQueue();
    await leagueDB.resetAll();
    this.athletes = createInitialAthletes();
    this.leagueState = createInitialLeagueState();
    this.memory = createInitialCommentatorMemory();
    this.fantasy = createInitialFantasyState(this.athletes);
    this.matches = [];
    this.commentaryFeed = [];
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
    this.speechManager.clearQueue();
    this.audioEngine.dispose();
  }
}
