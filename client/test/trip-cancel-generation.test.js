// T-099a: Cancel AI itinerary generation (concept + generate + save) with AbortController.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import {
  canUseLocalItineraryFallback,
  createGenerationSession,
  defaultTripForm,
  executeApproveConcept,
  executeConceptRequest,
  isAbortError
} from '../src/lib/tripFormLogic.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

const { api, setUseBackend } = await import('../src/lib/api.js');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('api.js forwards AbortSignal to fetch and throws AbortError cleanly without AI_UNAVAILABLE/NETWORK_ERROR', async () => {
  const realFetch = globalThis.fetch;
  try {
    setUseBackend(true);

    // 1. suggestTripConcept forwards signal and surfaces abort cleanly
    let receivedSignal = null;
    let receivedUrl = '';
    globalThis.fetch = (url, options = {}) => {
      receivedUrl = String(url);
      receivedSignal = options.signal;
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    };

    const controller1 = new AbortController();
    const conceptPromise = api.suggestTripConcept({ days: 2 }, { signal: controller1.signal });
    assert.ok(receivedUrl.endsWith('/api/v1/ai/concept'));
    assert.equal(receivedSignal, controller1.signal);
    controller1.abort();

    await assert.rejects(conceptPromise, (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'REQUEST_ABORTED');
      assert.notEqual(err.code, 'AI_UNAVAILABLE');
      assert.equal(isAbortError(err), true);
      assert.equal(canUseLocalItineraryFallback(err), false);
      return true;
    });

    // 2. generateAiItinerary forwards signal and aborts cleanly
    const controller2 = new AbortController();
    const genPromise = api.generateAiItinerary({ days: 2 }, { signal: controller2.signal });
    assert.ok(receivedUrl.endsWith('/api/v1/ai/generate'));
    assert.equal(receivedSignal, controller2.signal);
    controller2.abort();

    await assert.rejects(genPromise, (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'REQUEST_ABORTED');
      assert.equal(canUseLocalItineraryFallback(err), false);
      return true;
    });

    // 3. createTrip forwards signal and aborts cleanly without NETWORK_ERROR
    const controller3 = new AbortController();
    const createPromise = api.createTrip({ days: 2 }, { signal: controller3.signal });
    assert.ok(receivedUrl.endsWith('/api/v1/trips/'));
    assert.equal(receivedSignal, controller3.signal);
    controller3.abort();

    await assert.rejects(createPromise, (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'REQUEST_ABORTED');
      assert.notEqual(err.code, 'NETWORK_ERROR');
      return true;
    });

    // 4. Already-aborted signal rejects before touching fetch
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(api.suggestTripConcept({ days: 2 }, { signal: preAborted.signal }), (err) => isAbortError(err));
    await assert.rejects(api.generateAiItinerary({ days: 2 }, { signal: preAborted.signal }), (err) => isAbortError(err));
    await assert.rejects(api.createTrip({ days: 2 }, { signal: preAborted.signal }), (err) => isAbortError(err));
    assert.equal(fetchCalled, false);

    // 5. Omitting signal keeps fetch options backwards-compatible (no signal key)
    let seenOptions = null;
    globalThis.fetch = async (_url, options) => {
      seenOptions = options;
      return { ok: true, status: 200, json: async () => ({ summary: 'ok' }) };
    };
    const res = await api.suggestTripConcept({ days: 2 });
    assert.equal(res.summary, 'ok');
    assert.equal('signal' in seenOptions, false);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(null);
  }
});

test('cancelling during generate aborts signal, never calls createTrip, and ignores late resolve/reject', async () => {
  const session = createGenerationSession();
  const pendingTrip = { ...defaultTripForm(), districts: ['Quận 1'], preferences: ['food'] };
  const concept = { summary: 'Saigon food tour', source: 'gemini' };

  // Case A: generate resolves LATE after cancel -> createTrip is NOT called
  const lateGen = deferred();
  let capturedSignal = null;
  let createTripCalls = 0;
  let successCalls = 0;
  let errorCalls = 0;
  let finallyCalls = 0;
  const stages = [];

  const runA = executeApproveConcept({
    session,
    pendingTrip,
    concept,
    source: 'form',
    generateAiItinerary: (_payload, { signal }) => {
      capturedSignal = signal;
      return lateGen.promise;
    },
    createTrip: async () => {
      createTripCalls += 1;
      return { id: 'trip-1' };
    },
    onStageChange: (stage) => stages.push(stage),
    onSuccess: () => { successCalls += 1; },
    onError: () => { errorCalls += 1; },
    onFinally: () => { finallyCalls += 1; }
  });

  assert.equal(capturedSignal.aborted, false);
  assert.equal(session.cancel(), true);
  assert.equal(capturedSignal.aborted, true);

  // Late response arrives after cancellation
  lateGen.resolve({ source: 'gemini', itinerary_items: [{ day_number: 1, place_name: 'Phở Hòa' }] });
  const outcomeA = await runA;

  assert.equal(outcomeA.cancelled, true);
  assert.equal(createTripCalls, 0, 'createTrip must NOT be called after cancel');
  assert.equal(stages.includes('save'), false, 'must NOT advance to save stage after cancel');
  assert.equal(successCalls, 0);
  assert.equal(errorCalls, 0);
  assert.equal(finallyCalls, 0, 'cancelled run must not clobber state via finally');

  // Case B: generate rejects LATE with 500 after cancel -> no fallback, no createTrip, no error
  const lateReject = deferred();
  const runB = executeApproveConcept({
    session,
    pendingTrip,
    concept,
    source: 'form',
    generateAiItinerary: () => lateReject.promise,
    createTrip: async () => {
      createTripCalls += 1;
      return { id: 'trip-2' };
    },
    onSuccess: () => { successCalls += 1; },
    onError: () => { errorCalls += 1; },
    onFinally: () => { finallyCalls += 1; }
  });

  session.cancel();
  lateReject.reject({ status: 500, code: 'AI_REQUEST_FAILED', message: 'boom' });
  const outcomeB = await runB;

  assert.equal(outcomeB.cancelled, true);
  assert.equal(createTripCalls, 0);
  assert.equal(successCalls, 0);
  assert.equal(errorCalls, 0);
  assert.equal(finallyCalls, 0);
});

