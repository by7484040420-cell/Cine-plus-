import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
