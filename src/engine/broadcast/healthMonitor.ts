import {
  RecoveryIncident,
  RecoveryIncidentCategory,
  SystemDiagnosticsSnapshot,
} from '../../types/league';

interface PerformanceMemoryLike {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}

/**
 * Operator-facing runtime health, long-duration reliability, and fault-recovery tracker
 * for autonomous 24/7 RPSN broadcasting.
 * Hidden from viewers by default; surfaced only in the Operator Diagnostics console.
 */
export class BroadcastHealthMonitor {
  private readonly startedAt = Date.now();
  private fpsSamples: number[] = [];
  private targetFps = 60;
  private droppedFrames = 0;

  private webglContextHealthy = true;
  private webglContextLosses = 0;
  private gpuGeometries = 0;
  private gpuTextures = 0;
  private initialGpuGeometries: number | null = null;
  private initialGpuTextures: number | null = null;

  private simulationHealthy = true;
  private lastSimStepAt = Date.now();
  private commentaryHealthy = true;
  private commentaryRecoveries = 0;
  private speechQueueFailures = 0;

  private persistenceHealthy = true;
  private lastSuccessfulSaveAt: number | null = null;
  private persistenceBackend: 'indexeddb' | 'localstorage_backup' | 'memory' = 'indexeddb';
  private saveFailures = 0;
  private unexpectedResets = 0;
  private duplicateCommitsPrevented = 0;
  private archivedMatchesCount = 0;
  private estimatedDbSizeKB = 0;

  private memoryInitialMB: number | null = null;

  // Strictly separated time domains
  private competitiveSimSecondsTotal = 0;
  private presentationSecondsTotal = 0;

  private externalStreamConfirmed = false;
  private reliabilityTestMode = false;

  private incidents: RecoveryIncident[] = [];
  private incidentCounter = 0;

  constructor() {
    this.memoryInitialMB = this.readHeapMB().used;
  }

