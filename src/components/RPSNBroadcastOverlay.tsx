import { LeagueUIState } from '../engine/LeagueController';
import { DOCTRINE_PROFILES, TACTIC_PROFILES } from '../engine/simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { BroadcastSegment, FactionId } from '../types/league';

interface RPSNBroadcastOverlayProps {
  uiState: LeagueUIState;
  webglHealthy: boolean;
  onExitBroadcast?: () => void;
}

const SEGMENT_LABELS: Record<BroadcastSegment, string> = {
  pre_match_analysis: 'PRE-MATCH ANALYSIS',
  team_introductions: 'TEAM INTRODUCTIONS',
  live_match: 'LIVE MATCH',
  referee_review: 'OFFICIAL VAR REVIEW',
  match_highlights: 'MATCH HIGHLIGHTS',
  post_match_discussion: 'ANALYST DESK',
  league_standings: 'LEAGUE STANDINGS',
  historical_statistics: 'ETERNAL LEAGUE STATS',
  next_fixture_preview: 'NEXT FIXTURE PREVIEW',
};

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function RPSNLogoSVG() {
  return (
    <div className="flex items-center gap-2.5 bg-[#090f1c]/95 border border-slate-700/90 rounded-md px-3 py-1.5 shadow-xl">
      <svg
        width="28"
        height="28"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <polygon
          points="16,2 28,9 28,23 16,30 4,23 4,9"
          fill="#0f172a"
          stroke="#e2e8f0"
          strokeWidth="2"
        />
        <polygon points="16,6 24,11 16,16 8,11" fill="#ef4444" />
        <polygon points="24,11 24,21 16,26 16,16" fill="#f8fafc" />
        <polygon points="8,11 16,16 16,26 8,21" fill="#38bdf8" />
      </svg>
      <div className="leading-none">
        <div className="font-display text-lg font-black tracking-[0.14em] text-white">
          RPSN
        </div>
        <div className="text-[9px] font-bold tracking-[0.18em] text-slate-400 uppercase mt-0.5">
          ETERNAL LEAGUE
        </div>
      </div>
    </div>
  );
}

