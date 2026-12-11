import assert from 'node:assert/strict';
import test from 'node:test';
import { apiPreconnectTag } from '../vite.config.js';

test('T-221: index.html preconnects to the API origin taken from VITE_API_BASE', () => {
  const tag = apiPreconnectTag({ VITE_API_BASE: 'https://api.example.onrender.com/' });
  assert.deepEqual(tag.attrs, { rel: 'preconnect', href: 'https://api.example.onrender.com', crossorigin: '' });
  assert.equal(apiPreconnectTag({ VITE_API_BASE: 'https://x.test', VITE_USE_BACKEND: 'false' }), null);
  assert.equal(apiPreconnectTag({}), null);
  assert.equal(apiPreconnectTag({ VITE_API_BASE: 'not a url' }), null);
});
