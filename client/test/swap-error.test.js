import assert from 'node:assert/strict';
import test from 'node:test';
import { loadLocaleDictionary, SUPPORTED_LANGUAGES } from '../src/i18n/localeTag.js';
import { translations } from '../src/i18n/translations.js';
import { api, ApiError, isBackendEnabled, setUseBackend } from '../src/lib/api.js';
import { formatSwapError, translateApiError } from '../src/lib/errors.js';

function makeTranslator(dict) {
  return (key) => (key in dict ? dict[key] : key);
}

async function getDict(code) {
  if (translations[code]) return translations[code];
  return loadLocaleDictionary(code);
}

test('all 5 locales translate swap 503 and AI_UNAVAILABLE without leaking raw backend English', async () => {
  const err503 = {
    status: 503,
    code: 'AI_UNAVAILABLE',
    message: 'AI could not create a result from the available place catalog.'
  };

  for (const code of SUPPORTED_LANGUAGES) {
    const dict = await getDict(code);
    const t = makeTranslator(dict);

    assert.ok(dict['itinerary.swap.unavailable'], `Missing ${code}.itinerary.swap.unavailable`);
    assert.ok(dict['error.AI_UNAVAILABLE'], `Missing ${code}.error.AI_UNAVAILABLE`);

    const swapMsg = formatSwapError(t, err503, 'itinerary.swap.loadError');
    assert.equal(swapMsg, dict['itinerary.swap.unavailable']);
    assert.doesNotMatch(swapMsg, /AI could not create/i);

    assert.equal(translateApiError(t, { code: 'AI_UNAVAILABLE' }), dict['error.AI_UNAVAILABLE']);
    assert.equal(formatSwapError(t, { status: 429 }, 'itinerary.swap.loadError'), dict['error.AI_RATE_LIMITED']);
    assert.equal(formatSwapError(t, { status: 504 }, 'itinerary.swap.loadError'), dict['error.AI_SERVICE_TIMEOUT']);
    assert.equal(
      formatSwapError(t, { status: 502, code: 'AI_UNAVAILABLE' }, 'itinerary.swap.loadError'),
      dict['error.AI_UNAVAILABLE']
    );
    assert.equal(
      formatSwapError(t, { status: 0, code: 'AI_UNAVAILABLE' }, 'itinerary.swap.loadError'),
      dict['error.AI_UNAVAILABLE']
    );
    assert.equal(
      formatSwapError(t, { status: 0, code: 'NETWORK_ERROR' }, 'itinerary.swap.loadError'),
      dict['error.network']
    );
    assert.equal(
      formatSwapError(t, { status: 500, message: 'Internal raw stack' }, 'itinerary.swap.applyError'),
      dict['itinerary.swap.applyError']
    );
    assert.equal(formatSwapError(t, null, 'itinerary.swap.loadError'), dict['itinerary.swap.loadError']);
  }
});

test('api.suggestPlaceSwaps maps backend 503, 429, and 504 status codes onto ApiError', async () => {
  const prevBackend = isBackendEnabled();
  const prevFetch = globalThis.fetch;
  setUseBackend(true);

  try {
    const cases = [
      [503, 'AI could not create a result from the available place catalog.', 'AI_UNAVAILABLE'],
      [429, 'Too many swap requests', 'AI_RATE_LIMITED'],
      [504, 'Upstream timeout', 'AI_SERVICE_TIMEOUT']
    ];

    for (const [status, detail, expectedCode] of cases) {
      globalThis.fetch = async () => ({
        ok: false,
        status,
        json: async () => ({ detail })
      });

      await assert.rejects(
        () => api.suggestPlaceSwaps({ current_item: { place_name: 'Cô Hiền' } }),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, expectedCode);
          return true;
        }
      );
    }
  } finally {
    globalThis.fetch = prevFetch;
    setUseBackend(prevBackend);
  }
});
