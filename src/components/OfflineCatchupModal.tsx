import React from 'react';
import { X } from 'lucide-react';
import { FACTIONS } from '../engine/simulation/leagueData';
import { OfflineCatchupReport } from '../types/league';

interface OfflineCatchupModalProps {
  report: OfflineCatchupReport;
  onDismiss: () => void;
}

export const OfflineCatchupModal: React.FC<OfflineCatchupModalProps> = ({
  report,
  onDismiss,
}) => {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 pointer-events-auto">
      <div className="w-full max-w-lg bg-[#0d1424] border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#121c30] border-b border-slate-800">
          <div>
            <h2 className="font-display text-xl font-bold text-white tracking-wide">
              {report.elapsedMinutes > 0
                ? 'Offline Catch-Up Broadcast'
                : 'Fast-Forward Simulation Complete'}
            </h2>
            <p className="text-xs text-slate-400">
              {report.elapsedMinutes > 0
                ? `${report.matchesSimulated} scheduled matches simulated during ${report.elapsedMinutes}m away`
                : `${report.matchesSimulated} scheduled matches simulated and archived to IndexedDB`}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Close recap"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between p-3 rounded-lg bg-slate-900/90 border border-slate-800 text-xs">
            <span className="text-slate-300">Fantasy Points Earned</span>
            <span className="font-mono-num text-base font-bold text-emerald-400">
              +{report.fantasyPointsEarned} pts
            </span>
          </div>

          {report.seasonTransitions.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-700/60 text-xs text-amber-200 space-y-1">
              {report.seasonTransitions.map((st) => (
                <div key={st.season} className="font-semibold">
                  Season {st.season} Champion: {FACTIONS[st.champion].teamName}
                </div>
              ))}
            </div>
          )}

          <div className="max-h-56 overflow-y-auto broadcast-scroll divide-y divide-slate-800 border border-slate-800 rounded-lg">
            {report.records.map((rec) => {
              const isDraw = rec.isDraw || rec.winner === null;
              const winMeta = rec.winner ? FACTIONS[rec.winner] : null;
              const tiedLabel =
                rec.tiedFactions && rec.tiedFactions.length > 0
                  ? rec.tiedFactions.map((f) => FACTIONS[f].shortCode).join('/')
                  : 'All';
              return (
                <div
                  key={rec.id}
                  className="px-3 py-2 bg-[#0b111e] flex items-center justify-between text-xs gap-2"
                >
                  <span className="font-mono-num text-slate-400 shrink-0">
                    S{rec.season} W{rec.week} M{rec.matchInWeek}
                  </span>
                  {isDraw || !winMeta ? (
                    <span className="font-semibold truncate text-slate-200">
                      Official Draw ({tiedLabel})
                    </span>
                  ) : (
                    <span
                      className="font-semibold truncate"
                      style={{ color: winMeta.primaryHex }}
                    >
                      {winMeta.teamName}
                    </span>
                  )}
                  <span className="text-slate-400 truncate text-right">
                    MVP {rec.mvp.name} ({rec.mvp.eliminations}K)
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onDismiss}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold cursor-pointer transition-colors"
            >
              Return to Live Broadcast
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
