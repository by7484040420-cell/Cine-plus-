import { Component, type ErrorInfo, type ReactNode } from 'react';
import { performanceEngine } from '../utils/smartBrain/performanceEngine.ts';

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: 'app' | 'player';
  onRecover?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected playback error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    performanceEngine.recordRecoveredError();
    console.error('[CinePulse ErrorBoundary]', error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onRecover?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.variant === 'player') {
      return (
        <div className="rounded-none sm:rounded-2xl border-y sm:border border-rose-500/35 bg-zinc-950/95 p-6 text-center space-y-3 my-2">
          <p className="text-sm font-bold text-white">Player recovered safely</p>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            The video player hit an unexpected error, so CinePulse isolated it without closing the app.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex min-h-[38px] items-center justify-center rounded-xl bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
            >
              Retry Player
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#060609] text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/35 bg-zinc-950/95 p-6 text-center space-y-4 shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/15 text-rose-400 text-xl font-bold">
            !
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold text-white">App Recovered Safely</h1>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Something went wrong while loading a movie or screen. Tap Continue to resume without closing the app.
            </p>
            {this.state.message && (
              <p className="text-[11px] text-zinc-500 font-mono break-words pt-1">
                {this.state.message.slice(0, 140)}
              </p>
            )}
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
            >
              Continue App
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-white/15 bg-zinc-900 px-5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 transition-colors"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
