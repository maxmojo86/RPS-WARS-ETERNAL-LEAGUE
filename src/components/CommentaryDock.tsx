import React from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  FastForward,
  Pause,
  Play,
  Volume2,
  VolumeX,
  Mic,
  MicOff,
} from 'lucide-react';
import { COMMENTATORS } from '../engine/commentary/types';
import {
  CameraMode,
  CommentatorId,
  LiveMatchSnapshot,
} from '../types/league';

interface CommentaryDockProps {
  snapshot: LiveMatchSnapshot;
  collapsed: boolean;
  onToggleCollapse: () => void;
  cameraMode: CameraMode;
  onChangeCamera: (mode: CameraMode) => void;
  simSpeed: number;
  onChangeSpeed: (speed: number) => void;
  paused: boolean;
  onTogglePause: () => void;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  sfxEnabled: boolean;
  onToggleSfx: () => void;
  onSkipPhase: () => void;
}

const CAMERA_OPTIONS: Array<{ id: CameraMode; label: string }> = [
  { id: 'auto', label: 'Auto Director' },
  { id: 'broadcast_wide', label: 'Wide' },
  { id: 'action_follow', label: 'Action' },
  { id: 'overhead_tactical', label: 'Tactical' },
  { id: 'sideline_low', label: 'Sideline' },
  { id: 'analyst_booth', label: 'Booth' },
];

export const CommentaryDock: React.FC<CommentaryDockProps> = ({
  snapshot,
  collapsed,
  onToggleCollapse,
  cameraMode,
  onChangeCamera,
  simSpeed,
  onChangeSpeed,
  paused,
  onTogglePause,
  voiceEnabled,
  onToggleVoice,
  sfxEnabled,
  onToggleSfx,
  onSkipPhase,
}) => {
  const activeLine = snapshot.activeLine ?? snapshot.commentaryFeed[0] ?? null;
  const activeSpeakerId: CommentatorId =
    snapshot.activeSpeaker ?? activeLine?.speaker ?? 'vance';
  const speakerMeta = COMMENTATORS[activeSpeakerId];

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(960px,95vw)] pointer-events-none flex flex-col items-center">
      {/* Collapsible Cinema / Zen Toggle */}
      <button
        type="button"
        onClick={onToggleCollapse}
        className="pointer-events-auto mb-1.5 flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#0b111e]/92 border border-slate-700/80 text-xs font-medium text-slate-300 hover:text-white hover:border-slate-500 transition-colors cursor-pointer whitespace-nowrap"
        title="Toggle Broadcast Dock (H)"
      >
        {collapsed ? (
          <>
            <ChevronUp className="w-3.5 h-3.5" />
            <span>Show Broadcast Bar</span>
          </>
        ) : (
          <>
            <ChevronDown className="w-3.5 h-3.5" />
            <span>Hide Controls</span>
          </>
        )}
      </button>

      {/* Main Unified Broadcast Dock (no backdrop-blur over WebGL) */}
      <div
        className={`w-full pointer-events-auto bg-[#0b111e]/94 border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden transition-transform duration-200 ${
          collapsed ? 'translate-y-[140%] pointer-events-none' : 'translate-y-0'
        }`}
      >
        {/* Row 1: Live Animated Commentator Lower-Third */}
        <div className="px-4 py-3 border-b border-slate-800/90 flex flex-col sm:flex-row sm:items-center gap-3">
          {/* 3 Commentator Indicators */}
          <div className="flex items-center gap-2 shrink-0">
            {(['mara', 'vance', 'brix'] as CommentatorId[]).map((cid) => {
              const meta = COMMENTATORS[cid];
              const isTalking = snapshot.activeSpeaker === cid;
              const isSelected = activeSpeakerId === cid;
              return (
                <div
                  key={cid}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border transition-colors ${
                    isTalking
                      ? 'bg-slate-800/95 border-slate-500'
                      : isSelected
                        ? 'bg-slate-900/90 border-slate-700/90'
                        : 'bg-slate-950/60 border-slate-800/70 opacity-65'
                  }`}
                >
                  <div
                    className="w-2 h-5 rounded-sm shrink-0"
                    style={{
                      backgroundColor: meta.accentHex,
                      opacity: isTalking ? 1 : 0.45,
                    }}
                  />
                  <div className="leading-tight">
                    <div className="text-xs font-semibold text-white whitespace-nowrap">
                      {meta.shortName}
                    </div>
                    <div className="text-[10px] text-slate-400 whitespace-nowrap">
                      {meta.role}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Spoken Transcript */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] text-slate-400 mb-0.5">
              <span
                className="font-semibold"
                style={{ color: speakerMeta.accentHex }}
              >
                {speakerMeta.name}
              </span>
              <span aria-hidden="true">·</span>
              <span>{speakerMeta.role}</span>
              {activeLine?.historicalTag && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-300 font-medium">
                    {activeLine.historicalTag}
                  </span>
                </>
              )}
            </div>
            <p className="text-sm text-slate-100 leading-snug line-clamp-2">
              {activeLine?.text ??
                'Standing by in the Eternal Colosseum broadcast booth...'}
            </p>
          </div>
        </div>

        {/* Row 2: Unified Broadcast Controls (Camera, Speed, Playback, Voice, Audio) */}
        <div className="px-3.5 py-2 bg-[#090e19] flex flex-wrap items-center justify-between gap-2">
          {/* Camera Selector */}
          <div className="flex items-center gap-1 overflow-x-auto">
            <Camera className="w-3.5 h-3.5 text-slate-400 mr-1 shrink-0" />
            {CAMERA_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeCamera(opt.id)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  cameraMode === opt.id
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Right Controls: Speed + Pause + Skip + Voice/SFX */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center bg-slate-900 border border-slate-800 rounded p-0.5">
              {[1, 2, 4].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => onChangeSpeed(spd)}
                  className={`px-2 py-0.5 rounded text-xs font-mono-num transition-colors cursor-pointer whitespace-nowrap ${
                    simSpeed === spd
                      ? 'bg-slate-700 text-white font-semibold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onTogglePause}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
              title={paused ? 'Resume Simulation' : 'Pause Simulation'}
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              onClick={onSkipPhase}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
              title="Advance to next broadcast phase"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>
                {snapshot.phase === 'pre_match'
                  ? 'Kickoff'
                  : snapshot.phase === 'live_match'
                    ? 'Finish'
                    : 'Next Match'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleVoice}
              className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                voiceEnabled
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
              }`}
              title="Toggle Spoken Speech Synthesis Commentary"
            >
              {voiceEnabled ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
              <span>{voiceEnabled ? 'Voice On' : 'Voice Off'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleSfx}
              className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                sfxEnabled
                  ? 'bg-sky-600 text-white hover:bg-sky-500'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
              }`}
              title="Toggle Stadium Crowd & SFX Audio"
            >
              {sfxEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span>SFX</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
