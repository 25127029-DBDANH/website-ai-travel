// T-216: modal đổi điểm dùng phương án tìm sẵn (prefetch) + nút "Thêm lựa chọn".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadLocaleDictionary, SUPPORTED_LANGUAGES } from '../src/i18n/localeTag.js';
import { translations } from '../src/i18n/translations.js';
import { api, ApiError, isBackendEnabled, setUseBackend } from '../src/lib/api.js';
import { formatSwapError } from '../src/lib/errors.js';
import {
  hasSwappableStops,
  indexSwapPrefetch,
  MAX_EXCLUDE_IDS,
  mergeSwapOptions,
  needsAiFollowUp,
  swapExcludeIds,
  swapItemsSignature,
  tripPlaceIdsOf,
  visibleSwapOptions
} from '../src/lib/swapOptions.js';

const option = (id, extra = {}) => ({ place_id: id, place_name: `Place ${id}`, ...extra });
const ids = (list) => list.map((entry) => entry.place_id);
const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

test('mergeSwapOptions appends only new options, keeps order, drops duplicates and excluded ids', () => {
  const shown = [option('a'), option('b')];
  const { merged, added } = mergeSwapOptions(
    shown,
    [option('b'), option('c'), option('c'), option('stop'), option('trip'), { place_name: 'no id' }, option(' d ')],
    { exclude: ['stop', new String('trip')] }
  );
  assert.deepEqual(ids(added), ['c', ' d ']);
  assert.deepEqual(ids(merged), ['a', 'b', 'c', ' d ']);
  assert.equal(merged[0], shown[0], 'options already shown keep their identity');

  // A duplicate inside what is already shown is dropped too; garbage input never throws.
  assert.deepEqual(ids(mergeSwapOptions([option('a'), option('a')], null).merged), ['a']);
  assert.deepEqual(mergeSwapOptions(undefined, 'oops', { exclude: null }), { merged: [], added: [] });
  assert.deepEqual(ids(mergeSwapOptions([], [option('x')], { exclude: new Set(['y']) }).added), ['x']);
});

test('indexSwapPrefetch keys options by stop place_id, without the stop itself or repeats', () => {
  const byPlace = indexSwapPrefetch({
    trip_id: 't1',
    ai_called: true,
    items: [
      { day_number: 1, order_index: 1, place_id: 'cafe-1', source: 'gemini',
        alternatives: [option('cafe-2'), option('cafe-1'), option('cafe-2'), option('cafe-3')] },
      { day_number: 2, order_index: 1, place_id: 'cafe-1', source: 'fallback', alternatives: [option('other')] },
      { day_number: 1, order_index: 2, place_id: 'lunch-1', source: 'weird', alternatives: [] },
      { day_number: 1, order_index: 3, alternatives: [option('orphan')] }
    ]
  });
  assert.deepEqual([...byPlace.keys()], ['cafe-1', 'lunch-1']);
  assert.deepEqual(ids(byPlace.get('cafe-1').alternatives), ['cafe-2', 'cafe-3']);
  assert.equal(byPlace.get('cafe-1').source, 'gemini');
  assert.equal(byPlace.get('lunch-1').source, 'fallback');
  assert.equal(indexSwapPrefetch(null).size, 0);
  assert.equal(indexSwapPrefetch({ items: 'nope' }).size, 0);
});

test('visibleSwapOptions hides places that are already in the trip (e.g. just swapped in)', () => {
  const entry = { alternatives: [option('a'), option('b'), option('c')], source: 'gemini' };
  const visible = visibleSwapOptions(entry, ['b']);
  assert.deepEqual(ids(visible.alternatives), ['a', 'c']);
  assert.equal(visible.source, 'gemini');
  assert.deepEqual(ids(entry.alternatives), ['a', 'b', 'c'], 'cached entry is not mutated');
  assert.equal(visibleSwapOptions(undefined, ['a']), null);
});

test('swapExcludeIds sends the stop, shown options, then other stops; unique, ≤ 64 chars, capped', () => {
  const item = { place_id: 'stop' };
  assert.deepEqual(
    swapExcludeIds(item, [option('a'), option('stop'), option('')], ['trip-1', 'a', ' ', 'x'.repeat(65), 'trip-2']),
    ['stop', 'a', 'trip-1', 'trip-2']
  );
  const many = Array.from({ length: 400 }, (_, index) => `p-${index}`);
  const capped = swapExcludeIds(item, [option('shown')], many);
  assert.equal(capped.length, MAX_EXCLUDE_IDS);
  assert.deepEqual(capped.slice(0, 3), ['stop', 'shown', 'p-0'], 'shown options are never cut off');
  assert.deepEqual(swapExcludeIds(null, [], undefined), []);
  assert.deepEqual(swapExcludeIds(null, null, 'not-a-list'), []);
});

