import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { registerOfflineServiceWorker, shouldReloadOnChunkError } from './lib/swRegistration.js';
import './styles.css';

// Routes are lazy chunks (T-181): after a deploy an open tab may request a deleted chunk.
// Reload once when online to fetch the new build; NEVER loop-reload when offline (T-269).
window.addEventListener('vite:preloadError', (event) => {
  let storage = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const pathname = window.location?.pathname || '/';
  if (!shouldReloadOnChunkError({ isOnline, pathname, storage })) {
    return;
  }
  event.preventDefault();
  window.location.reload();
});

registerOfflineServiceWorker();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
