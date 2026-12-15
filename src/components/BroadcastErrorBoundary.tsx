import React from 'react';
import { broadcastHealthMonitor } from '../engine/broadcast/healthMonitor';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
  recoveryCount: number;
}

/**
 * Automatic self-healing ErrorBoundary for 24/7 unattended OBS broadcasting.
 * Logs rendering failures to BroadcastHealthMonitor and automatically retries
 * rendering after a short stabilization pause so the Eternal League never halts.
 */
export class BroadcastErrorBoundary extends React.Component<Props, State> {
  private recoveryTimer: number | null = null;

  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      recoveryCount: 0,
    };
  }

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected render error',
    };
  }

  public componentDidCatch(error: Error): void {
    broadcastHealthMonitor.recordIncident(
      'render_failure',
      `UI ErrorBoundary caught: ${error?.message || 'unknown error'}. Auto-recovering broadcast.`,
      true,
    );

    if (this.recoveryTimer !== null) {
      window.clearTimeout(this.recoveryTimer);
    }
    this.recoveryTimer = window.setTimeout(() => {
      this.setState((prev) => ({
        hasError: false,
        errorMessage: '',
        recoveryCount: prev.recoveryCount + 1,
      }));
    }, 2200);
  }

  public componentWillUnmount(): void {
    if (this.recoveryTimer !== null) {
      window.clearTimeout(this.recoveryTimer);
    }
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 bg-[#080c14] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#0d1526] border border-slate-700 rounded-lg p-6 text-center space-y-3 shadow-2xl">
            <div className="text-xs font-bold tracking-[0.2em] uppercase text-sky-400">
              RPSN Broadcast Signal Recovery
            </div>
            <h1 className="font-display text-2xl font-extrabold text-white">
              Restoring Live Stadium Feed
            </h1>
            <p className="text-sm text-slate-300">
              The Eternal League simulation and league records remain intact. Reconnecting broadcast graphics automatically.
            </p>
            <div className="text-xs text-slate-500 font-mono truncate">
              {this.state.errorMessage}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
