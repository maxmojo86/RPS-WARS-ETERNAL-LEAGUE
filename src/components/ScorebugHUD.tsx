import React from 'react';
import { FACTIONS } from '../engine/simulation/leagueData';
import { CoachState, FactionId, LiveMatchSnapshot } from '../types/league';

interface ScorebugHUDProps {
  snapshot: LiveMatchSnapshot;
  coaches: Record<FactionId, CoachState>;
  fantasyLastPts: number;
  fantasySeasonPts: number;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const ScorebugHUD: React.FC<ScorebugHUDProps> = ({
  snapshot,
  coaches,
  fantasySeasonPts,
}) => {
  const phaseText =
    snapshot.phase === 'live_match'
      ? snapshot.overtimeActive
        ? 'Overtime Collapse'
        : 'Live Match'
      : snapshot.phase === 'pre_match'
        ? `Kickoff in ${Math.ceil(snapshot.phaseCountdown)}s`
        : `Analyst Desk · Next in ${Math.ceil(snapshot.phaseCountdown)}s`;

  return (
    <div className="pointer-events-auto flex flex-col gap-2 max-w-[380px]">
      {/* Authentic Broadcast Network Scorebug */}
      <div className="bg-[#0b111e]/92 border border-slate-700/80 rounded-lg overflow-hidden shadow-lg">
        {/* Top broadcast header bar */}
        <div className="flex items-center justify-between gap-4 px-3.5 py-1.5 bg-[#121b2e] border-b border-slate-700/70">
          <div className="flex items-center gap-2 text-xs text-slate-200 whitespace-nowrap">
            <img
              src="/assets/tesseract-emblem.png"
              alt="The Tesseract Emblem"
              className="w-4 h-4 object-contain shrink-0"
            />
            <span className="font-display font-extrabold tracking-wider text-sm text-white">
              RPS WARS
            </span>
            <span className="text-slate-500" aria-hidden="true">·</span>
            <span className="font-mono-num text-slate-300">
              S{snapshot.season} W{snapshot.week} M{snapshot.matchInWeek}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs whitespace-nowrap">
            <span
              className={`font-semibold ${
                snapshot.overtimeActive && snapshot.phase === 'live_match'
                  ? 'text-amber-400'
                  : snapshot.phase === 'live_match'
                    ? 'text-rose-400'
                    : 'text-sky-300'
              }`}
            >
              {phaseText}
            </span>
            {snapshot.phase === 'live_match' && (
              <>
                <span className="text-slate-600" aria-hidden="true">/</span>
                <span className="font-mono-num font-bold text-white">
                  {formatClock(snapshot.matchClock)}
                </span>
              </>
            )}
          </div>
        </div>

        {/* 3-Faction Live Counter Strip */}
        <div className="grid grid-cols-3 divide-x divide-slate-800">
          {(['rock', 'paper', 'scissors'] as FactionId[]).map((fid) => {
            const meta = FACTIONS[fid];
            const alive = snapshot.counts[fid];
            const elims = snapshot.eliminations[fid];
            const isWinner =
              snapshot.phase === 'post_match' &&
              !snapshot.lastMatchWasDraw &&
              snapshot.lastWinner === fid;
            const isTiedDraw =
              snapshot.phase === 'post_match' &&
              snapshot.lastMatchWasDraw &&
              Boolean(snapshot.lastArchive?.tiedFactions.includes(fid));
            const wiped = alive === 0;

            return (
              <div
                key={fid}
                className={`px-3 py-2 transition-opacity ${
                  wiped && !isTiedDraw ? 'opacity-45 bg-slate-950/60' : 'bg-[#0b111e]/90'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className="font-display font-bold text-xs tracking-wider uppercase"
                    style={{ color: meta.primaryHex }}
                  >
                    {meta.shortCode}
                  </span>
                  <span className="font-mono-num text-xl font-bold text-white leading-none">
                    {alive}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="truncate">{coaches[fid].tacticLabel.split(' ')[0]}</span>
                  <span className="font-mono-num text-slate-300">{elims}K</span>
                </div>
                {isWinner && (
                  <div
                    className="mt-1 text-[10px] font-bold tracking-wide uppercase"
                    style={{ color: meta.primaryHex }}
                  >
                    Winner
                  </div>
                )}
                {isTiedDraw && (
                  <div className="mt-1 text-[10px] font-bold tracking-wide uppercase text-slate-300">
                    Draw (+1)
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Quiet inline rules + fantasy readout */}
        <div className="flex items-center justify-between px-3.5 py-1.5 bg-[#090e19] border-t border-slate-800/90 text-[11px] text-slate-400">
          <span>Rock &gt; Scissors &gt; Paper &gt; Rock</span>
          <span className="font-mono-num text-emerald-400 font-medium">
            Fantasy {fantasySeasonPts} pts
          </span>
        </div>
      </div>

      {/* Pre-Match Broadcast Introduction Graphic */}
      {snapshot.phase === 'pre_match' && (
        <div className="bg-[#0b111e]/92 border border-sky-500/45 rounded-lg px-3.5 py-2.5 flex items-center gap-3 shadow-lg">
          <img
            src="/assets/tesseract-logo.png"
            alt="The Tesseract Official Stadium Logo"
            className="h-11 w-auto object-contain shrink-0"
          />
          <div className="min-w-0 leading-tight">
            <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-sky-400">
              PRE-MATCH INTRODUCTION
            </div>
            <div className="font-display text-sm font-black text-white tracking-wide truncate">
              THE TESSERACT · OFFICIAL VENUE
            </div>
          </div>
        </div>
      )}

      {/* Live Elimination Ticker (latest 2 events, crisp unboxed text) */}
      {snapshot.phase === 'live_match' && snapshot.recentEliminations.length > 0 && (
        <div className="bg-[#0b111e]/88 border border-slate-800 rounded-lg px-3 py-2 space-y-1">
          {snapshot.recentEliminations.slice(0, 2).map((ev) => (
            <div
              key={ev.id}
              className="flex items-center justify-between gap-2 text-xs leading-tight"
            >
              <div className="truncate">
                <span
                  className="font-semibold"
                  style={{ color: FACTIONS[ev.killerFaction].primaryHex }}
                >
                  {ev.killerName}
                </span>
                <span className="text-slate-400"> out </span>
                <span
                  className="font-medium"
                  style={{ color: FACTIONS[ev.victimFaction].primaryHex }}
                >
                  {ev.victimName}
                </span>
              </div>
              <span className="font-mono-num text-[11px] text-slate-500 shrink-0">
                {ev.time.toFixed(0)}s
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
