import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  Download,
  Heart,
  Loader2,
  MessageCircle,
  Phone,
  Plus,
  Send,
  Share2,
  UserPlus,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { DirectMessage, ReelComment, ReelItem, SocialUser } from '../types/social.ts';
import { apiUrl, resolveMediaUrl } from '../utils/appRuntime.ts';
import {
  fetchClientDailymotionVideos,
  fetchClientPeerTubeReels,
} from '../utils/clientFallbacks.ts';
import { BUNDLED_STARTER_REELS } from '../data/bundledReels.ts';
import { sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import { downloadToPhoneFiles, resolveVideoDownload } from '../utils/mobileDownload.ts';
import { CleanCinemaFrame } from './CleanCinemaFrame.tsx';
import { OpenFramePlayButton } from './OpenFrameLogo.tsx';
import type { LocalSocialIdentity, ReelUpdateEvent } from '../hooks/useSocialNetwork.ts';

type ReelCategory = 'all' | 'hindi' | 'bhojpuri' | 'cricket' | 'comedy' | 'following';

interface ReelsFeedProps {
  me: LocalSocialIdentity;
  followingIds: string[];
  users: SocialUser[];
  lastReelEvent: ReelUpdateEvent | null;
  onToggleFollow: (targetUserId: string) => void;
  onToggleLike: (reelId: string) => void;
  onAddComment: (reelId: string, text: string) => void;
  onMessageCreator: (creator: Pick<SocialUser, 'userId' | 'displayName' | 'handle' | 'avatarColor'>) => void;
  onCallCreator: (creator: Pick<SocialUser, 'userId' | 'displayName' | 'handle' | 'avatarColor'>, mode: 'audio' | 'video') => void;
  onShareReelToUser: (toUserId: string, reel: DirectMessage['reelShare']) => void;
}

export function ReelsFeed({
  me,
  followingIds,
  users,
  lastReelEvent,
  onToggleFollow,
  onToggleLike,
  onAddComment,
  onMessageCreator,
  onCallCreator,
  onShareReelToUser,
}: ReelsFeedProps) {
  const [category, setCategory] = useState<ReelCategory>('all');
  const [reels, setReels] = useState<ReelItem[]>(() =>
    [...BUNDLED_STARTER_REELS].sort((a, b) => (a.kind === 'video' ? -1 : b.kind === 'video' ? 1 : 0))
  );
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(false);

  // Comment & Share drawers
  const [commentReelId, setCommentReelId] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [shareReel, setShareReel] = useState<ReelItem | null>(null);
  const [shareCopied, setShareCopied] = useState(false);

  // Upload Short Reel Sheet
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCat, setUploadCat] = useState<'hindi' | 'bhojpuri' | 'cricket' | 'comedy'>('hindi');
  const [uploadUrlInput, setUploadUrlInput] = useState('');
  const [uploadingPct, setUploadingPct] = useState<number | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  // Mobile File Download state
  const [downloadingReelId, setDownloadingReelId] = useState<string | null>(null);
  const [downloadToast, setDownloadToast] = useState<string | null>(null);

  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as { __openframeCloseReelsSheet?: () => boolean };
    if (commentReelId !== null || shareReel !== null || uploadOpen) {
      win.__openframeCloseReelsSheet = () => {
        if (commentReelId !== null) {
          setCommentReelId(null);
          return true;
        }
        if (shareReel !== null) {
          setShareReel(null);
          setShareCopied(false);
          return true;
        }
        if (uploadOpen) {
          setUploadOpen(false);
          return true;
        }
        return false;
      };
    } else {
      delete win.__openframeCloseReelsSheet;
    }
    return () => {
      delete win.__openframeCloseReelsSheet;
    };
  }, [commentReelId, shareReel, uploadOpen]);

  const showToast = useCallback((msg: string, autoHideMs = 4200) => {
    setDownloadToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (autoHideMs > 0) {
      toastTimerRef.current = window.setTimeout(() => {
        setDownloadToast(null);
        toastTimerRef.current = null;
      }, autoHideMs);
    }
  }, []);

  const handleDownloadReel = useCallback(
    async (reel: ReelItem) => {
      if (downloadingReelId) return;
      setDownloadingReelId(reel.id);
      showToast('Checking direct MP4 file for this reel...', 0);
      try {
        const resolved = await resolveVideoDownload({
          url: reel.videoUrl,
          title: reel.title,
          category: 'Reels',
        });
        if (!resolved.downloadable || !resolved.directUrl) {
          showToast(
            resolved.reason ||
              'Direct MP4 is unavailable for external embed reels. Uploaded or OpenTube reels save directly to phone.',
            4800
          );
          return;
        }
        const result = await downloadToPhoneFiles({
          directUrl: resolved.directUrl,
          title: reel.title,
          filename: resolved.filename,
          onProgress: (info) => {
            showToast(info.label, info.status === 'completed' || info.status === 'started' ? 4000 : 0);
          },
        });
        showToast(result.message, 4500);
      } catch {
        showToast('Could not download this reel right now.', 4000);
      } finally {
        setDownloadingReelId(null);
      }
    },
    [downloadingReelId, showToast]
  );

  const loadReels = useCallback(
    async (cat: ReelCategory, targetPage = 1, append = false) => {
      setLoading(true);
      let fetched: ReelItem[] = [];
      let nextHasMore = targetPage < 10;

      try {
        const res = await fetch(
          apiUrl(
            `/api/reels?cat=${encodeURIComponent(cat)}&page=${targetPage}&viewerId=${encodeURIComponent(
              me.userId
            )}`
          ),
          { signal: AbortSignal.timeout(9000) }
        );
        if (res.ok) {
          const data = (await res.json()) as { items?: ReelItem[]; hasMore?: boolean };
          fetched = Array.isArray(data.items) ? data.items : [];
          if (typeof data.hasMore === 'boolean') nextHasMore = data.hasMore;
        }
      } catch {
        // Fallback to direct client CORS shorts below
      }

      if (fetched.length === 0 && cat !== 'following') {
        const ptQMap: Record<Exclude<ReelCategory, 'following'>, string> = {
          all: 'music dance short film',
          hindi: 'india music dance',
          bhojpuri: 'indian folk dance',
          cricket: 'cricket sports highlight',
          comedy: 'comedy short clip',
        };
        const dmQMap: Record<Exclude<ReelCategory, 'following'>, string> = {
          all: 'hindi bollywood dance short clip',
          hindi: 'hindi song status short clip',
          bhojpuri: 'bhojpuri dance video short clip',
          cricket: 'cricket sixes match short clip',
          comedy: 'hindi comedy short clip',
        };
        const [ptReels, dmItems] = await Promise.all([
          fetchClientPeerTubeReels(ptQMap[cat], targetPage, 8),
          fetchClientDailymotionVideos(dmQMap[cat], 'Hindi Songs', 10, targetPage, 8),
        ]);
        const mappedPt: ReelItem[] = ptReels.map((p) => ({
          id: p.id,
          title: p.title,
          caption: `${p.title} · OpenFrame Reels`,
          category: cat === 'bhojpuri' || cat === 'cricket' || cat === 'comedy' ? cat : 'hindi',
          durationLabel: p.durationLabel,
          videoUrl: p.videoUrl,
          kind: p.kind,
          posterUrl: p.posterUrl,
          creatorUserId: p.creatorUserId,
          creatorName: p.creatorName,
          creatorHandle: p.creatorHandle,
          avatarColor: p.avatarColor,
          createdAt: Date.now(),
          likesCount: 0,
          likedByMe: false,
          commentsCount: 0,
          comments: [],
          creatorFollowersCount: 0,
          isFollowingCreator: false,
        }));
        const mappedDm: ReelItem[] = dmItems.map((d, idx) => ({
          id: `reel-${d.id}`,
          title: d.title,
          caption: `${d.title} · Watch & Share in OpenFrame Reels`,
          category: cat === 'bhojpuri' || cat === 'cricket' || cat === 'comedy' ? cat : 'hindi',
          durationLabel: d.duration,
          videoUrl: (d.servers[0]?.embedUrl ?? '').replace(/autoplay=1/gi, 'autoplay=0'),
          kind: 'iframe',
          posterUrl: d.posterUrl,
          creatorUserId: `creator-of-${(idx % 4) + 1}`,
          creatorName: idx % 2 === 0 ? 'OpenFrame Studio' : 'Reels Spotlight',
          creatorHandle: idx % 2 === 0 ? '@openframe_studio' : '@reelsspotlight',
          avatarColor: idx % 2 === 0 ? '#f43f5e' : '#38bdf8',
          createdAt: Date.now(),
          likesCount: 0,
          likedByMe: false,
          commentsCount: 0,
          comments: [],
          creatorFollowersCount: 0,
          isFollowingCreator: false,
        }));
        const bundledFallback =
          targetPage === 1
            ? BUNDLED_STARTER_REELS.filter(
                (r) => cat === 'all' || r.category === cat
              )
            : [];
        fetched = [...mappedPt, ...mappedDm, ...bundledFallback];
      }

      setReels((prev) => {
        if (!append) {
          if (fetched.length > 0) return fetched;
          const bundledLocal = BUNDLED_STARTER_REELS.filter(
            (r) => cat === 'all' || r.category === cat
          );
          return bundledLocal.length > 0 ? bundledLocal : prev;
        }
        const map = new Map<string, ReelItem>();
        for (const r of prev) map.set(r.id, r);
        for (const r of fetched) {
          if (!map.has(r.id)) map.set(r.id, r);
        }
        return Array.from(map.values());
      });
      setPage(targetPage);
      setHasMore(nextHasMore && fetched.length > 0);
      setLoading(false);
    },
    [me.userId]
  );

  useEffect(() => {
    setActiveIndex(0);
    if (feedContainerRef.current) feedContainerRef.current.scrollTop = 0;
    if (category !== 'following') {
      const quickLocal = BUNDLED_STARTER_REELS.filter(
        (r) => category === 'all' || r.category === category
      ).sort((a, b) => (a.kind === 'video' ? -1 : b.kind === 'video' ? 1 : 0));
      if (quickLocal.length > 0) {
        setReels(quickLocal);
      }
    }
    void loadReels(category, 1, false);
  }, [category, loadReels]);

  // IntersectionObserver guarantees activeIndex switches cleanly (>65% visible) with ZERO double audio
  useEffect(() => {
    const container = feedContainerRef.current;
    if (!container || reels.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
            const rawIdx = (entry.target as HTMLElement).dataset.reelIdx;
            const parsedIdx = rawIdx ? Number(rawIdx) : -1;
            if (parsedIdx >= 0 && parsedIdx < reels.length) {
              setActiveIndex(parsedIdx);
              if (hasMore && !loading && parsedIdx >= reels.length - 3) {
                void loadReels(category, page + 1, true);
              }
            }
          }
        }
      },
      { root: container, threshold: [0.65] }
    );
    const slides = container.querySelectorAll('[data-reel-idx]');
    slides.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [reels.length, hasMore, loading, category, page, loadReels]);

  // Apply live WebSocket likes, comments, and newly uploaded reels
  useEffect(() => {
    if (!lastReelEvent) return;
    if (lastReelEvent.type === 'like' && lastReelEvent.reelId) {
      setReels((prev) =>
        prev.map((r) =>
          r.id === lastReelEvent.reelId
            ? {
                ...r,
                likesCount: lastReelEvent.likesCount ?? r.likesCount,
                likedByMe:
                  lastReelEvent.actorId === me.userId
                    ? Boolean(lastReelEvent.liked)
                    : r.likedByMe,
              }
            : r
        )
      );
    } else if (lastReelEvent.type === 'comment' && lastReelEvent.reelId && lastReelEvent.comment) {
      setReels((prev) =>
        prev.map((r) => {
          if (r.id !== lastReelEvent.reelId) return r;
          const exists = r.comments.some((c) => c.id === lastReelEvent.comment!.id);
          return {
            ...r,
            commentsCount: lastReelEvent.commentsCount ?? r.commentsCount + (exists ? 0 : 1),
            comments: exists ? r.comments : [...r.comments, lastReelEvent.comment!].slice(-20),
          };
        })
      );
    } else if (lastReelEvent.type === 'created' && lastReelEvent.reel) {
      const created = lastReelEvent.reel as ReelItem;
      setReels((prev) => (prev.some((r) => r.id === created.id) ? prev : [created, ...prev]));
    }
  }, [lastReelEvent, me.userId]);

  const handleScrollSnap = () => {
    const el = feedContainerRef.current;
    if (!el || el.clientHeight === 0) return;
    const idx = Math.round(el.scrollTop / el.clientHeight);
    if (idx !== activeIndex && idx >= 0 && idx < reels.length) {
      setActiveIndex(idx);
    }
    if (hasMore && !loading && idx >= reels.length - 3) {
      void loadReels(category, page + 1, true);
    }
  };

  const handleUploadFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 150 * 1024 * 1024) {
      setUploadErr('Choose a short video up to 150 MB.');
      return;
    }
    setUploadErr(null);
    setUploadingPct(1);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(`/api/videos/external-upload?filename=${encodeURIComponent(file.name)}`));
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadingPct(Math.min(98, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = async () => {
      try {
        const up = JSON.parse(xhr.responseText) as {
          streamUrl?: string;
          url?: string;
          title?: string;
          error?: string;
        };
        const resolvedUrl = up.streamUrl || up.url;
        if (xhr.status >= 200 && xhr.status < 300 && resolvedUrl) {
          await publishReelRecord(resolvedUrl, 'video', uploadTitle.trim() || up.title || 'My Short Reel');
        } else {
          setUploadErr(up.error || 'Upload failed.');
        }
      } catch {
        setUploadErr('Upload response error.');
      } finally {
        setUploadingPct(null);
      }
    };
    xhr.onerror = () => {
      setUploadingPct(null);
      setUploadErr('Network error uploading short video.');
    };
    xhr.send(file);
  };

  const publishReelRecord = async (videoUrl: string, kind: 'video' | 'iframe', title: string) => {
    setUploadErr(null);
    try {
      const res = await fetch(apiUrl('/api/reels'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: me.userId,
          creatorName: me.displayName,
          creatorHandle: me.handle,
          avatarColor: me.avatarColor,
          title,
          caption: title,
          category: uploadCat,
          videoUrl,
          kind,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; reel?: ReelItem; error?: string };
      if (!res.ok || !data.reel) {
        setUploadErr(data.error || 'Could not publish reel.');
        return;
      }
      setReels((prev) => [data.reel!, ...prev.filter((x) => x.id !== data.reel!.id)]);
      setActiveIndex(0);
      if (feedContainerRef.current) feedContainerRef.current.scrollTop = 0;
      setUploadTitle('');
      setUploadUrlInput('');
      setUploadOpen(false);
    } catch {
      setUploadErr('Network error while publishing reel.');
    }
  };

  const handlePublishUrl = (e: FormEvent) => {
    e.preventDefault();
    const raw = uploadUrlInput.trim();
    if (!raw) {
      setUploadErr('Paste a direct .mp4 / .webm link or upload a video.');
      return;
    }
    const kind = /\.(mp4|webm|m3u8)(\?|$)/i.test(raw) ? 'video' : 'iframe';
    void publishReelRecord(raw, kind, uploadTitle.trim() || 'Short Video Reel');
  };

  const activeCommentReel = reels.find((r) => r.id === commentReelId) ?? null;

  return (
    <section aria-label="Short Video Reels" className="space-y-3">
      {/* Top Category Strip + Upload Reel Action */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          {(
            [
              ['all', 'For You'],
              ['hindi', 'Hindi Reels'],
              ['bhojpuri', 'Bhojpuri'],
              ['cricket', 'Cricket'],
              ['comedy', 'Comedy'],
              ['following', 'Following'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setCategory(id)}
              className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                category === id
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setUploadOpen(true)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Upload Reel</span>
        </button>
      </div>

      {/* Instagram Reels Vertical Snap Feed */}
      <div className="relative mx-auto w-full max-w-[440px]">
        {downloadToast && (
          <div
            role="status"
            className="pointer-events-none absolute inset-x-3 top-3 z-30 flex items-center justify-center"
          >
            <div className="rounded-xl border border-zinc-700 bg-zinc-950/92 px-3.5 py-2 text-center text-xs font-medium text-white shadow-xl backdrop-blur-md">
              {downloadToast}
            </div>
          </div>
        )}

        <div
          ref={feedContainerRef}
          onScroll={handleScrollSnap}
          className="h-[calc(100dvh-13.5rem)] min-h-[460px] md:h-[76vh] w-full snap-y snap-mandatory overflow-y-auto no-scrollbar rounded-2xl border border-zinc-800 bg-black shadow-2xl"
        >
          {loading && reels.length === 0 ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-rose-500" aria-hidden="true" />
              <span>Loading short reels...</span>
            </div>
          ) : reels.length === 0 ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-sm font-semibold text-white">
                {category === 'following'
                  ? 'No reels from followed creators yet.'
                  : 'No reels loaded for this category.'}
              </p>
              <button
                type="button"
                onClick={() => setCategory('all')}
                className="min-h-[42px] rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Explore All Reels
              </button>
            </div>
          ) : (
            reels.map((reel, idx) => {
              const isActiveSlide = idx === activeIndex;
              const isFollowing = followingIds.includes(reel.creatorUserId);
              const isCreatorOnline = users.some(
                (u) => u.userId === reel.creatorUserId && u.online
              );
              const cleanTitle = sanitizeDisplayTitle(reel.title);

              return (
                <article
                  key={reel.id}
                  data-reel-idx={idx}
                  className="relative h-full w-full snap-start snap-always overflow-hidden bg-black flex items-center justify-center"
                >
                  {/* Video Stage: strict single-active audio isolation (inactive iframes unmount completely) */}
                  {reel.kind === 'video' ? (
                    <ReelNativeVideo
                      src={resolveMediaUrl(reel.videoUrl)}
                      poster={reel.posterUrl}
                      active={isActiveSlide}
                      nearActive={Math.abs(idx - activeIndex) <= 1}
                      muted={muted}
                      onUnmuteRequest={() => setMuted(false)}
                      title={cleanTitle}
                    />
                  ) : isActiveSlide ? (
                    <div className="h-full w-full">
                      <CleanCinemaFrame
                        embedUrl={reel.videoUrl}
                        title={cleanTitle}
                        posterUrl={reel.posterUrl}
                        compact
                        fillCover
                        autoStart
                        disableNativeOverlay
                      />
                    </div>
                  ) : (
                    <div className="relative h-full w-full overflow-hidden bg-zinc-950 flex items-center justify-center">
                      {reel.posterUrl && (
                        <img
                          src={reel.posterUrl}
                          alt={cleanTitle}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 h-full w-full object-cover opacity-70"
                        />
                      )}
                      <div className="absolute inset-0 bg-black/45" />
                      <div className="relative z-10">
                        <OpenFramePlayButton title={cleanTitle} compact />
                      </div>
                    </div>
                  )}

                  {/* Bottom Cinematic Gradient */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/95 via-black/60 to-transparent" />

                  {/* Right Vertical Instagram-Style Action Rail */}
                  <div className="absolute right-3 bottom-6 z-20 flex flex-col items-center gap-4">
                    <button
                      type="button"
                      onClick={() => onToggleLike(reel.id)}
                      aria-label="Like reel"
                      className="flex flex-col items-center gap-1 min-w-[44px]"
                    >
                      <span
                        className={`flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
                          reel.likedByMe
                            ? 'border-rose-500 bg-rose-600 text-white'
                            : 'border-white/20 bg-black/55 text-white hover:bg-zinc-800'
                        }`}
                      >
                        <Heart
                          className={`h-5 w-5 ${reel.likedByMe ? 'fill-current' : ''}`}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="font-mono-tabular text-[11px] font-semibold text-white drop-shadow">
                        {reel.likesCount}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCommentReelId(reel.id)}
                      aria-label="Open comments"
                      className="flex flex-col items-center gap-1 min-w-[44px]"
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md hover:bg-zinc-800">
                        <MessageCircle className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <span className="font-mono-tabular text-[11px] font-semibold text-white drop-shadow">
                        {reel.commentsCount}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onMessageCreator({
                          userId: reel.creatorUserId,
                          displayName: reel.creatorName,
                          handle: reel.creatorHandle,
                          avatarColor: reel.avatarColor,
                        })
                      }
                      aria-label={`SMS ${reel.creatorName}`}
                      className="flex flex-col items-center gap-1 min-w-[44px]"
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md hover:bg-zinc-800">
                        <Send className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                      <span className="text-[10px] font-semibold text-white drop-shadow">SMS</span>
                    </button>

                    {isCreatorOnline && reel.creatorUserId !== me.userId && (
                      <button
                        type="button"
                        onClick={() =>
                          onCallCreator(
                            {
                              userId: reel.creatorUserId,
                              displayName: reel.creatorName,
                              handle: reel.creatorHandle,
                              avatarColor: reel.avatarColor,
                            },
                            'video'
                          )
                        }
                        aria-label={`Call ${reel.creatorName}`}
                        className="flex flex-col items-center gap-1 min-w-[44px]"
                      >
                        <span className="flex h-11 w-11 items-center justify-center rounded-full border border-emerald-400/50 bg-emerald-600/85 text-white backdrop-blur-md hover:bg-emerald-500">
                          <Phone className="h-4.5 w-4.5" aria-hidden="true" />
                        </span>
                        <span className="text-[10px] font-semibold text-emerald-300 drop-shadow">
                          Call
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleDownloadReel(reel)}
                      disabled={downloadingReelId === reel.id}
                      aria-label="Download reel to mobile files"
                      className="flex flex-col items-center gap-1 min-w-[44px] disabled:opacity-60"
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md hover:bg-rose-600 transition-colors">
                        {downloadingReelId === reel.id ? (
                          <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Download className="h-4.5 w-4.5" aria-hidden="true" />
                        )}
                      </span>
                      <span className="text-[10px] font-semibold text-white drop-shadow">Save MP4</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShareReel(reel)}
                      aria-label="Share reel"
                      className="flex flex-col items-center gap-1 min-w-[44px]"
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md hover:bg-zinc-800">
                        <Share2 className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                      <span className="text-[10px] font-semibold text-white drop-shadow">Share</span>
                    </button>

                    {reel.kind === 'video' && (
                      <button
                        type="button"
                        onClick={() => setMuted((m) => !m)}
                        aria-label={muted ? 'Unmute reel' : 'Mute reel'}
                        className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md"
                      >
                        {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
                      </button>
                    )}
                  </div>

                  {/* Bottom-Left Creator Profile + Follow Button + Caption */}
                  <div className="absolute bottom-5 left-3.5 right-20 z-20 space-y-2">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <div
                        className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white border border-white/25 shrink-0"
                        style={{ backgroundColor: reel.avatarColor }}
                      >
                        {reel.creatorName.slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-white drop-shadow">
                          {reel.creatorName}
                        </p>
                        <p className="truncate text-[11px] text-zinc-300 drop-shadow">
                          {reel.creatorHandle}
                        </p>
                      </div>

                      {reel.creatorUserId !== me.userId && (
                        <button
                          type="button"
                          onClick={() => onToggleFollow(reel.creatorUserId)}
                          className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            isFollowing
                              ? 'border-white/30 bg-white/15 text-white'
                              : 'border-rose-500 bg-rose-600 text-white hover:bg-rose-500'
                          }`}
                        >
                          {isFollowing ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>Following</span>
                            </>
                          ) : (
                            <>
                              <UserPlus className="h-3 w-3" aria-hidden="true" />
                              <span>Follow</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    <p className="line-clamp-2 text-xs text-zinc-100 leading-relaxed drop-shadow">
                      {cleanTitle}
                    </p>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Comments Bottom Drawer */}
      {activeCommentReel && (
        <div className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-sm">
          <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 max-h-[75dvh] flex flex-col">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <h3 className="text-sm font-semibold text-white">
                Comments ({activeCommentReel.commentsCount})
              </h3>
              <button
                type="button"
                onClick={() => setCommentReelId(null)}
                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 py-1">
              {activeCommentReel.comments.length === 0 ? (
                <p className="text-center text-xs text-zinc-500 py-8">
                  Be the first to comment on this reel.
                </p>
              ) : (
                activeCommentReel.comments.map((c: ReelComment) => (
                  <div key={c.id} className="flex items-start gap-2.5">
                    <div
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white shrink-0"
                      style={{ backgroundColor: c.avatarColor }}
                    >
                      {c.authorName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-semibold text-zinc-300">
                        {c.authorName}{' '}
                        <span className="font-normal text-zinc-500">{c.authorHandle}</span>
                      </p>
                      <p className="text-xs text-zinc-100 break-words">{c.text}</p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!commentDraft.trim()) return;
                onAddComment(activeCommentReel.id, commentDraft);
                setCommentDraft('');
              }}
              className="flex items-center gap-2 border-t border-zinc-800 pt-2.5"
            >
              <input
                type="text"
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder="Write a comment..."
                className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                className="min-h-[42px] rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Post
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Share Reel to Friend SMS Modal */}
      {shareReel && (
        <div className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-sm">
          <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <h3 className="text-sm font-semibold text-white">Send Reel via SMS</h3>
              <button
                type="button"
                onClick={() => {
                  setShareReel(null);
                  setShareCopied(false);
                }}
                className="text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-zinc-800/70">
              {users.filter((u) => u.userId !== me.userId).length === 0 ? (
                <p className="py-6 text-center text-xs text-zinc-400">
                  Invite a friend in Chat &amp; Call so you can send reels directly!
                </p>
              ) : (
                users
                  .filter((u) => u.userId !== me.userId)
                  .map((u) => (
                    <div key={u.userId} className="flex items-center justify-between py-2.5 gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-white shrink-0"
                          style={{ backgroundColor: u.avatarColor }}
                        >
                          {u.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-white">
                            {u.displayName}
                          </p>
                          <p className="truncate text-[11px] text-zinc-400">{u.handle}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onShareReelToUser(u.userId, {
                            id: shareReel.id,
                            title: sanitizeDisplayTitle(shareReel.title),
                            posterUrl: shareReel.posterUrl,
                          });
                          setShareReel(null);
                        }}
                        className="min-h-[36px] rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500"
                      >
                        Send
                      </button>
                    </div>
                  ))
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                const url = `${window.location.origin}/?connect=${encodeURIComponent(me.userId)}`;
                void navigator.clipboard?.writeText(url).catch(() => {});
                setShareCopied(true);
              }}
              className="w-full min-h-[42px] rounded-xl border border-zinc-700 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
            >
              {shareCopied ? 'Invite Link Copied!' : 'Copy My Connect Invite Link'}
            </button>
          </div>
        </div>
      )}

      {/* Upload Short Reel Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">Upload Short Reel</h3>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-2">
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Caption / Title (optional)"
                className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
              />
              <select
                value={uploadCat}
                onChange={(e) =>
                  setUploadCat(e.target.value as 'hindi' | 'bhojpuri' | 'cricket' | 'comedy')
                }
                aria-label="Reel category"
                className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
              >
                <option value="hindi">Hindi Songs &amp; Reels</option>
                <option value="bhojpuri">Bhojpuri Reels</option>
                <option value="cricket">Cricket Clips</option>
                <option value="comedy">Comedy</option>
              </select>
            </div>

            <label className="flex min-h-[52px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-rose-500/60 bg-rose-950/25 px-4 py-3 text-center text-xs font-semibold text-rose-200 hover:bg-rose-950/45">
              <span className="inline-flex items-center gap-2">
                <Video className="h-4 w-4" aria-hidden="true" />
                <span>
                  {uploadingPct !== null
                    ? `Uploading to Free Cloud Server ${uploadingPct}%...`
                    : 'Choose Short Video (Uploads to Free Cloud CDN)'}
                </span>
              </span>
              <span className="text-[11px] font-normal text-zinc-400">
                Hosted fast externally &amp; plays directly in everyone&apos;s OpenFrame Reels
              </span>
              <input
                type="file"
                accept="video/*"
                onChange={handleUploadFile}
                disabled={uploadingPct !== null}
                className="sr-only"
              />
            </label>

            <form onSubmit={handlePublishUrl} className="space-y-2 border-t border-zinc-800 pt-3">
              <p className="text-[11px] text-zinc-400">Or paste a direct .mp4 / stream URL:</p>
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={uploadUrlInput}
                  onChange={(e) => setUploadUrlInput(e.target.value)}
                  placeholder="https://.../short-clip.mp4"
                  className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="min-h-[42px] rounded-xl bg-zinc-800 px-4 text-xs font-semibold text-white hover:bg-rose-600"
                >
                  Post
                </button>
              </div>
            </form>

            {uploadErr && (
              <p className="text-xs text-amber-400" role="alert">
                {uploadErr}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ReelNativeVideo({
  src,
  poster,
  active,
  nearActive,
  muted,
  onUnmuteRequest,
  title,
}: {
  src: string;
  poster?: string;
  active: boolean;
  nearActive: boolean;
  muted: boolean;
  onUnmuteRequest: () => void;
  title: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [autoplayMutedNotice, setAutoplayMutedNotice] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (active) {
      el.muted = muted;
      setPaused(false);
      setAutoplayMutedNotice(false);
      const playAttempt = el.play();
      if (playAttempt && typeof playAttempt.catch === 'function') {
        playAttempt.catch(() => {
          // If browser blocks unmuted autoplay before tap, start instantly muted instead of stalling!
          el.muted = true;
          setAutoplayMutedNotice(true);
          void el.play().catch(() => setPaused(true));
        });
      }
    } else {
      el.pause();
      el.muted = true;
      setBuffering(false);
    }
  }, [active, muted]);

  useEffect(() => {
    const el = ref.current;
    return () => {
      if (el) {
        el.pause();
        el.muted = true;
      }
    };
  }, []);

  const togglePlay = () => {
    const el = ref.current;
    if (!el) return;
    if (autoplayMutedNotice) {
      setAutoplayMutedNotice(false);
      el.muted = false;
      onUnmuteRequest();
      void el.play().catch(() => {});
      return;
    }
    if (el.paused) {
      setPaused(false);
      void el.play().catch(() => {});
    } else {
      el.pause();
      setPaused(true);
    }
  };

  return (
    <div onClick={togglePlay} className="relative h-full w-full cursor-pointer bg-black">
      <video
        ref={ref}
        src={active || nearActive ? src : undefined}
        poster={poster}
        loop
        playsInline
        muted={!active || muted}
        preload={active ? 'auto' : nearActive ? 'metadata' : 'none'}
        onWaiting={() => {
          if (active) setBuffering(true);
        }}
        onPlaying={() => setBuffering(false)}
        onCanPlay={() => setBuffering(false)}
        className="h-full w-full object-cover"
      />
      {buffering && active && !paused && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
          <Loader2 className="h-9 w-9 animate-spin text-rose-500" aria-hidden="true" />
        </div>
      )}
      {autoplayMutedNotice && active && !paused && (
        <div className="pointer-events-none absolute top-4 left-4 z-20 rounded-lg border border-white/20 bg-black/75 px-3 py-1.5 text-[11px] font-medium text-white backdrop-blur-md">
          Tap anywhere for sound
        </div>
      )}
      {paused && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
          <OpenFramePlayButton title={title} compact />
        </div>
      )}
    </div>
  );
}
