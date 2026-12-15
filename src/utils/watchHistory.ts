import type { VideoItem } from '../types/video.ts';

export interface WatchHistoryEntry {
  video: VideoItem;
  watchedAt: number;
  progressSec?: number;
  durationSec?: number;
}

const WATCH_HISTORY_STORAGE_KEY = 'openframe_history_v1';
const MAX_HISTORY_ENTRIES = 16;

export function readWatchHistory(): WatchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(WATCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as WatchHistoryEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry) => entry && entry.video && typeof entry.video.id === 'string' && typeof entry.watchedAt === 'number'
    );
  } catch {
    return [];
  }
}

export function recordWatchHistory(
  video: VideoItem,
  progressSec?: number,
  durationSec?: number
): WatchHistoryEntry[] {
  const existing = readWatchHistory();
  const prev = existing.find((e) => e.video.id === video.id);
  const nextEntry: WatchHistoryEntry = {
    video,
    watchedAt: Date.now(),
    progressSec: typeof progressSec === 'number' ? Math.max(0, Math.floor(progressSec)) : prev?.progressSec,
    durationSec: typeof durationSec === 'number' ? Math.max(0, Math.floor(durationSec)) : prev?.durationSec,
  };
  const updated = [nextEntry, ...existing.filter((e) => e.video.id !== video.id)].slice(
    0,
    MAX_HISTORY_ENTRIES
  );
  try {
    localStorage.setItem(WATCH_HISTORY_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota limits
  }
  return updated;
}

export function removeWatchHistoryItem(videoId: string): WatchHistoryEntry[] {
  const updated = readWatchHistory().filter((e) => e.video.id !== videoId);
  try {
    localStorage.setItem(WATCH_HISTORY_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore
  }
  return updated;
}

export function clearWatchHistory(): WatchHistoryEntry[] {
  try {
    localStorage.removeItem(WATCH_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore
  }
  return [];
}
