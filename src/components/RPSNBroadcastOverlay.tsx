import { LeagueUIState } from '../engine/LeagueController';
import { RPSN_PROGRAMMES } from '../engine/broadcast/programmeDirector';
import { ALL_BROADCAST_VOICES } from '../engine/broadcast/punditEngine';
import { DOCTRINE_PROFILES, TACTIC_PROFILES } from '../engine/simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { BroadcastSegment, KissCamOutcome } from '../types/league';
import {
  PROGRAMME_SPONSOR_PREPOSITIONS,
  type ActiveStadiumSignageVisual,
} from '../shared/fanzoneTypes';

interface RPSNBroadcastOverlayProps {
  uiState: LeagueUIState;
  webglHealthy: boolean;
  onExitBroadcast?: () => void;
}

const SEGMENT_LABELS: Record<BroadcastSegment, string> = {
  sportscenter_desk: 'SPORTSCENTER DESK',
  pre_match_analysis: 'PRE-MATCH ANALYSIS',
  team_introductions: 'TEAM INTRODUCTIONS',
  live_match: 'LIVE MATCH',
  referee_review: 'OFFICIAL VAR REVIEW',
  match_highlights: 'MATCH HIGHLIGHTS',
  from_the_stands_feature: 'FROM THE STANDS',
  post_match_discussion: 'ANALYST DESK',
  the_final_cut_debate: 'THE FINAL CUT',
  rpsn_legends_feature: 'RPSN LEGENDS',
  league_standings: 'LEAGUE STANDINGS',
  historical_statistics: 'ETERNAL LEAGUE STATS',
  next_fixture_preview: 'NEXT FIXTURE PREVIEW',
  intermission_slate: 'INTERMISSION',
  maintenance_slate: 'SCHEDULED MAINTENANCE',
};

const KISS_CAM_STAMPS: Record<KissCamOutcome, { label: string; color: string }> = {
  kiss: { label: 'KISS CONFIRMED', color: '#EC4899' },
  declined_awkward: { label: 'AWKWARDLY DECLINED', color: '#F59E0B' },
  declined_rival: { label: 'RIVALRY REJECTED', color: '#EF4444' },
  high_five: { label: 'FRIENDLY HIGH-FIVE', color: '#38BDF8' },
};

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function RPSNLogoSVG({
  programmeTitle,
  accentHex,
  programmeSponsor,
  preposition,
}: {
  programmeTitle: string;
  accentHex: string;
  programmeSponsor?: ActiveStadiumSignageVisual | null;
  preposition?: string;
}) {
  return (
    <div
      className="flex items-center gap-2.5 bg-[#090f1c]/95 border rounded-md px-3 py-1.5 shadow-xl"
      style={{ borderColor: `${accentHex}99` }}
    >
      <img
        src="/assets/tesseract-emblem.png"
        alt="The Tesseract Official Emblem"
        className="w-8 h-8 object-contain shrink-0"
      />
      <div className="leading-none">
        <div className="font-display text-base font-black tracking-[0.12em] text-white">
          {programmeTitle}
        </div>
        {programmeSponsor ? (
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="text-[9px] font-bold tracking-[0.12em] uppercase text-slate-400">
              {preposition ?? 'Presented by'}
            </span>
            <span
              className="text-[10px] font-black tracking-[0.12em] uppercase"
              style={{ color: programmeSponsor.accentHex || accentHex }}
            >
              {programmeSponsor.brandName}
            </span>
          </div>
        ) : (
          <div
            className="text-[9px] font-bold tracking-[0.18em] uppercase mt-0.5"
            style={{ color: accentHex }}
          >
            THE TESSERACT · ETERNAL LEAGUE · RULES v1.1
          </div>
        )}
      </div>
      {programmeSponsor?.assetUrl && (
        <img
          src={programmeSponsor.assetUrl}
          alt={programmeSponsor.brandName}
          className="h-7 max-w-[76px] object-contain pl-2 border-l border-slate-700/80 shrink-0"
        />
      )}
    </div>
  );
}

