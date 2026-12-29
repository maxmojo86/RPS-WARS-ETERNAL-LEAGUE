import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Archive, Award, Crosshair, MessageSquare, Radio, Trophy, Users } from 'lucide-react';
import { BroadcastDrawer, DrawerTab } from './components/BroadcastDrawer';
import { BroadcastErrorBoundary } from './components/BroadcastErrorBoundary';
import { CommentaryDock } from './components/CommentaryDock';
import { OfflineCatchupModal } from './components/OfflineCatchupModal';
import { OperatorDiagnosticsModal } from './components/OperatorDiagnosticsModal';
import { RPSNBroadcastOverlay } from './components/RPSNBroadcastOverlay';
import { ScorebugHUD } from './components/ScorebugHUD';
import { TacticalOverlay } from './components/TacticalOverlay';
import {
  DEFAULT_BROADCAST_CONFIG,
  LeagueController,
  LeagueUIState,
} from './engine/LeagueController';
import { FACTIONS } from './engine/simulation/leagueData';
import { BroadcastEngine } from './engine/three/BroadcastEngine';
import {
  BroadcastConfig,
  BroadcastQualityId,
  CameraMode,
  SchedulePresetId,
} from './types/league';
import { isPrivateCharacterLabRoute } from './shared/characterLabTypes';
import { isCommercialAdminRoute, isFanZoneRoute } from './shared/fanzoneTypes';

function parseBroadcastUrlConfig(): Partial<BroadcastConfig> {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  const broadcastMode =
    params.get('broadcast') === 'true' || params.get('broadcast') === '1';
  const diagnosticsEnabled =
    params.get('diag') === 'true' || params.get('diag') === '1';
  const fpsParam = Number(params.get('fps'));
  const targetFps =
    fpsParam === 30 || fpsParam === 60
      ? fpsParam
      : broadcastMode
        ? 30
        : DEFAULT_BROADCAST_CONFIG.targetFps;
  const creatorSupportUrl = params.get('support') ?? '';
  const creatorSupportLabel =
    params.get('supportLabel') ?? DEFAULT_BROADCAST_CONFIG.creatorSupportLabel;
  const schedParam = params.get('schedule');
  const schedulePreset: SchedulePresetId =
    schedParam === 'development' ||
    schedParam === 'standard' ||
    schedParam === 'extended' ||
    schedParam === 'eternal_tv'
      ? schedParam
      : DEFAULT_BROADCAST_CONFIG.schedulePreset;
  const qualParam = params.get('quality');
  const broadcastQuality: BroadcastQualityId =
    qualParam === 'low' || qualParam === 'medium' || qualParam === 'high'
      ? qualParam
      : DEFAULT_BROADCAST_CONFIG.broadcastQuality;
  const reliabilityTestMode =
    params.get('reliability') === 'true' || params.get('reliability') === '1';
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reducedMotionParam = params.get('reducedMotion');
  const reducedMotion =
    reducedMotionParam !== null
      ? reducedMotionParam === 'true' || reducedMotionParam === '1'
      : prefersReducedMotion;
  const reducedEffects =
    params.get('reducedEffects') === 'true' || params.get('reducedEffects') === '1';

  return {
    broadcastMode,
    diagnosticsEnabled,
    targetFps,
    creatorSupportUrl,
    creatorSupportLabel,
    schedulePreset,
    broadcastQuality,
    reliabilityTestMode,
    reducedMotion,
    reducedEffects,
  };
}

const LazyCharacterLabApp = lazy(
  () => import('./characterLab/CharacterLabApp'),
);
const LazyFanZoneApp = lazy(() => import('./fanzone/FanZoneApp'));
const LazyCommercialAdminApp = lazy(
  () => import('./fanzone/CommercialAdminApp'),
);

