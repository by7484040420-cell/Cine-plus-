import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { isNativeCapacitorApp } from './utils/appRuntime.ts';
import './index.css';

const win = window as unknown as {
  __openframeApplySwUpdate?: () => Promise<void>;
  __openframeOnSwUpdateAvailable?: () => void;
};

const purgeLegacySwAndCaches = async () => {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.includes('openframe') || n.includes('workbox'))
          .map((n) => caches.delete(n).catch(() => false))
      );
    }
  } catch {
    // Ignore storage/SW restriction
  }
};

if (isNativeCapacitorApp()) {
  // Never register a Service Worker inside the Capacitor Android APK:
  // stale SW caches override APK upgrades & OTA updates with old UI/categories.
  void purgeLegacySwAndCaches();
  win.__openframeApplySwUpdate = async () => {
    await purgeLegacySwAndCaches();
    window.location.reload();
  };
} else {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      win.__openframeOnSwUpdateAvailable?.();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      registration.update().catch(() => {});
      // Periodically check for deployed UI updates for long-lived tabs / installed PWAs
      window.setInterval(() => {
        registration.update().catch(() => {});
      }, 5 * 60 * 1000);
    },
  });

  win.__openframeApplySwUpdate = async () => {
    try {
      await updateSW(true);
    } catch {
      // Fall back cleanly
    }
    window.location.reload();
  };
}

// Keep playback alive on transient promise rejections inside third-party video players
window.addEventListener('unhandledrejection', (event) => {
  const msg = String(event.reason?.message || event.reason || '');
  if (/AbortError|NotAllowedError|play\(\)|NetworkError|Loading chunk/i.test(msg)) {
    event.preventDefault();
  }
});

// Prevent permanent blank screen on Android PWA if an old SW references a replaced chunk hash
window.addEventListener('vite:preloadError', (event) => {
  try {
    const key = 'cinepulse_preload_recovered';
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, '1');
      event.preventDefault();
      // Only auto-reload if user isn't actively playing media inside a <video>
      const activeVideo = document.querySelector('video');
      const isPlaying = Boolean(activeVideo && !activeVideo.paused && activeVideo.currentTime > 1);
      if (!isPlaying) {
        void win.__openframeApplySwUpdate?.();
      }
    }
  } catch {
    // Ignore storage restriction
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