export function RPSNBroadcastOverlay({
  uiState,
  webglHealthy,
  onExitBroadcast,
}: RPSNBroadcastOverlayProps) {
  const { snapshot, leagueState, memory, athletes, matches, broadcastConfig, persistentFans } =
    uiState;
  const {
    refereeState,
    activeFanEvent,
    activeDisturbance,
    mikeCheck,
    aftershowDebate,
    legendsFeature,
    broadcastSegment,
    segmentCountdown,
    activeProgramme,
  } = snapshot;

  const programmeMeta = RPSN_PROGRAMMES[activeProgramme] ?? RPSN_PROGRAMMES.matchday;
  const programmeSponsor =
    uiState.commercialFeed?.programmeSponsors?.[activeProgramme] ?? null;
  const lowerThirdSponsor =
    uiState.commercialFeed?.stadiumSignage?.find(
      (s) => s.stadiumPlacement === 'lower_third',
    ) ?? null;

  const showRefereeGraphic =
    broadcastSegment === 'live_match' &&
    (refereeState.signal === 'kickoff' ||
      refereeState.signal === 'passivity_warning' ||
      refereeState.signal === 'engagement_order' ||
      refereeState.signal === 'overtime' ||
      refereeState.signal === 'var_review' ||
      refereeState.signal === 'final_whistle');

  const sortedStandings = [...FACTION_LIST].sort((a, b) => {
    const sa = leagueState.standings[a];
    const sb = leagueState.standings[b];
    if (sb.points !== sa.points) return sb.points - sa.points;
    if (sb.wins !== sa.wins) return sb.wins - sa.wins;
    return sb.eliminations - sa.eliminations;
  });

  const tickerItems: string[] = [];
  tickerItems.push(
    `NOW AIRING: ${programmeMeta.title} · ${programmeMeta.tagline.toUpperCase()}`,
  );
  if (snapshot.lastArchive) {
    tickerItems.push(`LATEST FINAL: ${snapshot.lastArchive.headline}`);
  }
  const leader = sortedStandings[0];
  tickerItems.push(
    `SEASON ${leagueState.season} (${snapshot.seasonMatchesTarget}-MATCH SCHEDULE) LEADER: ${FACTIONS[leader].teamName.toUpperCase()} (${leagueState.standings[leader].points} PTS)`,
  );
  for (const f of FACTION_LIST) {
    const strat = snapshot.strategicStates[f];
    if (strat?.counterTargetDoctrine) {
      tickerItems.push(
        `TACTICAL COUNTER: ${FACTIONS[f].name.toUpperCase()} DEPLOYING ${DOCTRINE_PROFILES[strat.doctrine].label.toUpperCase()} VS ${DOCTRINE_PROFILES[strat.counterTargetDoctrine].label.toUpperCase()}`,
      );
    }
  }
  if (memory.highestSingleMatchElims) {
    tickerItems.push(
      `LEAGUE RECORD: ${memory.highestSingleMatchElims.name.toUpperCase()} (${memory.highestSingleMatchElims.eliminations} ELIMS IN ONE MATCH)`,
    );
  }
  if (snapshot.nextScheduled.length > 0) {
    const nxt = snapshot.nextScheduled[0];
    tickerItems.push(
      `UP NEXT: S${nxt.season} W${nxt.week} MATCH ${nxt.matchInWeek} · ${nxt.stakes.toUpperCase()}`,
    );
  }

  const activeSpeakerVoice = snapshot.activeVoiceId
    ? ALL_BROADCAST_VOICES[snapshot.activeVoiceId]
    : null;

  const isChampionshipCeremony =
    snapshot.phase === 'post_match' &&
    snapshot.lastArchive !== null &&
    snapshot.lastArchive.week === snapshot.seasonWeeksTarget &&
    snapshot.lastArchive.matchInWeek === 3;

  return (
    <div className="fixed inset-0 z-20 pointer-events-none select-none flex flex-col justify-between">
      {/* WebGL Recovery 2D Fallback Slate (prevents black OBS frame during context restore) */}
      {!webglHealthy && (
        <div className="fixed inset-0 z-10 bg-[#090f1c] flex flex-col items-center justify-center p-8 text-center">
          <img
            src="/assets/tesseract-logo.png"
            alt="The Tesseract Official Stadium Logo"
            className="h-24 w-auto mb-4 object-contain"
          />
          <RPSNLogoSVG
            programmeTitle={programmeMeta.title}
            accentHex={programmeMeta.accentHex}
          />
          <div className="mt-5 font-display text-2xl font-extrabold text-white tracking-wide">
            STADIUM FEED RECONNECTING · LIVE TELEMETRY ACTIVE
          </div>
          <div className="mt-4 flex items-center gap-6">
            {FACTION_LIST.map((f) => (
              <div
                key={f}
                className="px-5 py-3 rounded-lg bg-slate-900 border border-slate-700 text-center"
              >
                <div
                  className="text-xs font-bold uppercase tracking-wider"
                  style={{ color: FACTIONS[f].primaryHex }}
                >
                  {FACTIONS[f].teamName}
                </div>
                <div className="font-display text-3xl font-black text-white tabular-nums mt-1">
                  {snapshot.counts[f]}
                </div>
                <div className="text-[11px] text-slate-400">SURVIVORS</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TOP BROADCAST ROW: Scorebug + Referee Callout + Programme Bug & PiP Fan/Kiss Cam */}
      <div className="relative z-20 flex items-start justify-between p-4 gap-4">
        {/* TOP-LEFT: TV-Authentic RPSN Scorebug + Doctrines + Ruleset v1.1 (42s) */}
        <div className="bg-[#090f1c]/95 border border-slate-700/90 rounded-lg shadow-2xl overflow-hidden min-w-[360px] max-w-[475px]">
          <div className="flex items-center justify-between px-3.5 py-1.5 bg-[#0f172a] border-b border-slate-800 gap-2">
            <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-slate-200 min-w-0">
              <span
                className="px-1.5 py-0.5 rounded text-slate-950 text-[10px] font-black tracking-widest shrink-0"
                style={{ backgroundColor: programmeMeta.accentHex }}
              >
                {programmeMeta.badgeText}
              </span>
              <span className="truncate">
                S{snapshot.season} · W{snapshot.week}/{snapshot.seasonWeeksTarget} · M
                {snapshot.matchInWeek}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300 truncate">
                {SEGMENT_LABELS[broadcastSegment]}
              </span>
            </div>
            <div className="font-mono text-sm font-black tabular-nums text-white shrink-0">
              {snapshot.phase === 'live_match' ? (
                <span className={snapshot.overtimeActive ? 'text-red-400' : 'text-white'}>
                  {snapshot.overtimeActive ? 'OT ' : ''}
                  {formatClock(snapshot.matchClock)}
                </span>
              ) : (
                <span className="text-amber-300">{Math.ceil(segmentCountdown)}s</span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 divide-x divide-slate-800">
            {FACTION_LIST.map((f) => {
              const meta = FACTIONS[f];
              const strat = snapshot.strategicStates[f];
              const alive = snapshot.counts[f];
              const assists = snapshot.indirectAssists[f] ?? 0;
              const isEliminated = alive === 0 && snapshot.phase === 'live_match';
              return (
                <div
                  key={f}
                  className={`px-3 py-2 ${isEliminated ? 'opacity-45' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-xs font-black uppercase tracking-wider"
                      style={{ color: meta.primaryHex }}
                    >
                      {meta.name}
                    </span>
                    <span className="font-display text-2xl font-black text-white tabular-nums leading-none">
                      {alive}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-300 font-semibold">
                    <span className="truncate">
                      {strat ? DOCTRINE_PROFILES[strat.doctrine].shortLabel : 'STD'}
                    </span>
                    <span className="text-slate-400 tabular-nums">
                      K:{snapshot.eliminations[f]} · A:{assists}
                    </span>
                  </div>
                  {strat?.counterTargetDoctrine && (
                    <div className="mt-1 text-[9px] font-bold uppercase tracking-wide text-amber-300 truncate">
                      CTR vs {DOCTRINE_PROFILES[strat.counterTargetDoctrine].shortLabel}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="px-3.5 py-1 bg-[#0b1222] border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400 font-mono">
            <span>OFFICIAL RULES v1.1 · {snapshot.regulationSeconds}s REG / 120s CAP</span>
            <span>{persistentFans.length} REGULARS IN BOWL</span>
          </div>
        </div>

        {/* TOP-CENTER: The Hand Referee Official Broadcast Graphic */}
        {showRefereeGraphic && (
          <div className="hidden md:flex flex-col items-center bg-[#090f1c]/95 border border-slate-600/90 rounded-lg px-4 py-2 shadow-2xl max-w-md text-center">
            <div className="flex items-center gap-2 text-[10px] font-extrabold tracking-[0.16em] uppercase">
              <span className="text-white">THE HAND · OFFICIAL REFEREE</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[9px]">
                OBSERVATION ONLY
              </span>
            </div>
            <div
              className={`font-display text-base font-black tracking-wide mt-0.5 ${
                refereeState.signal === 'overtime'
                  ? 'text-red-400'
                  : refereeState.signal === 'engagement_order'
                    ? 'text-orange-400'
                    : refereeState.signal === 'passivity_warning'
                      ? 'text-amber-300'
                      : refereeState.signal === 'var_review'
                        ? 'text-sky-300'
                        : 'text-white'
              }`}
            >
              {refereeState.label}
            </div>
            <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
              {refereeState.detail}
            </div>
          </div>
        )}

        {/* TOP-RIGHT: Programme Logo Bug + Picture-in-Picture Fan Cam / Kiss Cam + Crowd Disturbance Card */}
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-2">
            <RPSNLogoSVG
              programmeTitle={programmeMeta.title}
              accentHex={programmeMeta.accentHex}
              programmeSponsor={programmeSponsor}
              preposition={PROGRAMME_SPONSOR_PREPOSITIONS[activeProgramme]}
            />
            {onExitBroadcast && (
              <button
                type="button"
                onClick={onExitBroadcast}
                className="pointer-events-auto px-2.5 py-1.5 rounded bg-[#090f1c]/90 border border-slate-700 text-[11px] font-semibold text-slate-300 hover:text-white hover:border-slate-500 cursor-pointer"
                title="Exit Fullscreen Broadcast Mode"
              >
                Studio View
              </button>
            )}
          </div>

          {/* Picture-in-Picture Fan Cam / Kiss Cam (compact corner, yields to decisive action) */}
          {activeFanEvent && (
            <div
              className={`bg-[#090f1c]/96 border rounded-lg px-3.5 py-2.5 shadow-2xl ${
                activeFanEvent.type === 'kiss_cam'
                  ? 'border-pink-500/80 max-w-xs'
                  : 'border-slate-700/90 max-w-xs'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[10px] font-black tracking-[0.14em] uppercase ${
                    activeFanEvent.type === 'kiss_cam' ? 'text-pink-400' : 'text-sky-300'
                  }`}
                >
                  {activeFanEvent.pictureInPicture ? 'PiP · ' : ''}
                  {activeFanEvent.badgeText}
                </span>
                <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                  {activeFanEvent.section ?? 'STADIUM CAM'}
                </span>
              </div>
              <div className="text-xs font-extrabold text-white mt-1">
                {activeFanEvent.title}
              </div>
              <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
                {activeFanEvent.subtitle}
              </div>
              {activeFanEvent.kissCamOutcome && (
                <div className="mt-1.5 flex items-center justify-between">
                  <span
                    className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider text-slate-950"
                    style={{
                      backgroundColor: KISS_CAM_STAMPS[activeFanEvent.kissCamOutcome].color,
                    }}
                  >
                    {KISS_CAM_STAMPS[activeFanEvent.kissCamOutcome].label}
                  </span>
                  <span className="text-[9px] text-slate-400">COSMETIC CAM</span>
                </div>
              )}
            </div>
          )}

          {/* Rare Stylised, Comedic, Non-Graphic Crowd Disturbance Card */}
          {activeDisturbance && (
            <div className="bg-[#1a1020]/95 border border-amber-500/80 rounded-lg px-3.5 py-2.5 max-w-xs shadow-2xl">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black tracking-[0.14em] uppercase text-amber-300">
                  STADIUM SECURITY ALERT
                </span>
                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-300">
                  {activeDisturbance.competitiveSuspensionActive
                    ? 'EXP. PLAY PAUSED'
                    : 'PLAY CONTINUES'}
                </span>
              </div>
              <div className="text-xs font-extrabold text-white mt-1">
                {activeDisturbance.title}
              </div>
              <div className="text-[11px] text-slate-200 leading-snug mt-0.5">
                {activeDisturbance.detail}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* CENTER BROADCAST SLATES (Distinct TV Packages for All 5 Programmes + Operator Modes) */}
      <div className="relative z-20 flex-1 flex items-center justify-center px-6">
        {/* Championship Ceremony Official Presentation Banner (Season Finale) */}
        {isChampionshipCeremony &&
          snapshot.lastArchive &&
          (broadcastSegment === 'post_match_discussion' ||
            broadcastSegment === 'live_match') && (
            <div className="self-end mb-2 w-full max-w-3xl bg-[#090f1c]/95 border-2 border-amber-400/85 rounded-xl px-6 py-4 shadow-2xl flex items-center justify-between gap-5">
              <div className="flex items-center gap-4 min-w-0">
                <img
                  src="/assets/tesseract-logo.png"
                  alt="The Tesseract Official Stadium Logo"
                  className="h-16 w-auto object-contain shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-[11px] font-extrabold tracking-[0.22em] uppercase text-amber-400">
                    THE TESSERACT · SEASON {snapshot.lastArchive.season} CHAMPIONSHIP CEREMONY
                  </div>
                  <div className="font-display text-2xl font-black text-white truncate mt-0.5">
                    {snapshot.lastArchive.isDraw || !snapshot.lastArchive.winner
                      ? 'SEASON FINALE OFFICIAL DRAW'
                      : `${FACTIONS[snapshot.lastArchive.winner].teamName.toUpperCase()} — SEASON CHAMPIONS`}
                  </div>
                  <div className="text-xs text-slate-300 mt-0.5 truncate">
                    Finals MVP: {snapshot.lastArchive.mvp.name} (
                    {snapshot.lastArchive.mvp.eliminations}K) ·{' '}
                    {snapshot.lastArchive.durationSeconds}s
                  </div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  TROPHY PRESENTATION
                </div>
                <div className="font-mono text-sm font-black text-white tabular-nums mt-0.5">
                  S{snapshot.lastArchive.season} FINALE
                </div>
              </div>
            </div>
          )}

        {/* Operator Intermission Slate */}
        {broadcastSegment === 'intermission_slate' && (
          <div className="w-full max-w-2xl bg-[#090f1c]/96 border border-sky-500/70 rounded-xl p-8 shadow-2xl text-center">
            <img
              src="/assets/tesseract-logo.png"
              alt="The Tesseract Official Stadium Logo"
              className="h-28 w-auto mx-auto mb-4 object-contain"
            />
            <div className="text-xs font-extrabold tracking-[0.22em] uppercase text-sky-400">
              RPSN NETWORK INTERMISSION
            </div>
            <h2 className="font-display text-4xl font-black text-white mt-2">
              STAND BY FOR LIVE ACTION FROM THE TESSERACT
            </h2>
            <p className="text-sm text-slate-300 mt-3">
              Season {leagueState.season} · Week {leagueState.week} of{' '}
              {snapshot.seasonWeeksTarget} · {leagueState.totalMatchesCompleted} matches
              archived safely.
            </p>
          </div>
        )}

        {/* Operator Scheduled Maintenance Slate */}
        {broadcastSegment === 'maintenance_slate' && (
          <div className="w-full max-w-2xl bg-[#090f1c]/96 border border-amber-500/80 rounded-xl p-8 shadow-2xl text-center">
            <img
              src="/assets/tesseract-logo.png"
              alt="The Tesseract Official Stadium Logo"
              className="h-24 w-auto mx-auto mb-3 object-contain"
            />
            <div className="text-xs font-extrabold tracking-[0.22em] uppercase text-amber-400">
              RPSN BROADCAST OPERATIONS
            </div>
            <h2 className="font-display text-3xl font-black text-white mt-2">
              SCHEDULED BROADCAST MAINTENANCE
            </h2>
            <p className="text-sm text-slate-200 mt-3">{snapshot.maintenanceMessage}</p>
            <div className="mt-4 text-xs font-mono text-slate-400">
              All standings, athlete careers, coach learning, and 180 fan records remain preserved.
            </div>
          </div>
        )}

        {/* Programme 1: RPSN SPORTSCENTER Desk */}
        {broadcastSegment === 'sportscenter_desk' && (
          <div className="w-full max-w-4xl bg-[#090f1c]/94 border border-sky-500/70 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-3.5">
                <img
                  src="/assets/tesseract-logo.png"
                  alt="The Tesseract Official Stadium Logo"
                  className="h-12 w-auto object-contain shrink-0"
                />
                <div>
                  <div className="text-xs font-extrabold tracking-[0.2em] uppercase text-sky-400">
                    RPSN SPORTSCENTER · THE TESSERACT HEADQUARTERS
                  </div>
                  <h2 className="font-display text-2xl font-black text-white mt-0.5">
                    SEASON {leagueState.season} BRIEFING · WEEK {leagueState.week} OF{' '}
                    {snapshot.seasonWeeksTarget}
                  </h2>
                </div>
              </div>
              <div className="text-xs font-mono text-amber-300 tabular-nums">
                MATCHDAY IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              {sortedStandings.map((f, idx) => {
                const st = leagueState.standings[f];
                const coach = leagueState.coaches[f];
                return (
                  <div
                    key={f}
                    className="bg-[#0f172a] border border-slate-800 rounded-lg p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-display text-lg font-black uppercase"
                        style={{ color: FACTIONS[f].primaryHex }}
                      >
                        #{idx + 1} {FACTIONS[f].teamName}
                      </span>
                      <span className="font-mono text-lg font-black text-white tabular-nums">
                        {st.points} PTS
                      </span>
                    </div>
                    <div className="text-xs text-slate-300 mt-1 tabular-nums">
                      Record: {st.wins}W · {st.draws}D · {st.losses}L · {st.eliminations}{' '}
                      Elims
                    </div>
                    <div className="mt-2 pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                      Coach {coach.name}:{' '}
                      <span className="text-sky-300 font-semibold">
                        {DOCTRINE_PROFILES[coach.currentDoctrine].label}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            {snapshot.nextScheduled.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-300">
                <span>
                  UPCOMING FIXTURE:{' '}
                  <strong className="text-white">
                    {snapshot.nextScheduled[0].label}
                  </strong>{' '}
                  — {snapshot.nextScheduled[0].stakes}
                </span>
                <span className="font-mono text-sky-300">
                  RULES v1.1 · 42s REGULATION
                </span>
              </div>
            )}
          </div>
        )}

        {/* Pre-Match Analysis Lower-Third Venue Title Card (keeps 3D stadium flyover unobstructed) */}
        {broadcastSegment === 'pre_match_analysis' && (
          <div className="self-end mb-2 w-full max-w-2xl bg-[#090f1c]/92 border border-sky-500/70 rounded-xl px-5 py-3.5 shadow-2xl flex items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <img
                src="/assets/tesseract-logo.png"
                alt="The Tesseract Official Stadium Logo"
                className="h-14 w-auto object-contain shrink-0"
              />
              <div className="min-w-0">
                <div className="text-[11px] font-extrabold tracking-[0.2em] uppercase text-sky-400">
                  LIVE FROM THE TESSERACT · PRE-MATCH INTRODUCTION
                </div>
                <div className="font-display text-xl font-black text-white truncate">
                  SEASON {snapshot.season} · WEEK {snapshot.week} · MATCH {snapshot.matchInWeek}
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                LINEUPS IN
              </div>
              <div className="font-mono text-lg font-black text-amber-300 tabular-nums leading-none mt-0.5">
                {Math.ceil(segmentCountdown)}s
              </div>
            </div>
          </div>
        )}

        {/* Programme 2: RPSN MATCHDAY — Starting Formations */}
        {broadcastSegment === 'team_introductions' && (
          <div className="w-full max-w-4xl bg-[#090f1c]/94 border border-emerald-500/60 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-4">
                <img
                  src="/assets/tesseract-logo.png"
                  alt="The Tesseract Official Stadium Logo"
                  className="h-14 w-auto object-contain shrink-0"
                />
                <div>
                  <div className="text-xs font-bold tracking-[0.18em] uppercase text-emerald-400">
                    RPSN MATCHDAY · THE TESSERACT · Season {snapshot.season} · Week{' '}
                    {snapshot.week} · Match {snapshot.matchInWeek}
                  </div>
                  <h2 className="font-display text-2xl font-black text-white tracking-wide mt-0.5">
                    OFFICIAL STARTING FORMATIONS & DOCTRINES
                  </h2>
                </div>
              </div>
              <div className="text-xs font-mono text-amber-300 tabular-nums">
                KICK-OFF IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              {FACTION_LIST.map((f) => {
                const meta = FACTIONS[f];
                const coach = leagueState.coaches[f];
                const strat = snapshot.strategicStates[f];
                const factionAthletes = athletes
                  .filter((a) => a.faction === f)
                  .sort((a, b) => b.career.eliminations - a.career.eliminations)
                  .slice(0, 3);
                return (
                  <div
                    key={f}
                    className="bg-[#0f172a] border border-slate-800 rounded-lg p-4"
                  >
                    <div
                      className="font-display text-lg font-black uppercase tracking-wide"
                      style={{ color: meta.primaryHex }}
                    >
                      {meta.teamName}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Coach {coach.name}
                    </div>
                    <div className="mt-3 space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Formation</span>
                        <span className="font-bold text-white">
                          {TACTIC_PROFILES[coach.currentTactic].label}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Doctrine</span>
                        <span className="font-bold text-sky-300">
                          {DOCTRINE_PROFILES[strat?.doctrine ?? coach.currentDoctrine].label}
                        </span>
                      </div>
                    </div>
                    <div className="mt-3 pt-2.5 border-t border-slate-800 space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Key Athletes
                      </div>
                      {factionAthletes.map((a) => (
                        <div
                          key={a.id}
                          className="flex justify-between text-xs text-slate-200"
                        >
                          <span>
                            #{a.number} {a.name}
                          </span>
                          <span className="text-slate-400 tabular-nums">
                            {a.career.eliminations}K
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {broadcastSegment === 'referee_review' && (
          <div className="w-full max-w-2xl bg-[#090f1c]/95 border border-sky-500/70 rounded-xl p-6 shadow-2xl text-center">
            <div className="text-xs font-extrabold tracking-[0.2em] uppercase text-sky-400">
              THE HAND · OFFICIAL VIDEO ASSISTANT REFEREE
            </div>
            <h2 className="font-display text-3xl font-black text-white mt-1.5">
              MATCH INTEGRITY & TELEMETRY REVIEW
            </h2>
            <p className="text-sm text-slate-200 mt-3 leading-relaxed">
              {refereeState.varSummary ??
                'Two-stage simultaneous collision resolution and Active Play telemetry verified.'}
            </p>
            <div className="mt-5 grid grid-cols-3 gap-3 text-left">
              {FACTION_LIST.map((f) => (
                <div
                  key={f}
                  className="bg-[#0f172a] border border-slate-800 rounded-lg p-3"
                >
                  <div
                    className="text-xs font-bold uppercase"
                    style={{ color: FACTIONS[f].primaryHex }}
                  >
                    {FACTIONS[f].name}
                  </div>
                  <div className="text-xs text-slate-300 mt-1 tabular-nums">
                    Survivors: <strong className="text-white">{snapshot.counts[f]}</strong>
                  </div>
                  <div className="text-xs text-slate-300 tabular-nums">
                    Indirect Assists:{' '}
                    <strong className="text-amber-300">
                      {snapshot.indirectAssists[f] ?? 0}
                    </strong>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              OBSERVATION-ONLY TELEMETRY · ZERO COMPETITIVE PENALTIES APPLIED
            </div>
          </div>
        )}

        {broadcastSegment === 'match_highlights' && snapshot.matchHighlights.length > 0 && (
          <div className="w-full max-w-4xl bg-[#090f1c]/94 border border-slate-700/90 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-emerald-400">
                  RPSN MATCHDAY RECAP
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  KEY MATCH HIGHLIGHTS
                </h2>
              </div>
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                FROM THE STANDS IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {snapshot.matchHighlights.map((hl) => (
                <div
                  key={hl.id}
                  className="bg-[#0f172a] border border-slate-800 rounded-lg p-4"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider">
                    <span
                      style={{
                        color: hl.faction ? FACTIONS[hl.faction].primaryHex : '#38bdf8',
                      }}
                    >
                      {hl.title}
                    </span>
                    <span className="text-slate-400 font-mono tabular-nums">
                      {hl.timeSec.toFixed(1)}s
                    </span>
                  </div>
                  <p className="text-xs text-slate-200 mt-2 leading-relaxed">
                    {hl.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Programme 3: FROM THE STANDS (Mike Check live pitchside — leaves center 3D viewport unobstructed!) */}
        {broadcastSegment === 'from_the_stands_feature' && mikeCheck.active && (
          <div className="self-end mb-2 w-full max-w-3xl bg-[#090f1c]/94 border border-pink-500/75 rounded-xl p-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2.5">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-black tracking-widest uppercase">
                  MIKE CHECK · LIVE PITCHSIDE
                </span>
                <span className="text-xs font-bold text-pink-300 uppercase tracking-wider">
                  FROM THE STANDS
                </span>
              </div>
              <span className="text-xs font-mono text-slate-300 tabular-nums">
                {mikeCheck.subjectName} · {mikeCheck.subjectRole}
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-sky-300 font-semibold">
                Mike Check: “{mikeCheck.question}”
              </div>
              <div className="text-sm text-white font-medium leading-snug">
                {mikeCheck.subjectName}: “{mikeCheck.answer}”
              </div>
            </div>
          </div>
        )}

        {/* Programme 4: THE FINAL CUT — Independent Aftershow Pundit Debate */}
        {broadcastSegment === 'the_final_cut_debate' && aftershowDebate && (
          <div className="w-full max-w-5xl bg-[#090f1c]/95 border border-amber-500/80 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-extrabold tracking-[0.2em] uppercase text-amber-400">
                  THE FINAL CUT · INDEPENDENT AFTERSHOW EXPERTS
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  {aftershowDebate.topic}
                </h2>
              </div>
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                RPSN LEGENDS IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              {aftershowDebate.punditStances.map((p) => {
                const speaking = snapshot.activeVoiceId === p.punditId;
                return (
                  <div
                    key={p.punditId}
                    className={`bg-[#0f172a] border rounded-lg p-4 transition-colors ${
                      speaking ? 'border-amber-400' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-display text-base font-black uppercase"
                        style={{ color: FACTIONS[p.faction].primaryHex }}
                      >
                        {p.name}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        {FACTIONS[p.faction].name} Pundit
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 italic">
                      {p.philosophy}
                    </div>
                    <p className="text-xs text-slate-100 mt-2.5 leading-relaxed">
                      “{p.take}”
                    </p>
                    {p.memoryReference && (
                      <div className="mt-2.5 pt-2 border-t border-slate-800 text-[10px] font-mono text-amber-300">
                        MEMORY: {p.memoryReference}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Programme 5: RPSN LEGENDS — Athlete Profile & Championship Documentary */}
        {broadcastSegment === 'rpsn_legends_feature' && legendsFeature && (
          <div className="w-full max-w-3xl bg-[#090f1c]/95 border border-purple-500/80 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-extrabold tracking-[0.2em] uppercase text-purple-400">
                  RPSN LEGENDS · ARCHIVE DOCUMENTARY
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  {legendsFeature.headline}
                </h2>
              </div>
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                STANDINGS IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <p className="text-sm text-slate-100 leading-relaxed">
              {legendsFeature.narrative}
            </p>
            <div className="mt-4 grid grid-cols-4 gap-3">
              <div className="bg-[#0f172a] border border-slate-800 rounded-lg p-3 text-center">
                <div className="text-[10px] uppercase text-slate-400">Career Elims</div>
                <div className="font-display text-2xl font-black text-white tabular-nums mt-0.5">
                  {legendsFeature.careerElims}
                </div>
              </div>
              <div className="bg-[#0f172a] border border-slate-800 rounded-lg p-3 text-center">
                <div className="text-[10px] uppercase text-slate-400">Career MVPs</div>
                <div className="font-display text-2xl font-black text-amber-300 tabular-nums mt-0.5">
                  {legendsFeature.careerMvps}
                </div>
              </div>
              <div className="bg-[#0f172a] border border-slate-800 rounded-lg p-3 text-center">
                <div className="text-[10px] uppercase text-slate-400">Match Wins</div>
                <div className="font-display text-2xl font-black text-emerald-400 tabular-nums mt-0.5">
                  {legendsFeature.careerWins}
                </div>
              </div>
              <div className="bg-[#0f172a] border border-slate-800 rounded-lg p-3 text-center">
                <div className="text-[10px] uppercase text-slate-400">Best Match</div>
                <div className="font-display text-2xl font-black text-purple-300 tabular-nums mt-0.5">
                  {legendsFeature.bestMatchElims}K
                </div>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-800 text-xs text-purple-200">
              {legendsFeature.championshipNote}
            </div>
          </div>
        )}

        {broadcastSegment === 'league_standings' && (
          <div className="w-full max-w-3xl bg-[#090f1c]/94 border border-slate-700/90 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-sky-400">
                  THE ETERNAL LEAGUE · SEASON {leagueState.season}
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  OFFICIAL WEEKLY STANDINGS
                </h2>
              </div>
              <div className="text-xs text-slate-300 font-mono tabular-nums">
                W{leagueState.week}/{snapshot.seasonWeeksTarget} ·{' '}
                {leagueState.totalMatchesCompleted} ALL-TIME MATCHES
              </div>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                  <th className="py-2">Rank</th>
                  <th className="py-2">Faction</th>
                  <th className="py-2 text-right">Pts</th>
                  <th className="py-2 text-right">W</th>
                  <th className="py-2 text-right">D</th>
                  <th className="py-2 text-right">L</th>
                  <th className="py-2 text-right">Elims</th>
                  <th className="py-2 text-right">Streak</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-sm">
                {sortedStandings.map((f, idx) => {
                  const s = leagueState.standings[f];
                  return (
                    <tr key={f} className="text-slate-100">
                      <td className="py-3 font-mono font-bold text-slate-400 tabular-nums">
                        #{idx + 1}
                      </td>
                      <td
                        className="py-3 font-display font-extrabold text-base"
                        style={{ color: FACTIONS[f].primaryHex }}
                      >
                        {FACTIONS[f].teamName}
                      </td>
                      <td className="py-3 text-right font-mono font-black text-white tabular-nums">
                        {s.points}
                      </td>
                      <td className="py-3 text-right font-mono tabular-nums">{s.wins}</td>
                      <td className="py-3 text-right font-mono tabular-nums">{s.draws}</td>
                      <td className="py-3 text-right font-mono tabular-nums">{s.losses}</td>
                      <td className="py-3 text-right font-mono tabular-nums">
                        {s.eliminations}
                      </td>
                      <td className="py-3 text-right font-mono text-amber-300 tabular-nums">
                        {s.winStreak > 0 ? `W${s.winStreak}` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {broadcastSegment === 'historical_statistics' && (
          <div className="w-full max-w-4xl bg-[#090f1c]/94 border border-slate-700/90 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-purple-400">
                  RPSN LEGENDS · ARCHIVE DESK
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  ETERNAL LEAGUE HISTORICAL STATISTICS
                </h2>
              </div>
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                {memory.totalMatchesCalled} ARCHIVED MATCHES · {memory.allTimeDraws} DRAWS
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              {FACTION_LIST.map((f) => {
                const coach = leagueState.coaches[f];
                const topCounter = Object.entries(
                  coach.learning.counterDoctrineStats ?? {},
                ).sort((a, b) => b[1].attempts - a[1].attempts)[0];
                return (
                  <div
                    key={f}
                    className="bg-[#0f172a] border border-slate-800 rounded-lg p-4 space-y-2"
                  >
                    <div
                      className="font-display text-lg font-black"
                      style={{ color: FACTIONS[f].primaryHex }}
                    >
                      {FACTIONS[f].teamName}
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-400">All-Time Wins</span>
                      <span className="font-mono font-bold text-white tabular-nums">
                        {memory.factionAllTimeWins[f]}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-400">Season Titles</span>
                      <span className="font-mono font-bold text-amber-300 tabular-nums">
                        {memory.seasonChampions.filter((c) => c.winner === f).length}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-400">Coach Snapshots</span>
                      <span className="font-mono font-bold text-sky-300 tabular-nums">
                        {coach.learning.seasonSnapshots?.length ?? 0}
                      </span>
                    </div>
                    {topCounter && (
                      <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-300">
                        Top Counter:{' '}
                        <span className="text-white font-semibold">
                          {topCounter[0].replace('vs_', '').replace('->', ' → ')}
                        </span>{' '}
                        ({topCounter[1].wins}/{topCounter[1].attempts}W)
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {memory.highestSingleMatchElims && (
              <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-300">
                <span>
                  Single-Match Elimination Record:{' '}
                  <strong className="text-white">
                    {memory.highestSingleMatchElims.name}
                  </strong>{' '}
                  ({memory.highestSingleMatchElims.eliminations} Eliminations, S
                  {memory.highestSingleMatchElims.season})
                </span>
                <span className="text-slate-400">
                  Recent Matches Logged: {matches.length}
                </span>
              </div>
            )}
          </div>
        )}

        {broadcastSegment === 'next_fixture_preview' && (
          <div className="w-full max-w-3xl bg-[#090f1c]/94 border border-slate-700/90 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-4">
                <img
                  src="/assets/tesseract-logo.png"
                  alt="The Tesseract Official Stadium Logo"
                  className="h-12 w-auto object-contain shrink-0"
                />
                <div>
                  <div className="text-xs font-bold tracking-[0.18em] uppercase text-emerald-400">
                    COMING UP NEXT AT THE TESSERACT
                  </div>
                  <h2 className="font-display text-2xl font-black text-white mt-0.5">
                    SEASON {leagueState.season} · WEEK {leagueState.week} · MATCH{' '}
                    {leagueState.matchInWeek}
                  </h2>
                </div>
              </div>
              <div className="text-xs font-mono text-amber-300 tabular-nums">
                NEXT BROADCAST IN {Math.ceil(segmentCountdown)}s
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              {FACTION_LIST.map((f) => {
                const coach = leagueState.coaches[f];
                return (
                  <div
                    key={f}
                    className="bg-[#0f172a] border border-slate-800 rounded-lg p-4"
                  >
                    <div
                      className="text-sm font-display font-black uppercase"
                      style={{ color: FACTIONS[f].primaryHex }}
                    >
                      {FACTIONS[f].teamName}
                    </div>
                    <div className="text-xs text-white font-semibold mt-1.5">
                      {TACTIC_PROFILES[coach.currentTactic].label} +{' '}
                      {DOCTRINE_PROFILES[coach.currentDoctrine].label}
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1.5 leading-snug">
                      {coach.rationale}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* BOTTOM BROADCAST STACK: Subtitles + News Ticker & Creator Support */}
      <div className="relative z-20 flex flex-col">
        {/* Commentator / Correspondent / Pundit Subtitles Bar */}
        {snapshot.activeLine && (
          <div
            className="mx-auto mb-2.5 max-w-4xl w-[92%] bg-[#090f1c]/95 border rounded-lg px-5 py-3 shadow-2xl"
            style={{
              borderColor: activeSpeakerVoice
                ? `${activeSpeakerVoice.accentHex}88`
                : 'rgba(51,65,85,0.9)',
            }}
          >
            <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider">
              <span style={{ color: activeSpeakerVoice?.accentHex ?? '#38BDF8' }}>
                {snapshot.activeLine.speakerName}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">{snapshot.activeLine.speakerRole}</span>
              {snapshot.activeLine.historicalTag && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-amber-300">{snapshot.activeLine.historicalTag}</span>
                </>
              )}
            </div>
            <p className="text-sm md:text-base font-medium text-white leading-snug mt-0.5">
              {snapshot.activeLine.text}
            </p>
          </div>
        )}

        {/* Bottom RPSN News Ticker + Upcoming Fixtures + Configurable Creator Support Link */}
        <div className="bg-[#090f1c]/98 border-t border-slate-700/90 px-4 py-2 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden">
            <span
              className="px-2 py-0.5 rounded text-slate-950 text-[10px] font-black tracking-widest uppercase shrink-0"
              style={{ backgroundColor: programmeMeta.accentHex }}
            >
              {programmeMeta.badgeText}
            </span>
            <div className="text-xs font-semibold text-slate-200 truncate">
              {tickerItems.join('   ·   ')}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 text-xs">
            {lowerThirdSponsor && (
              <div className="hidden md:flex items-center gap-1.5 pr-3 border-r border-slate-700/80">
                {lowerThirdSponsor.assetUrl && (
                  <img
                    src={lowerThirdSponsor.assetUrl}
                    alt={lowerThirdSponsor.brandName}
                    className="h-4 max-w-[48px] object-contain"
                  />
                )}
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Partner
                </span>
                <span
                  className="text-[11px] font-black uppercase tracking-wider"
                  style={{ color: lowerThirdSponsor.accentHex }}
                >
                  {lowerThirdSponsor.brandName}
                </span>
              </div>
            )}
            {snapshot.nextScheduled[0] && (
              <span className="hidden lg:inline text-slate-400 font-mono tabular-nums">
                NEXT: S{snapshot.nextScheduled[0].season} W{snapshot.nextScheduled[0].week} M
                {snapshot.nextScheduled[0].matchInWeek}
              </span>
            )}
            {broadcastConfig.creatorSupportUrl && (
              <a
                href={broadcastConfig.creatorSupportUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="pointer-events-auto px-2.5 py-1 rounded bg-amber-400 text-slate-950 font-bold text-[11px] tracking-wide hover:bg-amber-300 transition-colors"
              >
                {broadcastConfig.creatorSupportLabel || 'Support Broadcast'}
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