  private readHeapMB(): { used: number | null; limit: number | null } {
    if (typeof performance === 'undefined') return { used: null, limit: null };
    const perfMem = (performance as unknown as { memory?: PerformanceMemoryLike }).memory;
    if (perfMem && typeof perfMem.usedJSHeapSize === 'number') {
      return {
        used: Number((perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
        limit: Number((perfMem.jsHeapSizeLimit / (1024 * 1024)).toFixed(1)),
      };
    }
    return { used: null, limit: null };
  }

  public setTargetFps(fps: number): void {
    this.targetFps = fps;
  }

  public setExternalStreamConfirmed(confirmed: boolean): void {
    this.externalStreamConfirmed = confirmed;
  }

  public setReliabilityTestMode(enabled: boolean): void {
    this.reliabilityTestMode = enabled;
  }

  public recordFrameDelta(deltaMs: number): void {
    if (deltaMs <= 0 || deltaMs > 2000) return;
    const fps = 1000 / deltaMs;
    this.fpsSamples.push(fps);
    if (this.fpsSamples.length > 45) {
      this.fpsSamples.shift();
    }
    const expectedMs = 1000 / Math.max(15, this.targetFps);
    if (deltaMs > expectedMs * 1.85) {
      this.droppedFrames += Math.max(1, Math.floor(deltaMs / expectedMs) - 1);
    }
  }

  public recordGpuMemory(geometries: number, textures: number): void {
    if (this.initialGpuGeometries === null) {
      this.initialGpuGeometries = geometries;
    }
    if (this.initialGpuTextures === null) {
      this.initialGpuTextures = textures;
    }
    this.gpuGeometries = geometries;
    this.gpuTextures = textures;
  }

  public recordSimStep(simDeltaSec = 0): void {
    this.lastSimStepAt = Date.now();
    this.simulationHealthy = true;
    this.competitiveSimSecondsTotal += simDeltaSec;
  }

  public recordPresentationTime(deltaSec: number): void {
    if (deltaSec > 0 && deltaSec < 2) {
      this.presentationSecondsTotal += deltaSec;
    }
  }

  public markSimulationDegraded(detail: string): void {
    this.simulationHealthy = false;
    this.recordIncident('simulation_stall', detail, true);
  }

  public recordWebglLost(): void {
    this.webglContextHealthy = false;
    this.webglContextLosses += 1;
    this.recordIncident(
      'webgl_context_lost',
      'WebGL context lost; switched to 2D broadcast fallback until context restores.',
      true,
    );
  }

  public recordWebglRestored(): void {
    this.webglContextHealthy = true;
    this.recordIncident(
      'webgl_context_lost',
      'WebGL context restored cleanly; resumed live 3D arena feed.',
      true,
    );
  }

  public recordCommentaryFailure(detail: string): void {
    this.commentaryHealthy = false;
    this.commentaryRecoveries += 1;
    this.speechQueueFailures += 1;
    this.recordIncident('commentary_failure', detail, true);
  }

  public recordSpeechQueueFailure(detail: string): void {
    this.speechQueueFailures += 1;
    this.recordIncident('commentary_failure', detail, true);
  }

  public markCommentaryHealthy(): void {
    this.commentaryHealthy = true;
  }

  public updatePersistenceStatus(
    ok: boolean,
    lastSavedAt: number | null,
    backend: 'indexeddb' | 'localstorage_backup' | 'memory',
    errorMsg: string | null,
    saveFailures = 0,
    archivedMatchesCount = 0,
    estimatedDbSizeKB = 0,
  ): void {
    this.persistenceHealthy = ok && backend !== 'memory';
    this.lastSuccessfulSaveAt = lastSavedAt;
    this.persistenceBackend = backend;
    this.saveFailures = Math.max(this.saveFailures, saveFailures);
    this.archivedMatchesCount = archivedMatchesCount;
    this.estimatedDbSizeKB = estimatedDbSizeKB;
    if (!ok || errorMsg) {
      this.recordIncident(
        'persistence_failure',
        errorMsg ?? 'Persistence fallback engaged; Eternal League state preserved.',
        ok,
      );
    }
  }

  public recordUnexpectedReset(detail: string): void {
    this.unexpectedResets += 1;
    this.recordIncident('emergency_recovery', detail, true);
  }

  public recordDuplicateCommitPrevented(matchId: string): void {
    this.duplicateCommitsPrevented += 1;
    this.recordIncident(
      'duplicate_commit_prevented',
      `Blocked duplicate archive commit for fixture ${matchId}.`,
      true,
    );
  }

  public recordIncident(
    category: RecoveryIncidentCategory,
    message: string,
    recovered: boolean,
  ): void {
    this.incidentCounter += 1;
    this.incidents.unshift({
      id: `inc_${this.incidentCounter}_${Date.now()}`,
      timestamp: Date.now(),
      category,
      message,
      recovered,
    });
    if (this.incidents.length > 40) {
      this.incidents.length = 40;
    }
  }

  public getAverageFps(): number {
    if (this.fpsSamples.length === 0) return 0;
    const sum = this.fpsSamples.reduce((acc, v) => acc + v, 0);
    return Number((sum / this.fpsSamples.length).toFixed(1));
  }

  public getLastSimStepAgeMs(): number {
    return Date.now() - this.lastSimStepAt;
  }

  public getSnapshot(completedMatches: number): SystemDiagnosticsSnapshot {
    const mem = this.readHeapMB();
    if (this.memoryInitialMB === null && mem.used !== null) {
      this.memoryInitialMB = mem.used;
    }
    const memoryGrowthMB =
      mem.used !== null && this.memoryInitialMB !== null
        ? Number((mem.used - this.memoryInitialMB).toFixed(2))
        : null;
    const uptimeSeconds = Math.floor((Date.now() - this.startedAt) / 1000);

    return {
      startedAt: this.startedAt,
      uptimeSeconds,
      completedMatches,
      fps: this.getAverageFps(),
      targetFps: this.targetFps,
      droppedFrames: this.droppedFrames,
      webglContextHealthy: this.webglContextHealthy,
      webglContextLosses: this.webglContextLosses,
      gpuGeometries: this.gpuGeometries,
      gpuTextures: this.gpuTextures,
      gpuGeometriesDelta:
        this.initialGpuGeometries !== null
          ? this.gpuGeometries - this.initialGpuGeometries
          : 0,
      gpuTexturesDelta:
        this.initialGpuTextures !== null
          ? this.gpuTextures - this.initialGpuTextures
          : 0,
      simulationHealthy: this.simulationHealthy,
      lastSimStepAt: this.lastSimStepAt,
      commentaryHealthy: this.commentaryHealthy,
      commentaryRecoveries: this.commentaryRecoveries,
      speechQueueFailures: this.speechQueueFailures,
      persistenceHealthy: this.persistenceHealthy,
      lastSuccessfulSaveAt: this.lastSuccessfulSaveAt,
      persistenceBackend: this.persistenceBackend,
      saveFailures: this.saveFailures,
      unexpectedResets: this.unexpectedResets,
      duplicateCommitsPrevented: this.duplicateCommitsPrevented,
      archivedMatchesCount: this.archivedMatchesCount,
      estimatedDbSizeKB: this.estimatedDbSizeKB,
      memoryUsedMB: mem.used,
      memoryInitialMB: this.memoryInitialMB,
      memoryGrowthMB,
      memoryLimitMB: mem.limit,
      competitiveSimSecondsTotal: Number(this.competitiveSimSecondsTotal.toFixed(1)),
      presentationSecondsTotal: Number(this.presentationSecondsTotal.toFixed(1)),
      realWorldBroadcastSeconds: uptimeSeconds,
      streamStatus: this.externalStreamConfirmed
        ? 'external_stream_confirmed'
        : 'local_simulation_only',
      reliabilityTestMode: this.reliabilityTestMode,
      incidents: this.incidents.map((i) => ({ ...i })),
    };
  }
}

export const broadcastHealthMonitor = new BroadcastHealthMonitor();
