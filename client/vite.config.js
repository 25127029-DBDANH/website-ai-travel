import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import {
  buildServiceWorkerSource,
  computeSwBuildId,
  shouldIncludeInSwShell
} from './src/lib/swScript.js';

// Open the TLS connection to the API while the JS bundle downloads (T-214 #3). T-227: the
// app calls /api on its own origin (Vercel/Vite proxy), so there is nothing to preconnect to
// unless VITE_API_ORIGIN explicitly points at another origin (same rule as src/lib/api.js).
// VITE_API_BASE is ignored: it still holds the old Render URL on Vercel.
export function apiPreconnectTag(env) {
  if (String(env.VITE_USE_BACKEND ?? 'true').trim().toLowerCase() === 'false') return null;
  let origin;
  try {
    origin = new URL(env.VITE_API_ORIGIN || '').origin;
  } catch {
    return null;
  }
  if (!/^https?:/.test(origin)) return null;
  // Cross-origin API calls send the session cookie (credentials: 'include'), so the warmed
  // socket must be a credentialed one too.
  return { tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: 'use-credentials' }, injectTo: 'head' };
}

// Dev server and `vite preview` forward /api to the backend, so the browser talks to one
// origin and receives the httpOnly session cookie first-party, as on Vercel (T-227).
// API_PROXY_TARGET (or VITE_DEV_API_TARGET) overrides the default local backend.
export const DEFAULT_API_PROXY_TARGET = 'http://127.0.0.1:8000';

export function apiProxyConfig(env = {}) {
  const target = String(env.API_PROXY_TARGET || env.VITE_DEV_API_TARGET || DEFAULT_API_PROXY_TARGET)
    .trim()
    .replace(/\/$/, '');
  // changeOrigin stays false: the backend sees the browser's Host and Origin, exactly as
  // its CORS/CSRF allowlist expects, and cookies stay scoped to the page's host.
  return { '/api': { target, changeOrigin: false } };
}

function apiPreconnect(mode) {
  return {
    name: 'api-preconnect',
    transformIndexHtml() {
      const tag = apiPreconnectTag(loadEnv(mode, process.cwd(), 'VITE_'));
      return tag ? [tag] : [];
    },
  };
}

function attachNoStoreSwHeaders(middlewares) {
  middlewares.use((req, res, next) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/sw.js' || pathname === '/sw-config.json') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
    } else if (pathname === '/' || pathname === '/index.html') {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
    next();
  });
}

function offlineServiceWorkerPlugin(mode) {
  return {
    name: 'hcmc-offline-sw',
    configureServer(server) {
      attachNoStoreSwHeaders(server.middlewares);
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (pathname !== '/sw.js') return next();
        const env = loadEnv(mode, process.cwd(), 'VITE_');
        const source = buildServiceWorkerSource({
          buildId: computeSwBuildId(['/index.html'], env.VITE_SW_BUILD_TAG || 'dev'),
          shellUrls: ['/index.html', '/favicon.svg?v=4', '/brand/option-1.svg']
        });
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.end(source);
      });
    },
    configurePreviewServer(server) {
      attachNoStoreSwHeaders(server.middlewares);
    },
    generateBundle(_options, bundle) {
      const env = loadEnv(mode, process.cwd(), 'VITE_');
      const shellAssets = ['/index.html', '/favicon.svg?v=4', '/brand/option-1.svg'];
      for (const fileName of Object.keys(bundle)) {
        if (shouldIncludeInSwShell(fileName)) {
          shellAssets.push(`/${fileName.replace(/^\/+/, '')}`);
        }
      }
      const buildId = computeSwBuildId(shellAssets, env.VITE_SW_BUILD_TAG || '');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: buildServiceWorkerSource({ buildId, shellUrls: shellAssets })
      });
    }
  };
}

// loadEnv with these prefixes reads .env files and process.env; nothing here reaches the bundle.
const proxyEnv = (mode) => loadEnv(mode, process.cwd(), ['VITE_DEV_API_', 'API_PROXY_']);

export default defineConfig(({ mode }) => ({
  base: '/',
  plugins: [react(), apiPreconnect(mode), offlineServiceWorkerPlugin(mode)],
  server: {
    port: 5173,
    proxy: apiProxyConfig(proxyEnv(mode)),
  },
  preview: {
    proxy: apiProxyConfig(proxyEnv(mode)),
  },
  build: {
    // Mục tiêu Safari 14+, Chrome 90+: hạ cú pháp JS/CSS cho trình duyệt cũ.
    // Vite/esbuild không polyfill API ES2022/ES2023 nên chặn riêng bằng client/test/browser-compat.test.js.
    target: ['es2020', 'chrome90', 'safari14'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');

          if (normalized.includes('/node_modules/')) {
            if (normalized.includes('/three/') || normalized.includes('/@react-three/')) {
              return 'vendor-three';
            }
            if (normalized.includes('/leaflet/')) {
              return 'vendor-leaflet';
            }
            if (
              normalized.includes('/motion/') ||
              normalized.includes('/framer-motion/') ||
              normalized.includes('/lenis/')
            ) {
              return 'vendor-motion';
            }
            if (normalized.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
            if (
              normalized.includes('/react-router') ||
              normalized.includes('/react-dom/') ||
              normalized.includes('/react/') ||
              normalized.includes('/scheduler/')
            ) {
              return 'vendor-react';
            }
          }

          if (normalized.includes('/src/i18n/translations')) {
            return 'app-i18n';
          }
          if (
            normalized.includes('/src/lib/api.js') ||
            normalized.includes('/src/lib/catalogService.js') ||
            normalized.includes('/src/lib/curatedTrips.js')
          ) {
            return 'app-catalog';
          }

          return undefined;
        },
      },
    },
  },
}));