test('swapItemsSignature changes with stop, meal or visit time, not with check-in or confirm', () => {
  const items = [
    { day_number: 1, order_index: 1, place_id: 'a', meal: 'breakfast', start_time: '08:00', end_time: '09:00' },
    { day_number: 1, order_index: 2, place_id: 'b', start_time: '09:30', end_time: '11:00' }
  ];
  const base = swapItemsSignature(items);
  const tweak = (index, patch) => swapItemsSignature(items.map((it, i) => (i === index ? { ...it, ...patch } : it)));

  assert.equal(tweak(1, { visited: true, is_accepted: true, checkin_photo: 'x.jpg', transit_info: { mode: 'grab_car' } }), base);
  assert.notEqual(tweak(1, { place_id: 'c' }), base);
  assert.notEqual(tweak(0, { meal: 'lunch' }), base);
  assert.notEqual(tweak(1, { start_time: '09:50' }), base);
  assert.notEqual(swapItemsSignature(items.slice(0, 1)), base, 'skipping a stop refreshes the options');
  assert.equal(swapItemsSignature([]), '');

  assert.deepEqual(tripPlaceIdsOf([...items, { place_id: 'a' }, {}]), ['a', 'b']);
  assert.equal(hasSwappableStops(items), true);
  assert.equal(hasSwappableStops(items.map((it) => ({ ...it, visited: true }))), false);
  assert.equal(hasSwappableStops(null), false);
});

test('needsAiFollowUp only when the backend skipped the AI and a stop got catalog options', () => {
  const fallbackStop = { place_id: 'a', source: 'fallback', alternatives: [option('x')] };
  assert.equal(needsAiFollowUp({ ai_called: false, items: [fallbackStop] }), true);
  assert.equal(needsAiFollowUp({ ai_called: true, items: [fallbackStop] }), false);
  assert.equal(needsAiFollowUp({ ai_called: false, items: [{ ...fallbackStop, source: 'gemini' }] }), false);
  assert.equal(needsAiFollowUp({ ai_called: false, items: [{ ...fallbackStop, alternatives: [] }] }), false);
  assert.equal(needsAiFollowUp(null), false);
});

async function withBackend(fetchImpl, run) {
  const prevBackend = isBackendEnabled();
  const prevFetch = globalThis.fetch;
  setUseBackend(true);
  globalThis.fetch = fetchImpl;
  try {
    await run();
  } finally {
    globalThis.fetch = prevFetch;
    setUseBackend(prevBackend);
  }
}

test('api.prefetchSwapOptions posts trip_id + language to /ai/swap-prefetch with the session header', async () => {
  const calls = [];
  const payload = { trip_id: 'trip-1', items: [], ai_called: false };
  await withBackend(
    async (url, options) => {
      calls.push({ url: String(url), options });
      return { ok: true, status: 200, json: async () => payload };
    },
    async () => {
      assert.deepEqual(await api.prefetchSwapOptions(' trip-1 '), payload);
      assert.equal(await api.prefetchSwapOptions(''), null, 'no trip id, no request');
    }
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/v1\/ai\/swap-prefetch$/);
  assert.equal(calls[0].options.method, 'POST');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.trip_id, 'trip-1');
  assert.ok(SUPPORTED_LANGUAGES.includes(body.language));
  assert.ok(calls[0].options.headers['x-session-id'], 'guests prefetch with their session id');

  const prevBackend = isBackendEnabled();
  setUseBackend(false);
  try {
    assert.equal(await api.prefetchSwapOptions('trip-1'), null, 'mock mode falls back to /ai/swap');
  } finally {
    setUseBackend(prevBackend);
  }
});

test('api.suggestPlaceSwaps sends exclude_place_ids and keeps 404 SWAP_NO_ALTERNATIVES / NOT_FOUND codes', async () => {
  const bodies = [];
  let status = 200;
  let detail = '';
  await withBackend(
    async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      return status === 200
        ? { ok: true, status, json: async () => ({ alternatives: [option('n1')], source: 'gemini' }) }
        : { ok: false, status, json: async () => ({ detail }) };
    },
    async () => {
      const result = await api.suggestPlaceSwaps({
        current_item: { place_id: 'stop', place_name: 'Stop' },
        trip_id: 'trip-1',
        exclude_place_ids: ['a', 'a', 'b', '', 'x'.repeat(65)]
      });
      assert.deepEqual(ids(result.alternatives), ['n1']);
      assert.deepEqual(bodies[0].exclude_place_ids, ['a', 'b']);

      await api.suggestPlaceSwaps({ current_item: { place_id: 'stop' } });
      assert.deepEqual(bodies[1].exclude_place_ids, []);

      for ([status, detail] of [[404, 'SWAP_NO_ALTERNATIVES'], [404, 'NOT_FOUND']]) {
        await assert.rejects(
          () => api.suggestPlaceSwaps({ current_item: { place_id: 'stop' } }),
          (err) => err instanceof ApiError && err.status === 404 && err.code === detail
        );
      }
      // A 404 whose detail is free text still maps to the generic AI error code.
      [status, detail] = [404, 'Not Found'];
      await assert.rejects(
        () => api.suggestPlaceSwaps({ current_item: { place_id: 'stop' } }),
        (err) => err.code === 'AI_REQUEST_FAILED'
      );
    }
  );
});