test('cancelling during concept ignores late responses and never triggers fallback or error', async () => {
  const session = createGenerationSession();
  const lateConcept = deferred();
  let capturedSignal = null;
  let openedConcept = null;
  let fallbackCalls = 0;
  let errorCalls = 0;
  let finallyCalls = 0;

  const run = executeConceptRequest({
    session,
    tripRequest: { days: 2 },
    suggestTripConcept: (_req, { signal }) => {
      capturedSignal = signal;
      return lateConcept.promise;
    },
    onFallbackConcept: () => {
      fallbackCalls += 1;
      return { source: 'fallback' };
    },
    onSuccess: (value) => { openedConcept = value; },
    onError: () => { errorCalls += 1; },
    onFinally: () => { finallyCalls += 1; }
  });

  assert.equal(capturedSignal.aborted, false);
  session.cancel();
  assert.equal(capturedSignal.aborted, true);

  // Late response resolves after cancel -> completely ignored
  lateConcept.resolve({ summary: 'Late concept' });
  const outcome = await run;

  assert.equal(outcome.cancelled, true);
  assert.equal(openedConcept, null, 'late concept must NOT open ConceptDialog');
  assert.equal(fallbackCalls, 0);
  assert.equal(errorCalls, 0);
  assert.equal(finallyCalls, 0);

  // Also test late error after cancel during concept -> no fallback, no error
  const lateErr = deferred();
  const runErr = executeConceptRequest({
    session,
    tripRequest: { days: 2 },
    suggestTripConcept: () => lateErr.promise,
    onFallbackConcept: () => {
      fallbackCalls += 1;
      return { source: 'fallback' };
    },
    onSuccess: (value) => { openedConcept = value; },
    onError: () => { errorCalls += 1; },
    onFinally: () => { finallyCalls += 1; }
  });

  session.cancel();
  lateErr.reject({ name: 'AbortError', code: 'REQUEST_ABORTED', status: 0 });
  const outcomeErr = await runErr;

  assert.equal(outcomeErr.cancelled, true);
  assert.equal(openedConcept, null);
  assert.equal(fallbackCalls, 0);
  assert.equal(errorCalls, 0);
  assert.equal(finallyCalls, 0);
});

test('cancelling during save ignores late createTrip resolution and does not navigate', async () => {
  const session = createGenerationSession();
  const lateSave = deferred();
  let navigated = false;
  let saveSignal = null;

  const run = executeApproveConcept({
    session,
    pendingTrip: { ...defaultTripForm(), districts: ['Quận 1'], preferences: ['food'] },
    concept: { summary: 'Fallback concept', fallback_reason: 'offline' },
    source: 'form',
    generateAiItinerary: async () => {
      throw new Error('should not call generate on fallback concept');
    },
    createTrip: (_payload, { signal }) => {
      saveSignal = signal;
      return lateSave.promise;
    },
    onSuccess: () => { navigated = true; }
  });

  assert.ok(saveSignal);
  session.cancel();
  assert.equal(saveSignal.aborted, true);

  lateSave.resolve({ id: 'late-trip-id' });
  const outcome = await run;
  assert.equal(outcome.cancelled, true);
  assert.equal(navigated, false);
});

test('UI & i18n contracts for cancel button, Esc handling, elapsed timer, and copy', () => {
  assert.equal(translations.vi['form.wait.cancel'], 'Huỷ tạo lịch');
  assert.equal(translations.en['form.wait.cancel'], 'Cancel generation');
  assert.equal(translations.vi['form.wait.estimate'], 'Thường mất 10–30 giây');
  assert.equal(translations.en['form.wait.estimate'], 'Usually takes 10–30 seconds');
  assert.equal(translations.vi['form.wait.cancelledToast'], 'Đã huỷ, thông tin của bạn vẫn còn nguyên');
  assert.equal(translations.en['form.wait.cancelledToast'], 'Cancelled — your trip details are still intact');

  const waitSrc = readFileSync(new URL('../src/components/tripForm/AiWaitingPanel.jsx', import.meta.url), 'utf8');
  assert.ok(waitSrc.includes('pauseEscape: false'), 'AiWaitingOverlay must allow Esc to cancel');
  assert.ok(waitSrc.includes('onClose: onCancel'), 'AiWaitingOverlay must wire Esc to onCancel');
  assert.ok(waitSrc.includes("t('form.wait.cancel')"), 'AiWaitingOverlay must render cancel button');
  assert.ok(waitSrc.includes('tabular-nums'), 'Elapsed counter must use tabular-nums');
  assert.equal(/aria-live[^>]*form\.wait\.elapsed/.test(waitSrc), false, 'Elapsed counter must not set aria-live');

  const conceptSrc = readFileSync(new URL('../src/components/tripForm/ConceptDialog.jsx', import.meta.url), 'utf8');
  assert.ok(conceptSrc.includes('pauseEscape: false'), 'ConceptDialog must allow Esc while submitting');
  assert.equal(conceptSrc.includes('disabled={submitting}\n            onClick={onClose}'), false);
  assert.ok(conceptSrc.includes("t('form.wait.cancel')"), 'ConceptDialog must show cancel label while submitting');
});
