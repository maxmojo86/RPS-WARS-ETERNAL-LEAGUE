import React from 'react';
import { Crosshair, Shield, X } from 'lucide-react';
import { FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { LiveMatchSnapshot, StrategicPhaseId } from '../types/league';

interface TacticalOverlayProps {
  open: boolean;
  snapshot: LiveMatchSnapshot;
  onClose: () => void;
}

const PHASE_LABELS: Record<StrategicPhaseId, string> = {
  OPENING: 'Opening',
  INDIRECT_WARFARE: 'Indirect War',
  PROTECTOR_CRISIS: 'Protector Crisis',
  BETRAYAL_WINDOW: 'Betrayal Window',
  EXECUTION: 'Total Execution',
  DESPERATE_SURVIVAL: 'Survival Mode',
};

export const TacticalOverlay: React.FC<TacticalOverlayProps> = ({
  open,
  snapshot,
  onClose,
}) => {
  if (!open) return null;

  return (
    <section
      aria-label="Live Tactical Intelligence Overlay"
      className="pointer-events-auto fixed top-[104px] left-4 z-10 w-[336px] max-w-[calc(100vw-2rem)] bg-[#0b111e]/92 border border-slate-700/85 rounded-lg shadow-2xl overflow-hidden"
    >
      {/* Header */}
      <div className="px-3 py-2 bg-[#11192b] border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          <Crosshair className="w-3.5 h-3.5 text-sky-400" />
          <span className="font-display tracking-wide uppercase text-sm">
            Tactical Intelligence
          </span>
          <span className="text-[10px] font-mono-num text-slate-400">
            · 3D Arrows On
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          aria-label="Hide tactical overlay"
          title="Hide tactical overlay (T)"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Per-Faction Live Strategic Cards */}
      <div className="divide-y divide-slate-800/85">
        {FACTION_LIST.map((faction) => {
          const meta = FACTIONS[faction];
          const strat = snapshot.strategicStates[faction];
          const alive = snapshot.counts[faction];
          const threatPct = Math.round(strat.predatorThreat * 100);
          const preservePct = Math.round(strat.preyPreservation * 100);

          return (
            <div
              key={faction}
              className={`px-3 py-2.5 space-y-1.5 ${
                alive === 0 ? 'opacity-45' : ''
              }`}
            >
              {/* Row 1: Faction + Phase + Alive Count */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: meta.primaryHex }}
                  />
                  <span
                    className="font-display font-bold text-sm tracking-wide uppercase"
                    style={{ color: meta.primaryHex }}
                  >
                    {meta.name}
                  </span>
                  <span className="font-mono-num text-[11px] text-slate-300">
                    ({alive})
                  </span>
                </div>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300 bg-slate-800/90 px-1.5 py-0.5 rounded">
                  {alive === 0 ? 'Eliminated' : PHASE_LABELS[strat.phase]}
                </span>
              </div>

              {/* Row 2: Formation + Doctrine */}
              <div className="text-xs font-medium text-white truncate">
                {strat.formationLabel}{' '}
                <span className="text-slate-500">+</span>{' '}
                <span className="text-sky-300">{strat.doctrineLabel}</span>
              </div>

              {/* Row 3: Predator Threat & Prey Preservation Gauges */}
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>Predator Threat</span>
                    <span className="font-mono-num text-rose-300 font-semibold">
                      {threatPct}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-rose-500 transition-all duration-200"
                      style={{ width: `${threatPct}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span className="flex items-center gap-0.5">
                      <Shield className="w-2.5 h-2.5 text-emerald-400" />
                      Prey Preserve
                    </span>
                    <span className="font-mono-num text-emerald-300 font-semibold">
                      {preservePct}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-200"
                      style={{ width: `${preservePct}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Row 4: Current Objective & Recent Coach Instruction */}
              <div className="text-[11px] text-slate-200 leading-snug">
                {strat.objective}
              </div>
              <div className="text-[10px] text-slate-400 truncate">
                Call: {strat.lastInstruction}
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Hint */}
      <div className="px-3 py-1.5 bg-slate-900/80 border-t border-slate-800 flex items-center justify-between text-[10px] text-slate-400">
        <span>Rock &gt; Scissors &gt; Paper &gt; Rock</span>
        <span>Press T to toggle</span>
      </div>
    </section>
  );
};
