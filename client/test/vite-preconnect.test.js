import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_PROXY_TARGET, apiPreconnectTag, apiProxyConfig } from '../vite.config.js';

test('T-221/T-227: index.html preconnects only to an explicit cross-origin VITE_API_ORIGIN', () => {
  const tag = apiPreconnectTag({ VITE_API_ORIGIN: 'https://api.example.onrender.com/' });
  assert.deepEqual(tag.attrs, { rel: 'preconnect', href: 'https://api.example.onrender.com', crossorigin: 'use-credentials' });
  assert.equal(apiPreconnectTag({ VITE_API_ORIGIN: 'https://x.test', VITE_USE_BACKEND: 'false' }), null);
  assert.equal(apiPreconnectTag({}), null);
  assert.equal(apiPreconnectTag({ VITE_API_ORIGIN: 'not a url' }), null);
  // The old Render URL still set as VITE_API_BASE on Vercel must not bring back a cross-site API.
  assert.equal(apiPreconnectTag({ VITE_API_BASE: 'https://api.example.onrender.com' }), null);
});

test('T-227: dev server and vite preview proxy /api to the backend without rewriting Origin', () => {
  assert.deepEqual(apiProxyConfig({}), { '/api': { target: DEFAULT_API_PROXY_TARGET, changeOrigin: false } });
  assert.equal(DEFAULT_API_PROXY_TARGET, 'http://127.0.0.1:8000');
  assert.equal(apiProxyConfig({ API_PROXY_TARGET: 'http://127.0.0.1:9001/' })['/api'].target, 'http://127.0.0.1:9001');
  assert.equal(apiProxyConfig({ VITE_DEV_API_TARGET: 'http://127.0.0.1:9002' })['/api'].target, 'http://127.0.0.1:9002');
});
