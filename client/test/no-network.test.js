import assert from 'node:assert/strict';
import test from 'node:test';

test('fetch requires an explicit mock', async () => {
  const url = 'https://example.invalid/';
  await assert.rejects(fetch(new Request(url)), { message: `unit test không được gọi mạng thật: ${url}, hãy mock fetch` });
});
