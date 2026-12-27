import { useEffect, useState } from 'react';
import { OpenFrameEmblem } from './OpenFrameLogo.tsx';

interface NetflixIntroSplashProps {
  onFinish: () => void;
}

export function NetflixIntroSplash({ onFinish }: NetflixIntroSplashProps) {
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage.getItem('cp_splash_seen') === '1') {
        onFinish();
        return;
      }
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem('cp_splash_seen', '1');
      }
    } catch {
      // Ignore storage access errors in restricted webviews
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const fadeTimer = window.setTimeout(
      () => setFadingOut(true),
      prefersReduced ? 60 : 140
    );
    const doneTimer = window.setTimeout(onFinish, prefersReduced ? 100 : 260);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onFinish]);

  return (
    <div
      role="status"
      aria-label="Launching CinePulse"
      className={`fixed inset-0 z-[120] flex flex-col items-center justify-center overflow-hidden bg-[#050507] transition-opacity duration-150 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Dramatic crimson Netflix-style studio glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_62%_45%_at_50%_50%,rgba(225,29,72,0.34),rgba(159,18,57,0.12)_48%,transparent_75%)]"
      />

      {/* Crimson vertical light pillars */}
      <div
        aria-hidden="true"
        className="cp-intro-ribbon pointer-events-none absolute flex items-center justify-center gap-3 opacity-80"
      >
        <span className="h-56 w-2.5 rounded-full bg-gradient-to-b from-transparent via-rose-600 to-transparent blur-[1px]" />
        <span className="h-72 w-4 rounded-full bg-gradient-to-b from-transparent via-rose-500 to-transparent blur-[2px]" />
        <span className="h-56 w-2.5 rounded-full bg-gradient-to-b from-transparent via-amber-500/80 to-transparent blur-[1px]" />
      </div>

      {/* Centered Animated Emblem & Metallic Wordmark */}
      <div className="relative z-10 flex flex-col items-center gap-4 px-6 text-center">
        <div className="cp-intro-emblem relative flex h-24 w-24 sm:h-28 sm:w-28 items-center justify-center rounded-3xl border border-rose-500/50 bg-zinc-950/95 shadow-[0_0_60px_rgba(225,29,72,0.7)]">
          <div className="absolute inset-1 rounded-2xl bg-gradient-to-br from-rose-600/25 via-transparent to-amber-500/15" />
          <OpenFrameEmblem className="relative z-10 h-16 w-16 sm:h-20 sm:w-20" />
        </div>

        <div className="space-y-1.5">
          <h1 className="cp-intro-wordmark font-display text-3xl sm:text-5xl font-black uppercase tracking-[0.26em] bg-gradient-to-r from-rose-400 via-rose-500 to-amber-300 bg-clip-text text-transparent drop-shadow-[0_8px_28px_rgba(225,29,72,0.6)]">
            CINEPULSE
          </h1>
          <p className="text-[11px] sm:text-xs font-semibold uppercase tracking-[0.3em] text-zinc-400">
            1L+ Cinema · Fast 3G/4G Adaptive
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          setFadingOut(true);
          window.setTimeout(onFinish, 150);
        }}
        className="absolute bottom-6 right-6 z-20 rounded-full border border-white/15 bg-black/70 px-3.5 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-900 hover:text-white transition-colors"
      >
        Skip
      </button>
    </div>
  );
}
