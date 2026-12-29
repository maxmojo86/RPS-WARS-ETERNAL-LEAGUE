import React, { useMemo, useState } from 'react';
import {
  Archive,
  Crown,
  FastForward,
  MessageSquare,
  RotateCcw,
  Star,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { LeagueUIState } from '../engine/LeagueController';
import { DOCTRINE_PROFILES, TACTIC_PROFILES } from '../engine/simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { AthleteProfile, FactionId } from '../types/league';

export type DrawerTab = 'league' | 'fantasy' | 'social' | 'archive';

interface BroadcastDrawerProps {
  openTab: DrawerTab | null;
  onChangeTab: (tab: DrawerTab) => void;
  onClose: () => void;
  uiState: LeagueUIState;
  onToggleFantasy: (athleteId: string) => { ok: boolean; error?: string };
  onSetCaptain: (athleteId: string) => { ok: boolean; error?: string } | void;
  onFastForward: (count: number) => void;
  onResetLeague: () => void;
}

export const BroadcastDrawer: React.FC<BroadcastDrawerProps> = ({
  openTab,
  onChangeTab,
  onClose,
  uiState,
  onToggleFantasy,
  onSetCaptain,
  onFastForward,
  onResetLeague,
}) => {
  const [factionFilter, setFactionFilter] = useState<FactionId | 'all'>('all');
  const [selectedAthleteId, setSelectedAthleteId] = useState<string | null>(null);
  const [expandedMatchId, setExpandedMatchId] = useState<string | null>(null);
  const [fantasyError, setFantasyError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const { leagueState, athletes, matches, memory, fantasy, snapshot, fantasyLocked } = uiState;

  const sortedStandings = useMemo(() => {
    return [...FACTION_LIST]
      .map((f) => leagueState.standings[f])
      .sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (b.wins !== a.wins) return b.wins - a.wins;
        return b.eliminations - a.eliminations;
      });
  }, [leagueState.standings]);

  const filteredAthletes = useMemo(() => {
    const list =
      factionFilter === 'all'
        ? athletes
        : athletes.filter((a) => a.faction === factionFilter);
    return [...list].sort((a, b) => {
      if (b.career.eliminations !== a.career.eliminations) {
        return b.career.eliminations - a.career.eliminations;
      }
      return b.attributes.speed + b.attributes.aggression - (a.attributes.speed + a.attributes.aggression);
    });
  }, [athletes, factionFilter]);

  const selectedAthlete: AthleteProfile | null = useMemo(
    () => athletes.find((a) => a.id === selectedAthleteId) ?? null,
    [athletes, selectedAthleteId],
  );

  const usedSalary = useMemo(() => {
    return fantasy.rosterIds.reduce((sum, id) => {
      const p = athletes.find((a) => a.id === id);
      return sum + (p?.salary ?? 0);
    }, 0);
  }, [fantasy.rosterIds, athletes]);

  const topRivalries = useMemo(() => {
    return Object.values(memory.rivalries)
      .filter((r) => r.aOverB + r.bOverA >= 2)
      .sort((a, b) => b.aOverB + b.bOverA - (a.aOverB + a.bOverA))
      .slice(0, 8);
  }, [memory.rivalries]);

  if (!openTab) return null;

  const handleFantasyClick = (id: string) => {
    const res = onToggleFantasy(id);
    if (!res.ok && res.error) {
      setFantasyError(res.error);
      window.setTimeout(() => setFantasyError(null), 3200);
    } else {
      setFantasyError(null);
    }
  };

  return (
    <aside className="fixed top-16 right-4 bottom-24 z-30 w-[min(560px,94vw)] bg-[#0b111e]/96 border border-slate-700/85 rounded-xl shadow-2xl flex flex-col overflow-hidden pointer-events-auto">
      {/* Drawer Header Tabs */}
      <div className="flex items-center justify-between px-4 py-3 bg-[#11192b] border-b border-slate-800 gap-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'league', label: 'League', icon: Trophy },
              { id: 'fantasy', label: 'Fantasy', icon: Users },
              { id: 'social', label: 'Fans', icon: MessageSquare },
              { id: 'archive', label: 'Archives', icon: Archive },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = openTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onChangeTab(t.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          aria-label="Close drawer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Drawer Body */}
      <div className="flex-1 overflow-y-auto broadcast-scroll p-4 space-y-5">
        {/* ================= LEAGUE & STANDINGS ================= */}
        {openTab === 'league' && (
          <>
            {/* Official Venue Information Panel */}
            <div className="p-3.5 rounded-lg bg-[#0f172a] border border-sky-500/35 flex items-center gap-4">
              <img
                src="/assets/tesseract-logo.png"
                alt="The Tesseract Official Stadium Logo"
                className="h-14 w-auto object-contain shrink-0"
              />
              <div className="min-w-0 space-y-0.5">
                <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-sky-400">
                  OFFICIAL VENUE INFORMATION
                </div>
                <div className="font-display text-lg font-black text-white tracking-wide leading-tight">
                  THE TESSERACT
                </div>
                <div className="text-[11px] text-slate-300 leading-snug">
                  Projected 4D Hypercube Arena · Hexagonal Pitch (R = 28.62m · 2,128 m²) · 6 Equal Grandstands · Official Rules v1.1 (42s Reg / 120s Cap)
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-bold tracking-wide text-white">
                  Season {leagueState.season} Standings
                </h2>
                <p className="text-xs text-slate-400">
                  Week {leagueState.week} of {snapshot.seasonWeeksTarget} · Match {leagueState.matchInWeek} of 3 · {leagueState.totalMatchesCompleted} total archived
                </p>
              </div>
              <button
                type="button"
                disabled={uiState.fastForwarding}
                onClick={() => onFastForward(3)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 text-xs font-medium transition-colors whitespace-nowrap ${
                  uiState.fastForwarding
                    ? 'bg-slate-900 text-slate-500 cursor-not-allowed'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer'
                }`}
                title="Run 3 full AI matches immediately to advance the season"
              >
                <FastForward className="w-3.5 h-3.5 text-sky-400" />
                <span>{uiState.fastForwarding ? 'Simulating...' : 'Sim +3 Matches'}</span>
              </button>
            </div>

            {/* Standings Table */}
            <div className="border border-slate-800 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2 px-3 font-medium">Faction</th>
                    <th className="py-2 px-2 font-medium text-right">MP</th>
                    <th className="py-2 px-2 font-medium text-right">W</th>
                    <th className="py-2 px-2 font-medium text-right">D</th>
                    <th className="py-2 px-2 font-medium text-right">Elims</th>
                    <th className="py-2 px-2 font-medium text-right">Streak</th>
                    <th className="py-2 px-3 font-medium text-right">Pts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {sortedStandings.map((st, idx) => {
                    const meta = FACTIONS[st.faction];
                    return (
                      <tr key={st.faction} className="bg-[#0d1424]">
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-num text-slate-500 w-3">
                              {idx + 1}
                            </span>
                            <div>
                              <div
                                className="font-semibold"
                                style={{ color: meta.primaryHex }}
                              >
                                {meta.teamName}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {meta.name} · {meta.motto}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono-num text-slate-300">
                          {st.matches}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono-num text-white font-semibold">
                          {st.wins}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono-num text-slate-300">
                          {st.draws ?? 0}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono-num text-slate-300">
                          {st.eliminations}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono-num text-slate-300">
                          {st.winStreak > 0 ? `W${st.winStreak}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num text-sm font-bold text-white">
                          {st.points}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Scoring: Win +3 pts · Runner-Up +1 pt · 3rd 0 pts. Explicit Draws (arena wipeout or overtime cap): +1 pt and +1 Draw to each tied faction (win streaks reset); 0 pts to prior-eliminated factions.
            </p>

            {/* Adaptive AI Coaches */}
            <div className="space-y-2.5">
              <h3 className="font-display text-lg font-bold text-white">
                Adaptive AI Coaches
              </h3>
              <div className="space-y-2">
                {FACTION_LIST.map((f) => {
                  const coach = leagueState.coaches[f];
                  const meta = FACTIONS[f];
                  return (
                    <div
                      key={f}
                      className="p-3 rounded-lg bg-[#0f172a] border border-slate-800 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-white">
                          {coach.name}{' '}
                          <span style={{ color: meta.primaryHex }}>
                            ({meta.shortCode})
                          </span>
                        </span>
                        <span className="text-sky-300 font-medium text-right">
                          {coach.tacticLabel} + {coach.doctrineLabel} · {coach.adaptationCount} adapts
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {coach.rationale}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-0.5 text-[10px] font-mono-num text-slate-400">
                        <span>INT {coach.personality.strategicIntelligence}</span>
                        <span>PAT {coach.personality.patience}</span>
                        <span>DEC {coach.personality.deception}</span>
                        <span>RSK {coach.personality.riskTolerance}</span>
                        <span>· Baits {coach.learning.successfulBaits}</span>
                        <span>· Assists {coach.learning.indirectAssists ?? coach.learning.predatorWipesFacilitated}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Upcoming Automatic Schedule */}
            <div className="space-y-2">
              <h3 className="font-display text-lg font-bold text-white">
                Automatic Schedule
              </h3>
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-lg overflow-hidden">
                {snapshot.nextScheduled.map((slot, idx) => (
                  <div
                    key={`${slot.season}_${slot.week}_${slot.matchInWeek}`}
                    className="px-3 py-2 bg-[#0d1424] flex items-center justify-between text-xs"
                  >
                    <span className="font-mono-num text-slate-200 font-medium">
                      {slot.label}
                    </span>
                    <span className="text-slate-400">
                      {idx === 0 ? 'Now On Air · ' : ''}
                      {slot.stakes}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* 33-Athlete Career Directory */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-white">
                  Athlete Career Stats (33)
                </h3>
                <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-md border border-slate-800">
                  {(['all', 'rock', 'paper', 'scissors'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setFactionFilter(f)}
                      className={`px-2 py-1 rounded text-[11px] font-medium capitalize cursor-pointer ${
                        factionFilter === f
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              {selectedAthlete && (
                <div className="p-3 rounded-lg bg-[#121c30] border border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-bold text-white">
                        #{selectedAthlete.number} {selectedAthlete.name}{' '}
                        <span className="text-slate-400 font-normal">
                          "{selectedAthlete.nickname}"
                        </span>
                      </div>
                      <div className="text-xs text-slate-400">
                        {FACTIONS[selectedAthlete.faction].teamName} ·{' '}
                        {selectedAthlete.archetype} · Salary ${selectedAthlete.salary}M
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedAthleteId(null)}
                      className="text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    {(
                      [
                        ['Speed', selectedAthlete.attributes.speed],
                        ['Agility', selectedAthlete.attributes.agility],
                        ['Aggression', selectedAthlete.attributes.aggression],
                        ['Tactics', selectedAthlete.attributes.tactics],
                        ['Stamina', selectedAthlete.attributes.stamina],
                        ['Clutch', selectedAthlete.attributes.clutch],
                      ] as const
                    ).map(([lbl, val]) => (
                      <div key={lbl} className="bg-slate-900/80 px-2.5 py-1.5 rounded">
                        <div className="text-[11px] text-slate-400">{lbl}</div>
                        <div className="font-mono-num font-bold text-white">{val}</div>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono-num">
                    Career: {selectedAthlete.career.matchesPlayed} MP ·{' '}
                    {selectedAthlete.career.matchesWon} W ·{' '}
                    {selectedAthlete.career.eliminations} Elims ·{' '}
                    {selectedAthlete.career.mvps} MVPs · Best{' '}
                    {selectedAthlete.career.bestMatchElims}K
                  </div>
                </div>
              )}

              <div className="border border-slate-800 rounded-lg overflow-hidden max-h-64 overflow-y-auto broadcast-scroll">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900 text-slate-400 sticky top-0">
                    <tr>
                      <th className="py-2 px-3 font-medium">Athlete</th>
                      <th className="py-2 px-2 font-medium text-right">MP</th>
                      <th className="py-2 px-2 font-medium text-right">Elims</th>
                      <th className="py-2 px-2 font-medium text-right">MVPs</th>
                      <th className="py-2 px-3 font-medium text-right">FPts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredAthletes.map((a) => (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedAthleteId(a.id)}
                        className="bg-[#0d1424] hover:bg-slate-800/70 cursor-pointer transition-colors"
                      >
                        <td className="py-2 px-3">
                          <span
                            className="font-mono-num font-semibold mr-1.5"
                            style={{ color: FACTIONS[a.faction].primaryHex }}
                          >
                            #{a.number}
                          </span>
                          <span className="text-slate-100 font-medium">{a.name}</span>
                          <span className="text-slate-500 ml-1.5 text-[11px]">
                            {a.archetype}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono-num text-slate-400">
                          {a.career.matchesPlayed}
                        </td>
                        <td className="py-2 px-2 text-right font-mono-num text-white font-semibold">
                          {a.career.eliminations}
                        </td>
                        <td className="py-2 px-2 text-right font-mono-num text-amber-300">
                          {a.career.mvps}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-num text-emerald-400">
                          {a.career.fantasyPointsTotal}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ================= FANTASY ROSTER ================= */}
        {openTab === 'fantasy' && (
          <>
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-xl font-bold text-white">
                  Fantasy Roster Manager
                </h2>
                <p className="text-xs text-slate-400">
                  Draft up to 6 athletes · +6/elim, +4/clutch, +8 win (0 on draws), +10 survive · Captain 2x
                </p>
              </div>
              <div className="text-right shrink-0">
                <div className="font-mono-num text-lg font-bold text-emerald-400">
                  {fantasy.seasonPoints} pts
                </div>
                <div className="text-[11px] text-slate-400 font-mono-num">
                  All-Time {fantasy.allTimePoints} · Last +{fantasy.lastMatchPoints}
                </div>
              </div>
            </div>

            {/* Salary Cap Bar & Kickoff Lock Notice */}
            <div className="p-3 rounded-lg bg-[#0f172a] border border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="text-slate-300 font-medium">
                  Active Roster ({fantasy.rosterIds.length}/6)
                  {fantasyLocked && (
                    <span className="ml-2 text-amber-400 font-semibold">
                      · Locked for Live Match
                    </span>
                  )}
                </span>
                <span className="font-mono-num text-slate-200">
                  Salary ${usedSalary}M / ${fantasy.salaryCap}M
                </span>
              </div>
              <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{
                    width: `${Math.min(100, (usedSalary / fantasy.salaryCap) * 100)}%`,
                  }}
                />
              </div>
              {fantasyLocked && (
                <p className="text-[11px] text-amber-300/90 pt-0.5">
                  Roster and captain are locked at kickoff. Points for this fixture are scored strictly against your kickoff lineup.
                </p>
              )}
              {fantasyError && (
                <p className="text-xs text-rose-400 pt-1">{fantasyError}</p>
              )}
            </div>

            {/* Active 6-Athlete Lineup */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-300">
                Your Active Lineup
              </h3>
              {fantasy.rosterIds.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No athletes drafted yet. Select up to 6 athletes below.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {fantasy.rosterIds.map((id) => {
                    const ath = athletes.find((a) => a.id === id);
                    if (!ath) return null;
                    const isCap = fantasy.captainId === id;
                    const lastEntry = fantasy.lastMatchBreakdown.find(
                      (b) => b.athleteId === id,
                    );
                    return (
                      <div
                        key={id}
                        className="p-2.5 rounded-lg bg-[#0f172a] border border-slate-800 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                            <span style={{ color: FACTIONS[ath.faction].primaryHex }}>
                              {FACTIONS[ath.faction].shortCode}
                            </span>
                            <span>{ath.name}</span>
                            {isCap && (
                              <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono-num">
                            ${ath.salary}M · {ath.career.eliminations}K career
                            {lastEntry ? ` · Last +${lastEntry.points}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={fantasyLocked}
                            onClick={() => {
                              const res = onSetCaptain(id);
                              if (res && !res.ok && res.error) setFantasyError(res.error);
                              else setFantasyError(null);
                            }}
                            className={`px-2 py-1 rounded text-[11px] font-medium ${
                              fantasyLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                            } ${
                              isCap
                                ? 'bg-amber-500 text-slate-950 font-semibold'
                                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                            }`}
                            title={fantasyLocked ? 'Captain locked during live match' : 'Set as 2x Captain'}
                          >
                            {isCap ? '2x Cap' : 'Cap'}
                          </button>
                          <button
                            type="button"
                            disabled={fantasyLocked}
                            onClick={() => handleFantasyClick(id)}
                            className={`px-2 py-1 rounded bg-slate-800 text-[11px] text-slate-300 ${
                              fantasyLocked
                                ? 'opacity-50 cursor-not-allowed'
                                : 'hover:bg-rose-900/70 hover:text-rose-200 cursor-pointer'
                            }`}
                          >
                            Drop
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Available Player Draft Pool */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-300">
                  Draft Pool (33 Athletes)
                </h3>
                <div className="flex items-center gap-1">
                  {(['all', 'rock', 'paper', 'scissors'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setFactionFilter(f)}
                      className={`px-2 py-0.5 rounded text-[11px] capitalize cursor-pointer ${
                        factionFilter === f
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-lg max-h-64 overflow-y-auto broadcast-scroll">
                {filteredAthletes.map((a) => {
                  const drafted = fantasy.rosterIds.includes(a.id);
                  return (
                    <div
                      key={a.id}
                      className="px-3 py-2 bg-[#0d1424] flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="font-mono-num font-bold"
                            style={{ color: FACTIONS[a.faction].primaryHex }}
                          >
                            {FACTIONS[a.faction].shortCode} #{a.number}
                          </span>
                          <span className="text-slate-100 font-medium truncate">
                            {a.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono-num">
                          SPD {a.attributes.speed} · AGG {a.attributes.aggression} · TAC{' '}
                          {a.attributes.tactics} · {a.career.fantasyPointsTotal} career pts
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={fantasyLocked}
                        onClick={() => handleFantasyClick(a.id)}
                        className={`px-2.5 py-1 rounded text-xs font-medium shrink-0 ${
                          fantasyLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                        } ${
                          drafted
                            ? 'bg-emerald-900/70 text-emerald-200 border border-emerald-700'
                            : 'bg-slate-800 hover:bg-sky-500 hover:text-slate-950 text-slate-100'
                        }`}
                      >
                        {drafted ? 'Drafted' : `Draft $${a.salary}M`}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* ================= FANS & SOCIAL FEED ================= */}
        {openTab === 'social' && (
          <>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-bold text-white">
                  Stadium Crowd & Fan Feed
                </h2>
                <span className="font-mono-num text-xs text-amber-300 font-semibold">
                  Crowd Hype {Math.round(snapshot.crowdHype)}%
                </span>
              </div>
              <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-200"
                  style={{ width: `${Math.round(snapshot.crowdHype)}%` }}
                />
              </div>
              <p className="text-xs text-slate-400">
                3D stadium crowd wave velocity, audio swell, and live AI fan commentary react dynamically to eliminations and upsets.
              </p>
            </div>

            <div className="space-y-2.5">
              {snapshot.socialPosts.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Waiting for fan reactions from the stands...
                </p>
              ) : (
                snapshot.socialPosts.map((post) => {
                  const color =
                    post.factionAffinity === 'neutral'
                      ? '#94A3B8'
                      : FACTIONS[post.factionAffinity].primaryHex;
                  return (
                    <article
                      key={post.id}
                      className="p-3 rounded-lg bg-[#0f172a] border border-slate-800 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-white">
                            {post.displayName}
                          </span>
                          <span style={{ color }}>{post.handle}</span>
                        </div>
                        <span className="text-[11px] text-sky-400 font-medium">
                          {post.tag}
                        </span>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">
                        {post.text}
                      </p>
                      <div className="text-[11px] text-slate-500 font-mono-num">
                        {post.likes} likes · {post.reposts} reposts
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </>
        )}

        {/* ================= ARCHIVES & COMMENTATOR MEMORY ================= */}
        {openTab === 'archive' && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-xl font-bold text-white">
                  Archives & Commentator Memory
                </h2>
                <p className="text-xs text-slate-400">
                  Persisted locally in IndexedDB · {memory.totalMatchesCalled} matches remembered
                </p>
              </div>
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmReset(false);
                      onResetLeague();
                    }}
                    className="px-2.5 py-1 rounded bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Confirm Wipe
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="px-2 py-1 rounded bg-slate-800 text-slate-300 text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {/* Persistent All-Time Memory Summary */}
            <div className="grid grid-cols-3 gap-2">
              {FACTION_LIST.map((f) => (
                <div
                  key={f}
                  className="p-2.5 rounded-lg bg-[#0f172a] border border-slate-800"
                >
                  <div
                    className="text-xs font-bold uppercase font-display tracking-wider"
                    style={{ color: FACTIONS[f].primaryHex }}
                  >
                    {FACTIONS[f].name} Wins
                  </div>
                  <div className="font-mono-num text-xl font-bold text-white">
                    {memory.factionAllTimeWins[f]}
                  </div>
                </div>
              ))}
            </div>

            {/* Records & Season Champions */}
            <div className="p-3 rounded-lg bg-[#0f172a] border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3 pb-1.5 border-b border-slate-800/80">
                <div>
                  <div className="font-semibold text-white">
                    Persistent Broadcast Records &amp; Championship Honour Roll
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Home Venue: The Tesseract (historical venue records preserved)
                  </div>
                </div>
                <img
                  src="/assets/tesseract-logo.png"
                  alt="The Tesseract Official Stadium Logo"
                  className="h-9 w-auto object-contain shrink-0"
                />
              </div>
              <div className="text-slate-300 space-y-1">
                <div>
                  Longest Win Streak:{' '}
                  {memory.longestWinStreak ? (
                    <span className="font-mono-num text-amber-300">
                      {FACTIONS[memory.longestWinStreak.faction].teamName} (
                      {memory.longestWinStreak.streak} in S{memory.longestWinStreak.season})
                    </span>
                  ) : (
                    <span className="text-slate-500">None recorded yet</span>
                  )}
                </div>
                <div>
                  All-Time Draws:{' '}
                  <span className="font-mono-num text-slate-100">
                    {memory.allTimeDraws ?? 0}
                  </span>
                </div>
                <div>
                  Single-Match Elimination Record:{' '}
                  {memory.highestSingleMatchElims ? (
                    <span className="font-mono-num text-sky-300">
                      {memory.highestSingleMatchElims.name} (
                      {memory.highestSingleMatchElims.eliminations}K in S
                      {memory.highestSingleMatchElims.season})
                    </span>
                  ) : (
                    <span className="text-slate-500">None recorded yet</span>
                  )}
                </div>
                {memory.seasonChampions.length > 0 && (
                  <div className="pt-1 border-t border-slate-800">
                    Season Champions:{' '}
                    {memory.seasonChampions
                      .slice(0, 5)
                      .map((c) => `S${c.season} ${FACTIONS[c.winner].shortCode}`)
                      .join(' · ')}
                  </div>
                )}
              </div>
            </div>

            {/* Active Head-to-Head Rivalries */}
            {topRivalries.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-slate-300">
                  Tracked Athlete Rivalries
                </h3>
                <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-lg overflow-hidden">
                  {topRivalries.map((r) => (
                    <div
                      key={r.key}
                      className="px-3 py-2 bg-[#0d1424] flex items-center justify-between text-xs"
                    >
                      <span>
                        <span style={{ color: FACTIONS[r.athleteAFaction].primaryHex }}>
                          {r.athleteAName}
                        </span>
                        <span className="text-slate-500"> vs </span>
                        <span style={{ color: FACTIONS[r.athleteBFaction].primaryHex }}>
                          {r.athleteBName}
                        </span>
                      </span>
                      <span className="font-mono-num text-white font-semibold">
                        {r.aOverB} – {r.bOverA}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Historical Match Archive List */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-300">
                Match Archives ({matches.length})
              </h3>
              {matches.length === 0 ? (
                <p className="text-xs text-slate-400">
                  First match is underway. Completed matches will appear here automatically.
                </p>
              ) : (
                <div className="space-y-2">
                  {matches.slice(0, 25).map((m) => {
                    const expanded = expandedMatchId === m.id;
                    const isDraw = m.isDraw || m.winner === null;
                    const winMeta = m.winner ? FACTIONS[m.winner] : null;
                    const tiedLabel =
                      m.tiedFactions && m.tiedFactions.length > 0
                        ? m.tiedFactions.map((f) => FACTIONS[f].shortCode).join('/')
                        : 'All';
                    return (
                      <div
                        key={m.id}
                        className="rounded-lg bg-[#0f172a] border border-slate-800 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedMatchId(expanded ? null : m.id)
                          }
                          className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-slate-800/60 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white flex items-center gap-2">
                              <span className="font-mono-num text-slate-400">
                                S{m.season} W{m.week} M{m.matchInWeek}
                              </span>
                              {isDraw || !winMeta ? (
                                <span className="text-slate-200">
                                  Draw ({tiedLabel})
                                </span>
                              ) : (
                                <span style={{ color: winMeta.primaryHex }}>
                                  {winMeta.teamName} Won
                                </span>
                              )}
                              {m.simulatedOffline && (
                                <span className="text-[10px] text-slate-400">
                                  · Offline Sim
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">
                              MVP: {m.mvp.name} ({m.mvp.eliminations}K) ·{' '}
                              {m.durationSeconds}s
                            </div>
                          </div>
                          <span className="text-[11px] text-sky-400 shrink-0">
                            {expanded ? 'Hide' : 'Details'}
                          </span>
                        </button>

                        {expanded && (
                          <div className="px-3 pb-3 pt-1 border-t border-slate-800 space-y-2 text-xs">
                            <div className="flex items-center justify-between text-[11px] text-slate-400">
                              <span>
                                Venue:{' '}
                                <span className="text-slate-200 font-medium">
                                  {m.venueName ?? 'The Eternal Colosseum'}
                                </span>{' '}
                                <span className="text-slate-500">
                                  (
                                  {m.arenaVersion === 'classic_rectangular_v1'
                                    ? 'Classic Rect v1'
                                    : 'Hex Pitch v1'}
                                  )
                                </span>
                              </span>
                              <span className="font-mono-num">
                                {m.overtimeTriggered ? 'Overtime' : 'Regulation'}
                              </span>
                            </div>
                            <p className="text-slate-300 leading-relaxed">
                              {m.turningPoint}
                            </p>
                            <div className="grid grid-cols-3 gap-1.5 font-mono-num text-[11px]">
                              {FACTION_LIST.map((f) => (
                                <div
                                  key={f}
                                  className="bg-slate-900/80 px-2 py-1.5 rounded"
                                >
                                  <div style={{ color: FACTIONS[f].primaryHex }}>
                                    {FACTIONS[f].shortCode} ·{' '}
                                    {TACTIC_PROFILES[m.tacticsUsed[f]].label.split(' ')[0]}
                                  </div>
                                  {m.doctrinesUsed?.[f] && (
                                    <div className="text-[10px] text-sky-300 truncate">
                                      {DOCTRINE_PROFILES[m.doctrinesUsed[f]].shortLabel}
                                    </div>
                                  )}
                                  <div className="text-slate-300">
                                    {m.eliminationsByFaction[f]}K · {m.finalCounts[f]} left
                                  </div>
                                </div>
                              ))}
                            </div>
                            <div className="space-y-1">
                              <div className="text-[11px] font-semibold text-slate-400 flex items-center gap-1">
                                <Star className="w-3 h-3 text-amber-400" />
                                <span>Top Performers</span>
                              </div>
                              {m.topPerformers.slice(0, 3).map((p) => (
                                <div
                                  key={p.athleteId}
                                  className="flex justify-between text-[11px] text-slate-300 font-mono-num"
                                >
                                  <span>
                                    {p.name} ({FACTIONS[p.faction].shortCode})
                                  </span>
                                  <span>
                                    {p.eliminations}K · {p.fantasyPoints} FPts
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
