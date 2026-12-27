export type AdNetworkStatus = 'reachable' | 'blocked' | 'offline';

let cachedStatus: AdNetworkStatus | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60_000;

/**
 * Checks whether Google Ads / AdMob DNS is reachable on the user's device.
 * Detects OS-level Private DNS blockers (e.g. dns.adguard.com) without
 * bypassing or proxying any third-party ad requests.
 */
export async function checkAdNetworkStatus(
  healthCheckUrl?: string,
  force = false
): Promise<AdNetworkStatus> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return 'reachable';
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  if (!force && cachedStatus && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedStatus;
  }

  let adReachable = false;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2400);
    try {
      await fetch('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      adReachable = true;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    adReachable = false;
  }

  if (adReachable) {
    cachedStatus = 'reachable';
    cachedAt = Date.now();
    return 'reachable';
  }

  // Confirm device actually has working internet before reporting Private DNS / ad-blocker
  if (healthCheckUrl) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2400);
      try {
        const res = await fetch(healthCheckUrl, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) {
          return 'offline';
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      return 'offline';
    }
  }

  cachedStatus = 'blocked';
  cachedAt = Date.now();
  return 'blocked';
}
