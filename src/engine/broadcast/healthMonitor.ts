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
 * Operator-facing runtime health & fault-recovery tracker for 24/7 RPSN broadcasting.
 * Hidden from viewers by default; surfaced only in the Operator Diagnostics modal.
 */
export class BroadcastHealthMonitor {
  private readonly startedAt = Date.now();
  private fpsSamples: number[] = [];
  private targetFps = 60;
  private webglContextHealthy = true;
  private webglContextLosses = 0;
  private simulationHealthy = true;
  private lastSimStepAt = Date.now();
  private commentaryHealthy = true;
  private commentaryRecoveries = 0;
  private persistenceHealthy = true;
  private lastSuccessfulSaveAt: number | null = null;
  private persistenceBackend: 'indexeddb' | 'localstorage_backup' | 'memory' = 'indexeddb';
  private duplicateCommitsPrevented = 0;
  private incidents: RecoveryIncident[] = [];
  private incidentCounter = 0;

  public setTargetFps(fps: number): void {
    this.targetFps = fps;
  }

  public recordFrameDelta(deltaMs: number): void {
    if (deltaMs <= 0 || deltaMs > 2000) return;
    const fps = 1000 / deltaMs;
    this.fpsSamples.push(fps);
    if (this.fpsSamples.length > 45) {
      this.fpsSamples.shift();
    }
  }

  public recordSimStep(): void {
    this.lastSimStepAt = Date.now();
    this.simulationHealthy = true;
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
  ): void {
    this.persistenceHealthy = ok && backend !== 'memory';
    this.lastSuccessfulSaveAt = lastSavedAt;
    this.persistenceBackend = backend;
    if (!ok || errorMsg) {
      this.recordIncident(
        'persistence_failure',
        errorMsg ?? 'Persistence fallback engaged; Eternal League state preserved.',
        ok,
      );
    }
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
    let memoryUsedMB: number | null = null;
    let memoryLimitMB: number | null = null;
    if (typeof performance !== 'undefined') {
      const perfMem = (performance as unknown as { memory?: PerformanceMemoryLike }).memory;
      if (perfMem && typeof perfMem.usedJSHeapSize === 'number') {
        memoryUsedMB = Number((perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1));
        memoryLimitMB = Number((perfMem.jsHeapSizeLimit / (1024 * 1024)).toFixed(1));
      }
    }

    return {
      startedAt: this.startedAt,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      completedMatches,
      fps: this.getAverageFps(),
      targetFps: this.targetFps,
      webglContextHealthy: this.webglContextHealthy,
      webglContextLosses: this.webglContextLosses,
      simulationHealthy: this.simulationHealthy,
      lastSimStepAt: this.lastSimStepAt,
      commentaryHealthy: this.commentaryHealthy,
      commentaryRecoveries: this.commentaryRecoveries,
      persistenceHealthy: this.persistenceHealthy,
      lastSuccessfulSaveAt: this.lastSuccessfulSaveAt,
      persistenceBackend: this.persistenceBackend,
      duplicateCommitsPrevented: this.duplicateCommitsPrevented,
      memoryUsedMB,
      memoryLimitMB,
      incidents: this.incidents.map((i) => ({ ...i })),
    };
  }
}

export const broadcastHealthMonitor = new BroadcastHealthMonitor();
