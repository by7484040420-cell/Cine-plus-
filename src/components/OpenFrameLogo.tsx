interface OpenFrameMarkProps {
  className?: string;
}

export function OpenFrameEmblem({ className = 'h-7 w-7' }: OpenFrameMarkProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cpEmblemPlay" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fb7185" />
          <stop offset="50%" stopColor="#e11d48" />
          <stop offset="100%" stopColor="#be123c" />
        </linearGradient>
        <linearGradient id="cpEmblemRibbon" x1="22" y1="24" x2="48" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fda4af" />
          <stop offset="50%" stopColor="#fb923c" />
          <stop offset="100%" stopColor="#fda4af" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="#09090b" stroke="#27272a" strokeWidth="2" />
      <path
        d="M19 13.5 L49.5 31.2 C50.7 31.9 50.7 33.1 49.5 33.8 L19 51.5 C17.8 52.2 16.5 51.4 16.5 50 L16.5 15 C16.5 13.6 17.8 12.8 19 13.5 Z"
        fill="url(#cpEmblemPlay)"
      />
      <path
        d="M16.5 15 L31.5 32.5 L16.5 50"
        fill="none"
        stroke="#09090b"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path
        d="M44.5 27 C40 25 34 26.5 30 30.2 C27 33 27 37 30.5 39 C34 41 40 39.2 45 35.5"
        fill="none"
        stroke="#09090b"
        strokeWidth="5.2"
        strokeLinecap="round"
      />
      <path
        d="M44.5 27 C40 25 34 26.5 30 30.2 C27 33 27 37 30.5 39 C34 41 40 39.2 45 35.5"
        fill="none"
        stroke="url(#cpEmblemRibbon)"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

interface OpenFramePlayButtonProps {
  title?: string;
  compact?: boolean;
  isLive?: boolean;
}

export function OpenFramePlayButton({
  title,
  compact = false,
  isLive = false,
}: OpenFramePlayButtonProps) {
  return (
    <div className="flex flex-col items-center gap-2.5 text-center px-4">
      <div
        className={`relative flex items-center justify-center rounded-2xl border border-rose-400/50 bg-zinc-950/90 shadow-[0_16px_48px_rgba(225,29,72,0.45)] backdrop-blur-md transition-transform duration-200 group-hover/play:scale-105 ${
          compact ? 'h-16 w-16' : 'h-24 w-24 sm:h-28 sm:w-28'
        }`}
      >
        <div className="absolute inset-1.5 rounded-xl bg-gradient-to-br from-rose-600/25 via-transparent to-amber-500/15" />
        <OpenFrameEmblem
          className={compact ? 'h-12 w-12 relative z-10' : 'h-18 w-18 sm:h-22 sm:w-22 relative z-10'}
        />
      </div>
      {!compact && (
        <div className="space-y-0.5 max-w-sm">
          <p className="font-display text-xs sm:text-sm font-bold tracking-[0.14em] text-white uppercase drop-shadow">
            {isLive ? 'Tap to Watch Live' : 'Tap to Watch · CinePulse'}
          </p>
          {title && (
            <p className="truncate text-[11px] sm:text-xs text-zinc-300/90 drop-shadow">
              {title}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
