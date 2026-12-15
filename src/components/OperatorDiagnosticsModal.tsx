import { useEffect, useState } from 'react';
import { Activity, Check, Copy, Radio, ShieldAlert, X } from 'lucide-react';
import { BroadcastConfig, SystemDiagnosticsSnapshot } from '../types/league';

interface OperatorDiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  getDiagnostics: () => SystemDiagnosticsSnapshot;
  broadcastConfig: BroadcastConfig;
  onUpdateBroadcastConfig: (patch: Partial<BroadcastConfig>) => void;
}

function formatUptime(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s
    .toString()
    .padStart(2, '0')}`;
}

function formatTime(ts: number | null): string {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleTimeString();
}

/**
 * Operator-only Broadcast Diagnostics & OBS Configuration panel.
 * Strictly hidden from viewers; accessible only via ?diag=true or Ctrl+Shift+D.
 */
export function OperatorDiagnosticsModal({
  open,
  onClose,
  getDiagnostics,
  broadcastConfig,
  onUpdateBroadcastConfig,
}: OperatorDiagnosticsModalProps) {
  const [diag, setDiag] = useState<SystemDiagnosticsSnapshot | null>(null);
  const [supportUrlInput, setSupportUrlInput] = useState(
    broadcastConfig.creatorSupportUrl,
  );
  const [supportLabelInput, setSupportLabelInput] = useState(
    broadcastConfig.creatorSupportLabel,
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSupportUrlInput(broadcastConfig.creatorSupportUrl);
    setSupportLabelInput(broadcastConfig.creatorSupportLabel);
  }, [broadcastConfig.creatorSupportUrl, broadcastConfig.creatorSupportLabel]);

  useEffect(() => {
    if (!open) return;
    setDiag(getDiagnostics());
    const id = window.setInterval(() => {
      setDiag(getDiagnostics());
    }, 1000);
    return () => window.clearInterval(id);
  }, [open, getDiagnostics]);

  if (!open || !diag) return null;

  const buildObsUrl = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('broadcast', 'true');
    url.searchParams.set('fps', String(broadcastConfig.targetFps));
    url.searchParams.delete('diag');
    if (supportUrlInput.trim()) {
      url.searchParams.set('support', supportUrlInput.trim());
    } else {
      url.searchParams.delete('support');
    }
    if (supportLabelInput.trim()) {
      url.searchParams.set('supportLabel', supportLabelInput.trim());
    } else {
      url.searchParams.delete('supportLabel');
    }
    return url.toString();
  };

  const handleCopyObsUrl = () => {
    const obsUrl = buildObsUrl();
    navigator.clipboard?.writeText(obsUrl).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const applyConfig = () => {
    onUpdateBroadcastConfig({
      creatorSupportUrl: supportUrlInput.trim(),
      creatorSupportLabel: supportLabelInput.trim() || 'Support RPSN Broadcast',
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4 pointer-events-auto">
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-[#0b111e] border border-slate-700 rounded-xl shadow-2xl text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="font-display text-lg font-extrabold tracking-wide text-white">
                RPSN OPERATOR DIAGNOSTICS
              </h2>
              <p className="text-xs text-slate-400">
                Hidden from broadcast viewers · Toggle with Ctrl+Shift+D or ?diag=true
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Close Diagnostics"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Core Health Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-400 uppercase font-semibold">
                Uptime
              </div>
              <div className="font-mono text-lg font-bold text-white tabular-nums mt-1">
                {formatUptime(diag.uptimeSeconds)}
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-400 uppercase font-semibold">
                Completed Matches
              </div>
              <div className="font-mono text-lg font-bold text-white tabular-nums mt-1">
                {diag.completedMatches}
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-400 uppercase font-semibold">
                Render FPS
              </div>
              <div className="font-mono text-lg font-bold text-emerald-400 tabular-nums mt-1">
                {diag.fps} <span className="text-xs text-slate-400">/ {diag.targetFps}</span>
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-400 uppercase font-semibold">
                JS Heap Memory
              </div>
              <div className="font-mono text-lg font-bold text-sky-300 tabular-nums mt-1">
                {diag.memoryUsedMB !== null ? `${diag.memoryUsedMB} MB` : 'N/A'}
              </div>
            </div>
          </div>

          {/* Subsystem Status Matrix */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3.5 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-400">Simulation Engine (30Hz Fixed)</span>
                <span
                  className={`font-bold ${
                    diag.simulationHealthy ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {diag.simulationHealthy ? 'HEALTHY' : 'RECOVERED'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">WebGL Context</span>
                <span
                  className={`font-bold ${
                    diag.webglContextHealthy ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {diag.webglContextHealthy ? 'ACTIVE' : 'LOST / FALLBACK'} ({diag.webglContextLosses} losses)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Commentary & TTS Queue</span>
                <span
                  className={`font-bold ${
                    diag.commentaryHealthy ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {diag.commentaryHealthy ? 'HEALTHY' : 'RECOVERED'} ({diag.commentaryRecoveries} rec)
                </span>
              </div>
            </div>

            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3.5 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-400">Persistence Backend</span>
                <span className="font-mono font-bold text-sky-300 uppercase">
                  {diag.persistenceBackend}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Last Successful Save</span>
                <span className="font-mono text-white tabular-nums">
                  {formatTime(diag.lastSuccessfulSaveAt)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Duplicate Commits Blocked</span>
                <span className="font-mono font-bold text-white tabular-nums">
                  {diag.duplicateCommitsPrevented}
                </span>
              </div>
            </div>
          </div>

          {/* OBS Broadcast Mode & Creator Support Configuration */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white">
                <Radio className="w-4 h-4 text-sky-400" />
                OBS Studio Broadcast Configuration
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateBroadcastConfig({
                      targetFps: broadcastConfig.targetFps === 30 ? 60 : 30,
                    })
                  }
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  Target: {broadcastConfig.targetFps} FPS
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateBroadcastConfig({
                      broadcastMode: !broadcastConfig.broadcastMode,
                    })
                  }
                  className={`px-3 py-1 rounded text-xs font-bold cursor-pointer ${
                    broadcastConfig.broadcastMode
                      ? 'bg-emerald-400 text-slate-950'
                      : 'bg-sky-500 text-slate-950'
                  }`}
                >
                  {broadcastConfig.broadcastMode
                    ? 'Broadcast Mode: ON'
                    : 'Enter Broadcast Mode'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs">
                <span className="text-slate-400 block mb-1">
                  Creator Support URL (optional)
                </span>
                <input
                  type="url"
                  value={supportUrlInput}
                  onChange={(e) => setSupportUrlInput(e.target.value)}
                  onBlur={applyConfig}
                  placeholder="https://ko-fi.com/yourchannel"
                  className="w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-white text-xs"
                />
              </label>
              <label className="block text-xs">
                <span className="text-slate-400 block mb-1">Support Link Label</span>
                <input
                  type="text"
                  value={supportLabelInput}
                  onChange={(e) => setSupportLabelInput(e.target.value)}
                  onBlur={applyConfig}
                  placeholder="Support RPSN Broadcast"
                  className="w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-white text-xs"
                />
              </label>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                readOnly
                value={buildObsUrl()}
                className="flex-1 px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300"
              />
              <button
                type="button"
                onClick={handleCopyObsUrl}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy OBS URL'}
              </button>
            </div>
          </div>

          {/* Recovery Incidents Log */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300 mb-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Fault Recovery Incidents ({diag.incidents.length})
            </div>
            {diag.incidents.length === 0 ? (
              <div className="text-xs text-slate-400 py-2">
                No recovery incidents recorded during this broadcast session.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {diag.incidents.map((inc) => (
                  <div
                    key={inc.id}
                    className="flex items-start justify-between gap-3 bg-slate-900/90 border border-slate-800 rounded px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-mono text-[10px] uppercase text-amber-300 mr-2">
                        [{inc.category}]
                      </span>
                      <span className="text-slate-200">{inc.message}</span>
                    </div>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                      {formatTime(inc.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