export function RPSNBroadcastOverlay({
  uiState,
  webglHealthy,
  onExitBroadcast,
}: RPSNBroadcastOverlayProps) {
  const { snapshot, leagueState, memory, athletes, matches, broadcastConfig } = uiState;
  const { refereeState, activeFanEvent, broadcastSegment, segmentCountdown } = snapshot;

  const showRefereeGraphic =
    refereeState.signal === 'kickoff' ||
    refereeState.signal === 'passivity_warning' ||
    refereeState.signal === 'engagement_order' ||
    refereeState.signal === 'overtime' ||
    refereeState.signal === 'var_review' ||
    refereeState.signal === 'final_whistle';

  const sortedStandings = [...FACTION_LIST].sort((a, b) => {
    const sa = leagueState.standings[a];
    const sb = leagueState.standings[b];
    if (sb.points !== sa.points) return sb.points - sa.points;
    if (sb.wins !== sa.wins) return sb.wins - sa.wins;
    return sb.eliminations - sa.eliminations;
  });

  const tickerItems: string[] = [];
  if (snapshot.lastArchive) {
    tickerItems.push(`LATEST FINAL: ${snapshot.lastArchive.headline}`);
  }
  const leader = sortedStandings[0];
  tickerItems.push(
    `SEASON ${leagueState.season} LEADER: ${FACTIONS[leader].teamName.toUpperCase()} (${leagueState.standings[leader].points} PTS · ${leagueState.standings[leader].wins}W-${leagueState.standings[leader].draws}D)`,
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
      `UP NEXT: S${nxt.season} W${nxt.week} MATCH ${nxt.matchInWeek} · ${nxt.label.toUpperCase()}`,
    );
  }

  return (
    <div className="fixed inset-0 z-20 pointer-events-none select-none flex flex-col justify-between">
      {/* WebGL Recovery 2D Fallback Slate (prevents black OBS frame during context restore) */}
      {!webglHealthy && (
        <div className="fixed inset-0 z-10 bg-[#090f1c] flex flex-col items-center justify-center p-8 text-center">
          <RPSNLogoSVG />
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

      {/* TOP BROADCAST ROW: Scorebug + Referee Callout + RPSN Logo & Fan Cam */}
      <div className="relative z-20 flex items-start justify-between p-4 gap-4">
        {/* TOP-LEFT: TV-Authentic RPSN Scorebug + Doctrines + Indirect Assists */}
        <div className="bg-[#090f1c]/95 border border-slate-700/90 rounded-lg shadow-2xl overflow-hidden min-w-[360px] max-w-[460px]">
          <div className="flex items-center justify-between px-3.5 py-1.5 bg-[#0f172a] border-b border-slate-800">
            <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-slate-200">
              <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-black tracking-widest">
                ON AIR
              </span>
              <span>
                S{snapshot.season} · W{snapshot.week} · M{snapshot.matchInWeek}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-sky-300">{SEGMENT_LABELS[broadcastSegment]}</span>
            </div>
            <div className="font-mono text-sm font-black tabular-nums text-white">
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

        {/* TOP-RIGHT: RPSN Network Bug + Living Crowd Cosmetic Fan Card */}
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-2">
            <RPSNLogoSVG />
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

          {activeFanEvent && (
            <div className="bg-[#090f1c]/95 border border-slate-700/90 rounded-lg px-3.5 py-2.5 max-w-xs shadow-xl">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black tracking-[0.15em] uppercase text-sky-300">
                  {activeFanEvent.badgeText}
                </span>
                <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                  STADIUM ATMOSPHERE
                </span>
              </div>
              <div className="text-xs font-extrabold text-white mt-1">
                {activeFanEvent.title}
              </div>
              <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
                {activeFanEvent.subtitle}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* CENTER BROADCAST SLATES (Only during non-live studio segments) */}
      <div className="relative z-20 flex-1 flex items-center justify-center px-6">
        {broadcastSegment === 'team_introductions' && (
          <div className="w-full max-w-4xl bg-[#090f1c]/94 border border-slate-700/90 rounded-xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-sky-400">
                  Season {snapshot.season} · Week {snapshot.week} · Match {snapshot.matchInWeek}
                </div>
                <h2 className="font-display text-2xl font-black text-white tracking-wide mt-0.5">
                  OFFICIAL STARTING FORMATIONS & DOCTRINES
                </h2>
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
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-amber-400">
                  RPSN POST-MATCH RECAP
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  KEY MATCH HIGHLIGHTS
                </h2>
              </div>
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                ANALYST DESK IN {Math.ceil(segmentCountdown)}s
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
                W{leagueState.week} · {leagueState.totalMatchesCompleted} ALL-TIME MATCHES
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
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-amber-400">
                  RPSN ARCHIVE DESK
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
              <div>
                <div className="text-xs font-bold tracking-[0.18em] uppercase text-emerald-400">
                  COMING UP NEXT ON RPSN
                </div>
                <h2 className="font-display text-2xl font-black text-white mt-0.5">
                  SEASON {leagueState.season} · WEEK {leagueState.week} · MATCH{' '}
                  {leagueState.matchInWeek}
                </h2>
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
        {/* Commentator Subtitles Bar (high-contrast for 720p30 / 1080p30 OBS) */}
        {snapshot.activeLine && (
          <div className="mx-auto mb-2.5 max-w-4xl w-[92%] bg-[#090f1c]/95 border border-slate-700/90 rounded-lg px-5 py-3 shadow-2xl">
            <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider text-sky-300">
              <span>{snapshot.activeLine.speakerName}</span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">{snapshot.activeLine.speakerRole}</span>
            </div>
            <p className="text-sm md:text-base font-medium text-white leading-snug mt-0.5">
              {snapshot.activeLine.text}
            </p>
          </div>
        )}

        {/* Bottom RPSN News Ticker + Upcoming Fixtures + Configurable Creator Support Link */}
        <div className="bg-[#090f1c]/98 border-t border-slate-700/90 px-4 py-2 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden">
            <span className="px-2 py-0.5 rounded bg-sky-500 text-slate-950 text-[10px] font-black tracking-widest uppercase shrink-0">
              RPSN WIRE
            </span>
            <div className="text-xs font-semibold text-slate-200 truncate">
              {tickerItems.join('   ·   ')}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 text-xs">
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
