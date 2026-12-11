import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Open the TLS connection to the API while the JS bundle downloads (T-214 #3). The
// origin comes from VITE_API_BASE (Vercel env in production), never hard-coded.
export function apiPreconnectTag(env) {
  if (String(env.VITE_USE_BACKEND ?? 'true').trim().toLowerCase() === 'false') return null;
  let origin;
  try {
    origin = new URL(env.VITE_API_BASE || '').origin;
  } catch {
    return null;
  }
  if (!/^https?:/.test(origin)) return null;
  // fetch() calls are anonymous CORS requests, so the warmed socket must be too.
  return { tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: '' }, injectTo: 'head' };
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

export default defineConfig(({ mode }) => ({
  base: '/',
  plugins: [react(), apiPreconnect(mode)],
  server: {
    port: 5173,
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
