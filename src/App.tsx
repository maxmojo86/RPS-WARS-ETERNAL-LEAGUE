import { useEffect, useRef, useState } from 'react';
import { Archive, MessageSquare, Trophy, Users } from 'lucide-react';
import { BroadcastDrawer, DrawerTab } from './components/BroadcastDrawer';
import { CommentaryDock } from './components/CommentaryDock';
import { OfflineCatchupModal } from './components/OfflineCatchupModal';
import { ScorebugHUD } from './components/ScorebugHUD';
import { LeagueController, LeagueUIState } from './engine/LeagueController';
import { FACTIONS } from './engine/simulation/leagueData';
import { BroadcastEngine } from './engine/three/BroadcastEngine';
import { CameraMode } from './types/league';

export default function App() {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LeagueController | null>(null);
  const engineRef = useRef<BroadcastEngine | null>(null);

  const [uiState, setUiState] = useState<LeagueUIState | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('auto');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [openDrawer, setOpenDrawer] = useState<DrawerTab | null>(null);

  // Mount Three.js BroadcastEngine + LeagueController once
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    const controller = new LeagueController();
    controllerRef.current = controller;

    const engine = new BroadcastEngine(container, (dt) => {
      controller.tick(dt);
      engine.updateSnapshot(controller.getSnapshot());
    });
    engineRef.current = engine;

    const unsub = controller.subscribe((nextState) => {
      setUiState(nextState);
      engine.setFantasyIds(nextState.fantasy.rosterIds);
    });

    controller.initialize().then(() => {
      engine.updateSnapshot(controller.getSnapshot());
      engine.setFantasyIds(controller.getUIState().fantasy.rosterIds);
      engine.start();
    });

    return () => {
      unsub();
      engine.dispose();
      controller.dispose();
      engineRef.current = null;
      controllerRef.current = null;
    };
  }, []);

  // Keyboard shortcuts (H = toggle HUD dock, Space = pause, 1-6 = camera presets)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'Space') {
        e.preventDefault();
        controllerRef.current?.togglePause();
      } else if (e.key === 'Escape') {
        setOpenDrawer(null);
      } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
        const modes: CameraMode[] = [
          'auto',
          'broadcast_wide',
          'action_follow',
          'overhead_tactical',
          'sideline_low',
          'analyst_booth',
        ];
        const chosen = modes[Number(e.key) - 1];
        setCameraMode(chosen);
        engineRef.current?.setCameraMode(chosen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleCameraChange = (mode: CameraMode) => {
    setCameraMode(mode);
    engineRef.current?.setCameraMode(mode);
  };

  const toggleDrawer = (tab: DrawerTab) => {
    setOpenDrawer((prev) => (prev === tab ? null : tab));
  };

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#080c14]">
      {/* Dedicated Isolated WebGL Viewport Container */}
      <div
        ref={viewportRef}
        className="fixed inset-0 w-full h-full cursor-grab active:cursor-grabbing"
        aria-label="3D RPS Wars Championship Stadium"
      />

      {/* Semantic Broadcast Television HUD Layer */}
      {uiState && (
        <div className="fixed inset-0 z-10 pointer-events-none">
          {/* Top Bar: Scorebug Left + Broadcast Center Controls Right */}
          <div className="flex items-start justify-between p-4 gap-4">
            <ScorebugHUD
              snapshot={uiState.snapshot}
              coaches={uiState.leagueState.coaches}
              fantasyLastPts={uiState.fantasy.lastMatchPoints}
              fantasySeasonPts={uiState.fantasy.seasonPoints}
            />

            {/* Top-Right Compact Broadcast Navigation Buttons */}
            <nav
              aria-label="Broadcast Panels"
              className="pointer-events-auto flex items-center gap-1.5 bg-[#0b111e]/92 border border-slate-700/80 rounded-lg p-1.5 shadow-lg"
            >
              {(
                [
                  { id: 'league', label: 'League', icon: Trophy },
                  { id: 'fantasy', label: 'Fantasy', icon: Users },
                  { id: 'social', label: 'Fans', icon: MessageSquare },
                  { id: 'archive', label: 'Archives', icon: Archive },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = openDrawer === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleDrawer(item.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-slate-200 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Post-Match Winner / Draw & MVP Lower-Banner (non-obstructive upper-center) */}
          {uiState.snapshot.phase === 'post_match' &&
            uiState.snapshot.lastArchive && (
              <div className="fixed top-4 left-1/2 -translate-x-1/2 hidden lg:flex items-center gap-4 px-5 py-2.5 rounded-lg bg-[#0b111e]/92 border border-slate-700/85 shadow-xl pointer-events-auto">
                <div>
                  <div className="text-[11px] text-slate-400 font-medium">
                    Season {uiState.snapshot.lastArchive.season} · Week{' '}
                    {uiState.snapshot.lastArchive.week} Final · Analyst Desk Live
                  </div>
                  <div className="font-display text-xl font-extrabold tracking-wide text-white flex items-center gap-2">
                    {uiState.snapshot.lastArchive.isDraw ||
                    uiState.snapshot.lastArchive.winner === null ? (
                      <span className="text-slate-200">
                        {uiState.snapshot.lastArchive.drawReason === 'arena_wipeout'
                          ? 'Arena Wipeout Draw'
                          : 'Official Draw'}
                      </span>
                    ) : (
                      <span
                        style={{
                          color:
                            FACTIONS[uiState.snapshot.lastArchive.winner].primaryHex,
                        }}
                      >
                        {FACTIONS[uiState.snapshot.lastArchive.winner].teamName}
                      </span>
                    )}
                    <span className="text-slate-500 text-sm font-sans font-normal">
                      · MVP {uiState.snapshot.lastArchive.mvp.name} (
                      {uiState.snapshot.lastArchive.mvp.eliminations}K)
                    </span>
                  </div>
                </div>
              </div>
            )}

          {/* Collapsible Unified Bottom Broadcast Commentary Dock */}
          <CommentaryDock
            snapshot={uiState.snapshot}
            collapsed={dockCollapsed}
            onToggleCollapse={() => setDockCollapsed((c) => !c)}
            cameraMode={cameraMode}
            onChangeCamera={handleCameraChange}
            simSpeed={uiState.simSpeed}
            onChangeSpeed={(spd) => controllerRef.current?.setSimSpeed(spd)}
            paused={uiState.paused}
            onTogglePause={() => controllerRef.current?.togglePause()}
            voiceEnabled={uiState.voiceEnabled}
            onToggleVoice={() => controllerRef.current?.toggleVoice()}
            sfxEnabled={uiState.sfxEnabled}
            onToggleSfx={() => controllerRef.current?.toggleSfx()}
            onSkipPhase={() => controllerRef.current?.skipPhase()}
          />

          {/* Slide-Over Broadcast Center Drawer */}
          <BroadcastDrawer
            openTab={openDrawer}
            onChangeTab={(tab) => setOpenDrawer(tab)}
            onClose={() => setOpenDrawer(null)}
            uiState={uiState}
            onToggleFantasy={(id) =>
              controllerRef.current?.toggleFantasyAthlete(id) ?? { ok: false }
            }
            onSetCaptain={(id) => controllerRef.current?.setFantasyCaptain(id)}
            onFastForward={(n) => {
              controllerRef.current?.fastForwardMatches(n);
            }}
            onResetLeague={() => {
              controllerRef.current?.resetLeague();
            }}
          />

          {/* Offline Catch-Up / Batch Simulation Summary Modal */}
          {uiState.catchupReport && (
            <OfflineCatchupModal
              report={uiState.catchupReport}
              onDismiss={() => controllerRef.current?.dismissCatchupReport()}
            />
          )}
        </div>
      )}
    </main>
  );
}