test('mock mode: "Thêm lựa chọn" skips excluded places and reports SWAP_NO_ALTERNATIVES when none are left', async () => {
  const prevBackend = isBackendEnabled();
  setUseBackend(false);
  try {
    const first = await api.suggestPlaceSwaps({ current_item: { place_id: 'x', place_name: 'X' } });
    assert.ok(first.alternatives.length > 0);
    const shownIds = ids(first.alternatives);
    const next = await api.suggestPlaceSwaps({
      current_item: { place_id: 'x', place_name: 'X' },
      exclude_place_ids: shownIds
    });
    assert.equal(next.alternatives.some((alt) => shownIds.includes(alt.place_id)), false);

    const { PLACES } = await import('../src/lib/api.js');
    await assert.rejects(
      () => api.suggestPlaceSwaps({
        current_item: { place_id: 'x', place_name: 'X' },
        exclude_place_ids: PLACES.map((place) => place.place_id)
      }),
      (err) => err.code === 'SWAP_NO_ALTERNATIVES' && err.status === 404
    );
  } finally {
    setUseBackend(prevBackend);
  }
});

test('all 5 locales label "Thêm lựa chọn", its states and error.SWAP_NO_ALTERNATIVES', async () => {
  const keys = [
    'itinerary.swap.more',
    'itinerary.swap.moreLoading',
    'itinerary.swap.added',
    'itinerary.swap.optionsLabel',
    'error.SWAP_NO_ALTERNATIVES'
  ];
  for (const code of SUPPORTED_LANGUAGES) {
    const dict = translations[code] ?? (await loadLocaleDictionary(code));
    for (const key of keys) {
      assert.ok(dict[key]?.trim(), `Missing ${code}.${key}`);
    }
    assert.match(dict['itinerary.swap.added'], /\{count\}/, `${code} announces how many options were added`);
    assert.equal(dict['itinerary.swap.search'], undefined, `${code} keeps no stale "search" label`);
    const t = (key) => dict[key] ?? key;
    assert.equal(
      formatSwapError(t, { status: 404, code: 'SWAP_NO_ALTERNATIVES' }, 'itinerary.swap.loadError'),
      dict['error.SWAP_NO_ALTERNATIVES']
    );
  }
  assert.equal(translations.vi['itinerary.swap.more'], 'Thêm lựa chọn');
  assert.equal(translations.vi['error.SWAP_NO_ALTERNATIVES'], 'Hết địa điểm cùng loại.');
});

test('CI guard: trip page prefetches in the background and the swap modal stays accessible', () => {
  const tripPage = readSrc('pages/TripPage.jsx');
  assert.match(tripPage, /<SwapOptionsProvider key=\{trip\.id \|\| id\} tripId=\{trip\.id \|\| id\} items=\{items\}>/);
  assert.equal(readSrc('pages/SharedTripPage.jsx').includes('SwapOptionsProvider'), false, 'read-only share page never prefetches');

  const timeline = readSrc('components/itinerary/TimelineItem.jsx');
  assert.equal(timeline.includes('suggestPlaceSwaps'), false, 'opening the modal must not call /ai/swap directly');

  const modal = readSrc('components/itinerary/StopSwapModal.jsx');
  assert.ok(modal.includes('initialFocusRef={initialFocusRef}'), 'focus the first option when the modal opens');
  assert.ok(modal.includes('aria-busy={loading || swap.moreLoading}'), 'mark the list busy while loading');
  assert.ok(modal.includes('role="status"'), 'announce "Thêm lựa chọn" results in a live region');
  assert.ok(modal.includes('isImeComposing(event)'), 'Enter while composing Vietnamese must not submit');
  assert.ok(readSrc('components/Modal.jsx').includes('useFocusTrap({ active: open, containerRef: dialogRef, onClose, initialFocusRef })'));
});
