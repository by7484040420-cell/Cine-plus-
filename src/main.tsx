import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

const win = window as unknown as {
  __openframeApplySwUpdate?: () => Promise<void>;
  __openframeOnSwUpdateAvailable?: () => void;
};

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