function AppContent({ onOpenFanZone }: { onOpenFanZone: () => void }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LeagueController | null>(null);
  const engineRef = useRef<BroadcastEngine | null>(null);

  const [uiState, setUiState] = useState<LeagueUIState | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('auto');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [openDrawer, setOpenDrawer] = useState<DrawerTab | null>(null);
  const [tacticalOverlayOpen, setTacticalOverlayOpen] = useState(false);
  const [webglHealthy, setWebglHealthy] = useState(true);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState<boolean>(
    () => Boolean(parseBroadcastUrlConfig().diagnosticsEnabled),
  );

  // Mount Three.js BroadcastEngine + LeagueController once
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    const initialConfig = parseBroadcastUrlConfig();
    const controller = new LeagueController(undefined, initialConfig);
    controllerRef.current = controller;

    const engine = new BroadcastEngine(
      container,
      (dt) => {
        controller.tick(dt);
        engine.updateSnapshot(controller.getSnapshot());
      },
      (healthy) => {
        setWebglHealthy(healthy);
      },
    );
    engine.setTargetFps(initialConfig.targetFps ?? 60);
    if (initialConfig.broadcastQuality) {
      engine.setBroadcastQuality(initialConfig.broadcastQuality);
    }
    engine.setAccessibility(
      Boolean(initialConfig.reducedMotion),
      Boolean(initialConfig.reducedEffects),
    );
    engineRef.current = engine;

    const unsub = controller.subscribe((nextState) => {
      setUiState(nextState);
      engine.setFantasyIds(nextState.fantasy.rosterIds);
      engine.setTargetFps(nextState.broadcastConfig.targetFps);
      engine.setBroadcastQuality(nextState.broadcastConfig.broadcastQuality);
      engine.setAccessibility(
        nextState.broadcastConfig.reducedMotion,
        nextState.broadcastConfig.reducedEffects,
      );
    });

    const unsubCommercial = engine.subscribeCommercialFeed((feed) => {
      controller.applyCommercialFeed(feed);
    });
    controller.onProgrammeSponsorAcknowledged = (progId, campaignId, placementId) => {
      const snap = controller.getSnapshot();
      engine.recordProgrammeSponsorAcknowledgement(
        campaignId,
        placementId,
        snap.matchId,
        snap.season,
        progId,
      );
    };

    controller.initialize().then(() => {
      engine.updateSnapshot(controller.getSnapshot());
      engine.setFantasyIds(controller.getUIState().fantasy.rosterIds);
      engine.start();
    });

    return () => {
      unsub();
      unsubCommercial();
      controller.onProgrammeSponsorAcknowledged = null;
      engine.dispose();
      controller.dispose();
      engineRef.current = null;
      controllerRef.current = null;
    };
  }, []);

  // Keyboard shortcuts (Ctrl+Shift+D = operator diagnostics, H = toggle dock, Space = pause, 1-6 = cameras)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.altKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDiagnosticsOpen((prev) => !prev);
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.key === 't' || e.key === 'T') {
        setTacticalOverlayOpen((prev) => {
          const next = !prev;
          engineRef.current?.setTacticalOverlayVisible(next);
          return next;
        });
      } else if (e.code === 'Space') {
        e.preventDefault();
        controllerRef.current?.togglePause();
      } else if (e.key === 'Escape') {
        setOpenDrawer(null);
        setDiagnosticsOpen(false);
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

  const toggleTacticalOverlay = () => {
    setTacticalOverlayOpen((prev) => {
      const next = !prev;
      engineRef.current?.setTacticalOverlayVisible(next);
      return next;
    });
  };

  const toggleBroadcastMode = (enabled: boolean) => {
    controllerRef.current?.updateBroadcastConfig({
      broadcastMode: enabled,
      targetFps: enabled ? 30 : 60,
    });
  };

  const isBroadcastMode = Boolean(uiState?.broadcastConfig.broadcastMode);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#080c14]">
      {/* Dedicated Isolated WebGL Viewport Container */}
      <div
        ref={viewportRef}
        className="fixed inset-0 w-full h-full cursor-grab active:cursor-grabbing"
        aria-label="The Tesseract — 3D RPS Wars Championship Stadium"
      />

      {/* Mode A: Fullscreen OBS-Ready RPSN Broadcast Television Mode (?broadcast=true) */}
      {uiState && isBroadcastMode && (
        <RPSNBroadcastOverlay
          uiState={uiState}
          webglHealthy={webglHealthy}
          onExitBroadcast={() => toggleBroadcastMode(false)}
        />
      )}

      {/* Mode B: Standard Interactive Studio HUD */}
      {uiState && !isBroadcastMode && (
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
              <button
                type="button"
                onClick={onOpenFanZone}
                title="Open RPSN FanZone — Sponsor Athletes, Fan Wall & Virtual Supporters"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-amber-400 text-slate-950 hover:bg-amber-300"
              >
                <Award className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">FanZone</span>
              </button>
              <button
                type="button"
                onClick={() => toggleBroadcastMode(true)}
                title="Enter Fullscreen OBS-Ready RPSN Broadcast Mode (?broadcast=true)"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-red-600/90 text-white hover:bg-red-500"
              >
                <Radio className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">RPSN TV</span>
              </button>
              <button
                type="button"
                onClick={toggleTacticalOverlay}
                title="Toggle Tactical Intelligence Overlay & 3D Arrows (T)"
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tacticalOverlayOpen
                    ? 'bg-emerald-400 text-slate-950'
                    : 'text-slate-200 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Tactics</span>
              </button>
              <div className="w-px h-5 bg-slate-700/80 mx-0.5" />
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

          {/* Optional Tactical Intelligence Overlay (Hidden by Default) */}
          <TacticalOverlay
            open={tacticalOverlayOpen}
            snapshot={uiState.snapshot}
            onClose={() => {
              setTacticalOverlayOpen(false);
              engineRef.current?.setTacticalOverlayVisible(false);
            }}
          />

          {/* Compact The Hand Referee Callout (Live warnings / orders / overtime) */}
          {uiState.snapshot.phase === 'live_match' &&
            (uiState.snapshot.refereeState.signal === 'passivity_warning' ||
              uiState.snapshot.refereeState.signal === 'engagement_order' ||
              uiState.snapshot.refereeState.signal === 'overtime') && (
              <div className="fixed top-4 left-1/2 -translate-x-1/2 hidden lg:flex items-center gap-3 px-4 py-2 rounded-lg bg-[#0b111e]/94 border border-amber-500/70 shadow-xl">
                <div className="text-center">
                  <div className="text-[10px] font-bold tracking-[0.16em] uppercase text-amber-300">
                    The Hand · Official Referee (Observation Only)
                  </div>
                  <div className="font-display text-sm font-black text-white">
                    {uiState.snapshot.refereeState.label}
                  </div>
                </div>
              </div>
            )}

          {/* Post-Match Winner / Championship Ceremony & MVP Lower-Banner (non-obstructive upper-center) */}
          {uiState.snapshot.phase === 'post_match' &&
            uiState.snapshot.lastArchive && (() => {
              const arch = uiState.snapshot.lastArchive;
              const isChampCeremony =
                arch.week === uiState.snapshot.seasonWeeksTarget &&
                arch.matchInWeek === 3;
              return (
                <div
                  className={`fixed top-4 left-1/2 -translate-x-1/2 hidden lg:flex items-center gap-4 px-5 py-2.5 rounded-lg bg-[#0b111e]/94 shadow-xl pointer-events-auto border ${
                    isChampCeremony ? 'border-amber-400/85' : 'border-slate-700/85'
                  }`}
                >
                  {isChampCeremony && (
                    <img
                      src="/assets/tesseract-logo.png"
                      alt="The Tesseract Official Stadium Logo"
                      className="h-12 w-auto object-contain shrink-0"
                    />
                  )}
                  <div>
                    <div
                      className={`text-[11px] font-medium ${
                        isChampCeremony
                          ? 'text-amber-300 font-bold uppercase tracking-wider'
                          : 'text-slate-400'
                      }`}
                    >
                      {isChampCeremony
                        ? `The Tesseract · Season ${arch.season} Championship Ceremony`
                        : `Season ${arch.season} · Week ${arch.week} Final · Analyst Desk Live`}
                    </div>
                    <div className="font-display text-xl font-extrabold tracking-wide text-white flex items-center gap-2">
                      {arch.isDraw || arch.winner === null ? (
                        <span className="text-slate-200">
                          {arch.drawReason === 'arena_wipeout'
                            ? 'Arena Wipeout Draw'
                            : 'Official Draw'}
                        </span>
                      ) : (
                        <span
                          style={{
                            color: FACTIONS[arch.winner].primaryHex,
                          }}
                        >
                          {FACTIONS[arch.winner].teamName}
                          {isChampCeremony ? ' · Champions' : ''}
                        </span>
                      )}
                      <span className="text-slate-500 text-sm font-sans font-normal">
                        · MVP {arch.mvp.name} ({arch.mvp.eliminations}K)
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()}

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

      {/* Hidden Operator Diagnostics Modal (?diag=true or Ctrl+Shift+D) */}
      {uiState && controllerRef.current && (
        <OperatorDiagnosticsModal
          open={diagnosticsOpen}
          onClose={() => setDiagnosticsOpen(false)}
          getDiagnostics={() => controllerRef.current!.getDiagnostics()}
          broadcastConfig={uiState.broadcastConfig}
          leagueState={uiState.leagueState}
          onUpdateBroadcastConfig={(patch) =>
            controllerRef.current?.updateBroadcastConfig(patch)
          }
          onEmergencyRecovery={() =>
            controllerRef.current?.triggerEmergencyRecovery()
          }
          onExportRecords={() =>
            controllerRef.current!.exportLeagueRecordsJSON()
          }
        />
      )}
    </main>
  );
}

type AppRouteView = 'broadcast' | 'character_lab' | 'fanzone' | 'commercial_admin';

function resolveCurrentView(): AppRouteView {
  if (typeof window === 'undefined') return 'broadcast';
  if (
    isPrivateCharacterLabRoute(
      window.location.pathname,
      window.location.search,
    )
  ) {
    return 'character_lab';
  }
  if (isCommercialAdminRoute(window.location)) return 'commercial_admin';
  if (isFanZoneRoute(window.location)) return 'fanzone';
  return 'broadcast';
}

export default function App() {
  const [view, setView] = useState<AppRouteView>(() => resolveCurrentView());

  useEffect(() => {
    const onPopState = () => setView(resolveCurrentView());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = (target: Exclude<AppRouteView, 'character_lab'>) => {
    const path =
      target === 'fanzone'
        ? '/fanzone'
        : target === 'commercial_admin'
          ? '/commercial-admin'
          : '/';
    if (typeof window !== 'undefined' && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setView(target);
  };

  if (view === 'character_lab') {
    return (
      <BroadcastErrorBoundary>
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#090d16] text-slate-300 flex items-center justify-center text-xs font-mono">
              Loading private RPSN Character Lab...
            </div>
          }
        >
          <LazyCharacterLabApp />
        </Suspense>
      </BroadcastErrorBoundary>
    );
  }

  if (view === 'fanzone') {
    return (
      <BroadcastErrorBoundary>
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#070b13] text-slate-300 flex items-center justify-center text-xs font-mono">
              Loading RPSN FanZone...
            </div>
          }
        >
          <LazyFanZoneApp
            onReturnToBroadcast={() => navigateTo('broadcast')}
            onOpenCommercialAdmin={() => navigateTo('commercial_admin')}
          />
        </Suspense>
      </BroadcastErrorBoundary>
    );
  }

  if (view === 'commercial_admin') {
    return (
      <BroadcastErrorBoundary>
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#070b13] text-slate-300 flex items-center justify-center text-xs font-mono">
              Loading private RPSN Commercial Manager...
            </div>
          }
        >
          <LazyCommercialAdminApp
            onReturnToBroadcast={() => navigateTo('broadcast')}
            onOpenFanZone={() => navigateTo('fanzone')}
          />
        </Suspense>
      </BroadcastErrorBoundary>
    );
  }

  return (
    <BroadcastErrorBoundary>
      <AppContent onOpenFanZone={() => navigateTo('fanzone')} />
    </BroadcastErrorBoundary>
  );
}
