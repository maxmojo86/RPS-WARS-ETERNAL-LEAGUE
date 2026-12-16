import { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Download,
  Radio,
  RotateCcw,
  ShieldAlert,
  Sliders,
  X,
} from 'lucide-react';
import {
  SCHEDULE_PRESET_LIST,
  SCHEDULE_PRESETS,
} from '../engine/broadcast/programmeDirector';
import {
  BroadcastConfig,
  BroadcastOperationMode,
  BroadcastQualityId,
  LeaguePersistentState,
  SchedulePresetId,
  SystemDiagnosticsSnapshot,
} from '../types/league';

interface OperatorDiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  getDiagnostics: () => SystemDiagnosticsSnapshot;
  broadcastConfig: BroadcastConfig;
  leagueState: LeaguePersistentState;
  onUpdateBroadcastConfig: (patch: Partial<BroadcastConfig>) => void;
  onEmergencyRecovery: () => void;
  onExportRecords: () => Promise<string>;
}

function formatUptime(totalSec: number): string {
  const sWhole = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sWhole / 3600);
  const m = Math.floor((sWhole % 3600) / 60);
  const s = sWhole % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s
    .toString()
    .padStart(2, '0')}`;
}

function formatTime(ts: number | null): string {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleTimeString();
}

/**
 * Operator-only Broadcast Controls, OBS Configuration & Long-Duration Reliability Console.
 * Strictly hidden from broadcast viewers; accessible only via ?diag=true or Ctrl+Shift+D.
 * Never exposes stream keys, credentials, or external secrets.
 */
export function OperatorDiagnosticsModal({
  open,
  onClose,
  getDiagnostics,
  broadcastConfig,
  leagueState,
  onUpdateBroadcastConfig,
  onEmergencyRecovery,
  onExportRecords,
}: OperatorDiagnosticsModalProps) {
  const [diag, setDiag] = useState<SystemDiagnosticsSnapshot | null>(null);
  const [supportUrlInput, setSupportUrlInput] = useState(
    broadcastConfig.creatorSupportUrl,
  );
  const [supportLabelInput, setSupportLabelInput] = useState(
    broadcastConfig.creatorSupportLabel,
  );
  const [maintenanceInput, setMaintenanceInput] = useState(
    broadcastConfig.maintenanceMessage,
  );
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setSupportUrlInput(broadcastConfig.creatorSupportUrl);
    setSupportLabelInput(broadcastConfig.creatorSupportLabel);
    setMaintenanceInput(broadcastConfig.maintenanceMessage);
  }, [
    broadcastConfig.creatorSupportUrl,
    broadcastConfig.creatorSupportLabel,
    broadcastConfig.maintenanceMessage,
  ]);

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
    url.searchParams.set('quality', broadcastConfig.broadcastQuality);
    url.searchParams.set('schedule', broadcastConfig.schedulePreset);
    if (broadcastConfig.reducedMotion) {
      url.searchParams.set('reducedMotion', 'true');
    } else {
      url.searchParams.delete('reducedMotion');
    }
    if (broadcastConfig.reducedEffects) {
      url.searchParams.set('reducedEffects', 'true');
    } else {
      url.searchParams.delete('reducedEffects');
    }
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

  const applyTextConfig = () => {
    onUpdateBroadcastConfig({
      creatorSupportUrl: supportUrlInput.trim(),
      creatorSupportLabel: supportLabelInput.trim() || 'Support RPSN Broadcast',
      maintenanceMessage:
        maintenanceInput.trim() ||
        'Scheduled RPSN Broadcast Maintenance — Returning Shortly',
    });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const json = await onExportRecords();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rpsn-eternal-league-S${leagueState.season}-W${leagueState.week}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/82 flex items-center justify-center p-4 pointer-events-auto">
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto bg-[#0b111e] border border-slate-700 rounded-xl shadow-2xl text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="font-display text-lg font-extrabold tracking-wide text-white">
                RPSN BROADCAST OPERATOR CONSOLE
              </h2>
              <p className="text-xs text-slate-400">
                Hidden from viewers · Toggle via Ctrl+Shift+D or ?diag=true · Zero stream keys stored
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded text-[10px] font-black uppercase tracking-wider ${
                diag.streamStatus === 'external_stream_confirmed'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/50'
              }`}
            >
              {diag.streamStatus === 'external_stream_confirmed'
                ? 'EXTERNAL STREAM CONFIRMED'
                : 'LOCAL SIMULATION ONLY'}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Close Operator Console"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {/* Separated Time Domains (Competitive vs Presentation vs Real-World Broadcast) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">
                Real-World Broadcast
              </div>
              <div className="font-mono text-lg font-bold text-white tabular-nums mt-1">
                {formatUptime(diag.realWorldBroadcastSeconds)}
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">
                Competitive Sim Clock
              </div>
              <div className="font-mono text-lg font-bold text-emerald-400 tabular-nums mt-1">
                {formatUptime(diag.competitiveSimSecondsTotal)}
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">
                Presentation / Studio
              </div>
              <div className="font-mono text-lg font-bold text-sky-300 tabular-nums mt-1">
                {formatUptime(diag.presentationSecondsTotal)}
              </div>
            </div>
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">
                Completed Matches
              </div>
              <div className="font-mono text-lg font-bold text-white tabular-nums mt-1">
                {diag.completedMatches}
              </div>
            </div>
          </div>

          {/* Long-Duration Reliability & GPU Resource Telemetry */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3.5 space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-sky-300 mb-1">
                Rendering, Memory & GPU Reliability
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Render FPS / Dropped Frames</span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {diag.fps}/{diag.targetFps} FPS · {diag.droppedFrames} dropped
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">JS Heap Used / Growth</span>
                <span className="font-mono font-bold text-white tabular-nums">
                  {diag.memoryUsedMB !== null
                    ? `${diag.memoryUsedMB} MB (${diag.memoryGrowthMB !== null && diag.memoryGrowthMB >= 0 ? '+' : ''}${diag.memoryGrowthMB ?? 0} MB)`
                    : 'N/A in browser'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">GPU Geometries / Textures</span>
                <span className="font-mono font-bold text-sky-300 tabular-nums">
                  {diag.gpuGeometries} ({diag.gpuGeometriesDelta >= 0 ? '+' : ''}
                  {diag.gpuGeometriesDelta}) · {diag.gpuTextures} (
                  {diag.gpuTexturesDelta >= 0 ? '+' : ''}
                  {diag.gpuTexturesDelta})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">WebGL Context / Speech Failures</span>
                <span className="font-mono text-slate-200 tabular-nums">
                  {diag.webglContextLosses} ctx loss · {diag.speechQueueFailures} TTS err
                </span>
              </div>
            </div>

            <div className="bg-[#11192b] border border-slate-800 rounded-lg p-3.5 space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300 mb-1">
                Persistence & Database Integrity
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Storage Backend / Last Save</span>
                <span className="font-mono font-bold text-sky-300 uppercase">
                  {diag.persistenceBackend} · {formatTime(diag.lastSuccessfulSaveAt)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Archived Matches / Est. DB Size</span>
                <span className="font-mono font-bold text-white tabular-nums">
                  {diag.archivedMatchesCount} matches · {diag.estimatedDbSizeKB} KB
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Save Failures / Unexpected Resets</span>
                <span className="font-mono text-slate-200 tabular-nums">
                  {diag.saveFailures} save err · {diag.unexpectedResets} resets
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Duplicate Commits Prevented</span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {diag.duplicateCommitsPrevented}
                </span>
              </div>
            </div>
          </div>

          {/* Operator Controls: Programme Schedule, Audio Mixer, Quality, Operation Modes */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white">
                <Sliders className="w-4 h-4 text-sky-400" />
                Programme Schedule, Audio & Quality Controls
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                Active S{leagueState.season} Locked:{' '}
                {leagueState.currentSeasonMatchesTarget ?? 18} matches
              </span>
            </div>

            {/* TV Schedule Presets */}
            <div>
              <div className="text-[11px] text-slate-400 mb-1.5">
                Television Season Schedule Preset (applies cleanly starting Season{' '}
                {leagueState.season + 1}; never modifies active season)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {SCHEDULE_PRESET_LIST.map((presetId: SchedulePresetId) => {
                  const def = SCHEDULE_PRESETS[presetId];
                  const active = broadcastConfig.schedulePreset === presetId;
                  return (
                    <button
                      key={presetId}
                      type="button"
                      onClick={() =>
                        onUpdateBroadcastConfig({ schedulePreset: presetId })
                      }
                      className={`text-left px-3 py-2 rounded-md border text-xs cursor-pointer transition-colors ${
                        active
                          ? 'bg-sky-500/20 border-sky-400 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="font-bold">{def.matchesPerSeason} Matches</div>
                      <div className="text-[10px] text-slate-400">
                        {presetId.replace('_', ' ').toUpperCase()} ({def.weeksPerSeason}w)
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Independent Volume Sliders & Quality */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <label className="block text-xs">
                <div className="flex justify-between text-slate-300 mb-1">
                  <span>Commentary Volume</span>
                  <span className="font-mono tabular-nums">
                    {Math.round(broadcastConfig.commentaryVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(broadcastConfig.commentaryVolume * 100)}
                  onChange={(e) =>
                    onUpdateBroadcastConfig({
                      commentaryVolume: Number(e.target.value) / 100,
                    })
                  }
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>

              <label className="block text-xs">
                <div className="flex justify-between text-slate-300 mb-1">
                  <span>Crowd & Stings Volume</span>
                  <span className="font-mono tabular-nums">
                    {Math.round(broadcastConfig.crowdVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(broadcastConfig.crowdVolume * 100)}
                  onChange={(e) =>
                    onUpdateBroadcastConfig({
                      crowdVolume: Number(e.target.value) / 100,
                    })
                  }
                  className="w-full accent-emerald-400 cursor-pointer"
                />
              </label>

              <div className="text-xs">
                <div className="text-slate-300 mb-1">Broadcast Render Quality</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['low', 'medium', 'high'] as BroadcastQualityId[]).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onUpdateBroadcastConfig({ broadcastQuality: q })}
                      className={`py-1.5 rounded text-[11px] font-bold uppercase cursor-pointer ${
                        broadcastConfig.broadcastQuality === q
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-slate-900 border border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Broadcast Operation Mode & Maintenance Message */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="text-xs">
                <div className="text-slate-400 mb-1.5">Broadcast Operation Mode</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'normal', label: 'Live Normal' },
                      { id: 'intermission', label: 'Intermission' },
                      { id: 'maintenance', label: 'Maintenance' },
                    ] as Array<{ id: BroadcastOperationMode; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onUpdateBroadcastConfig({ operationMode: m.id })}
                      className={`py-1.5 px-2 rounded text-[11px] font-bold cursor-pointer ${
                        broadcastConfig.operationMode === m.id
                          ? 'bg-amber-400 text-slate-950'
                          : 'bg-slate-900 border border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block text-xs">
                <span className="text-slate-400 block mb-1.5">
                  Scheduled Maintenance Slate Message
                </span>
                <input
                  type="text"
                  value={maintenanceInput}
                  onChange={(e) => setMaintenanceInput(e.target.value)}
                  onBlur={applyTextConfig}
                  className="w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-white text-xs"
                />
              </label>
            </div>

            {/* Flags & Emergency Operations */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={broadcastConfig.externalStreamConfirmed}
                    onChange={(e) =>
                      onUpdateBroadcastConfig({
                        externalStreamConfirmed: e.target.checked,
                      })
                    }
                  />
                  Confirm External OBS/Twitch Stream Active
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={broadcastConfig.reliabilityTestMode}
                    onChange={(e) =>
                      onUpdateBroadcastConfig({
                        reliabilityTestMode: e.target.checked,
                      })
                    }
                  />
                  Continuous Reliability Mode
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-sky-300">
                  <input
                    type="checkbox"
                    checked={broadcastConfig.reducedMotion}
                    onChange={(e) =>
                      onUpdateBroadcastConfig({
                        reducedMotion: e.target.checked,
                      })
                    }
                  />
                  Reduced Motion (Calm Cameras &amp; 4D Frame)
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-sky-300">
                  <input
                    type="checkbox"
                    checked={broadcastConfig.reducedEffects}
                    onChange={(e) =>
                      onUpdateBroadcastConfig({
                        reducedEffects: e.target.checked,
                      })
                    }
                  />
                  Reduced Effects (Low-Glare Lighting)
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-amber-300">
                  <input
                    type="checkbox"
                    checked={broadcastConfig.experimentalCompetitiveSuspensionEnabled}
                    onChange={(e) =>
                      onUpdateBroadcastConfig({
                        experimentalCompetitiveSuspensionEnabled: e.target.checked,
                      })
                    }
                  />
                  Experimental: Disturbance Match Pause
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={exporting}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-sky-400" />
                  {exporting ? 'Exporting...' : 'Export League JSON'}
                </button>
                <button
                  type="button"
                  onClick={onEmergencyRecovery}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-red-600/90 hover:bg-red-500 text-xs font-bold text-white cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Emergency Recovery
                </button>
              </div>
            </div>
          </div>

          {/* OBS Broadcast Mode & Creator Support Configuration */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white">
                <Radio className="w-4 h-4 text-sky-400" />
                OBS Studio Capture & Creator Support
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
                  onBlur={applyTextConfig}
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
                  onBlur={applyTextConfig}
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
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copied ? 'Copied' : 'Copy OBS URL'}
              </button>
            </div>
          </div>

          {/* Recovery Incidents Log */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300 mb-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Fault Recovery & Reliability Log ({diag.incidents.length})
            </div>
            {diag.incidents.length === 0 ? (
              <div className="text-xs text-slate-400 py-2">
                No recovery incidents recorded during this broadcast session.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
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

          {/* Private Developer Utility Entry (Hidden from Public Broadcast) */}
          <div className="bg-[#11192b] border border-slate-800 rounded-lg p-4 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
                RPSN Character Lab (Developer Asset Pipeline)
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                Private authenticated Rodin v2.5 3D commentator mesh &amp; GLB inspection studio. Isolated from live broadcast.
              </div>
            </div>
            <a
              href="/character-lab"
              className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-sky-300 whitespace-nowrap shrink-0"
            >
              Open Character Lab
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
