import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  api,
  API_BASE,
  attachDemoMatchReasons,
  DISTRICTS_CACHE_KEY,
  setUseBackend
} from '../src/lib/api.js';
import { translateKey } from '../src/i18n/localeTag.js';

const clientDir = fileURLToPath(new URL('..', import.meta.url));
const bundleResult = await build({
  stdin: {
    contents: `
      export { default as DistrictPicker } from './src/components/tripForm/DistrictPicker.jsx';
      export { default as StepVibe } from './src/components/tripForm/StepVibe.jsx';
      export { default as TimelineItem, formatMatchReason } from './src/components/itinerary/TimelineItem.jsx';
      export { I18nProvider } from './src/i18n/I18nContext.jsx';
    `,
    resolveDir: clientDir,
    loader: 'js'
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  logLevel: 'silent',
  plugins: [
    {
      name: 'resolve-bare-to-file-url',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => ({
          path: import.meta.resolve(args.path),
          external: true
        }));
      }
    }
  ]
});
const uiMod = await import(
  `data:text/javascript;base64,${Buffer.from(bundleResult.outputFiles[0].text, 'utf8').toString('base64')}`
);
const { DistrictPicker, StepVibe, TimelineItem, formatMatchReason, I18nProvider } = uiMod;

const makeT = (lang = 'vi') => (key, values) => translateKey(lang, key, values);

test('DistrictPicker renders up to 3 static strengths and marks interest-matching districts with icon + text', () => {
  const rows = [
    {
      district: 'Quận 10',
      count: 107,
      strengths: [
        { interest: 'street_food', place_count: 31 },
        { interest: 'markets', place_count: 14 },
        { interest: 'local_life', place_count: 10 },
        { interest: 'cafe_hopping', place_count: 8 }
      ]
    },
    {
      district: 'Quận 5',
      count: 84,
      strengths: [{ interest: 'chinatown', place_count: 24 }]
    }
  ];

  const html = renderToStaticMarkup(
    React.createElement(DistrictPicker, {
      form: { districts: ['Quận 10'], interests: ['street_food'] },
      onPatch: () => {},
      errors: {},
      rows,
      t: makeT('vi'),
      lang: 'vi'
    })
  );

  // Up to 3 strengths shown as static text (4th strength cafe_hopping truncated)
  assert.ok(html.includes('Ăn vặt đường phố · Chợ &amp; mua sắm địa phương · Đời sống địa phương'));
  assert.ok(!html.includes('Cà phê đẹp'));
  // Non-button static labels inside <label>
  assert.ok(!html.includes('<button'));
  // Non-color-only indicator: SVG icon + "Hợp sở thích" text, only on Quận 10 (not Quận 5)
  const matchCount = (html.match(/Hợp sở thích/g) || []).length;
  assert.equal(matchCount, 1);
  assert.match(html, /<svg[^>]*aria-hidden="true"[\s\S]*?Hợp sở thích/);
  // Touch target >= 44px
  assert.ok(html.includes('min-h-11'));
  // Quận 5 still shows its own strength
  assert.ok(html.includes('Chợ Lớn – người Hoa'));
});

test('DistrictPicker hides strengths and match badge cleanly when API omits strengths or returns []', () => {
  const rows = [
    { district: 'Quận 1', count: 120 },
    { district: 'Quận 3', count: 75, strengths: [] },
    { district: 'Quận 4', count: 40, strengths: [{ interest: 'unknown_key_xyz', place_count: 5 }] }
  ];

  const html = renderToStaticMarkup(
    React.createElement(DistrictPicker, {
      form: { districts: ['Quận 1'], interests: ['street_food', 'unknown_key_xyz'] },
      onPatch: () => {},
      errors: {},
      rows,
      t: makeT('vi'),
      lang: 'vi'
    })
  );

  assert.ok(html.includes('Quận 1 (120)'));
  assert.ok(html.includes('Quận 3 (75)'));
  assert.ok(html.includes('Quận 4 (40)'));
  assert.ok(!html.includes('Hợp sở thích'));
  assert.ok(!html.includes('unknown_key_xyz'));
  assert.ok(!html.includes('form.interest.'));
});

test('StepVibe suggests matching districts when strengths exist and hides suggestion box when strengths are absent', (t) => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (k === 'hcmc_lang' ? 'vi' : null) }
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  const baseProps = {
    form: {
      days: 2,
      group_size: 2,
      budget: 3000000,
      districts: ['Quận 1'],
      interests: ['street_food', 'chinatown'],
      dietary: [],
      avoid_districts: [],
      must_visit: [],
      custom_notes: ''
    },
    onPatch: () => {},
    errors: {},
    t: makeT('vi'),
    lang: 'vi',
    budgetDraft: null,
    onBudgetDraftChange: () => {}
  };

  const withStrengths = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(StepVibe, {
        ...baseProps,
        districtRows: [
          { district: 'Quận 10', count: 107, strengths: [{ interest: 'street_food', place_count: 31 }] },
          { district: 'Quận 5', count: 80, strengths: [{ interest: 'chinatown', place_count: 20 }] }
        ]
      })
    )
  );
  assert.ok(withStrengths.includes('Quận nổi bật cho sở thích bạn chọn'));
  assert.ok(withStrengths.includes('Quận 10'));
  assert.ok(withStrengths.includes('Quận 5'));

  const withoutStrengths = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(StepVibe, {
        ...baseProps,
        districtRows: [{ district: 'Quận 10', count: 107 }]
      })
    )
  );
  assert.ok(!withoutStrengths.includes('Quận nổi bật cho sở thích bạn chọn'));
});

test('TimelineItem renders i18n match_reason with formatDistrictLabel and hides it when absent or null', (t) => {
  assert.equal(
    formatMatchReason({ interest: 'street_food', district: 'Quận 10' }, makeT('vi'), 'vi'),
    'Quận 10 nổi bật về Ăn vặt đường phố'
  );
  assert.equal(
    formatMatchReason({ interest: 'street_food', district: 'Quận 10' }, makeT('en'), 'en'),
    'District 10 stands out for Street food'
  );
  assert.equal(formatMatchReason(null, makeT('vi'), 'vi'), null);
  assert.equal(formatMatchReason(undefined, makeT('vi'), 'vi'), null);
  assert.equal(formatMatchReason({ interest: 'nonexistent', district: 'Quận 10' }, makeT('vi'), 'vi'), null);

  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (k === 'hcmc_lang' ? 'vi' : null) }
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  const baseItem = {
    place_id: 'p1',
    place_name: 'Hủ tiếu Hồ Thị Kỷ',
    category: 'food',
    district: 'Quận 10',
    description: 'Quán ăn khuya nổi tiếng',
    estimated_cost: 55000,
    start_time: '19:00',
    end_time: '20:30'
  };

  const withReason = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(TimelineItem, {
        item: { ...baseItem, match_reason: { interest: 'street_food', district: 'Quận 10' } }
      })
    )
  );
  assert.ok(withReason.includes('Quận 10 nổi bật về Ăn vặt đường phố'));

  const withoutReason = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(TimelineItem, { item: baseItem })
    )
  );
  assert.ok(!withoutReason.includes('nổi bật về'));
});

test('listDistricts uses versioned cache key (.v2), ignores legacy cache, and preserves strengths', async (t) => {
  assert.equal(DISTRICTS_CACHE_KEY, `travel.districts.${API_BASE}.v2`);
  assert.notEqual(DISTRICTS_CACHE_KEY, `travel.districts.${API_BASE}`);

  const values = new Map();
  // Seed stale legacy cache without strengths under old key
  values.set(`travel.districts.${API_BASE}`, JSON.stringify([{ district: 'Quận 1', count: 50 }]));
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });

  const freshRows = [
    { district: 'Quận 10', count: 107, strengths: [{ interest: 'street_food', place_count: 31 }] }
  ];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(freshRows)));

  const result = await api.listDistricts();
  assert.deepEqual(result, freshRows);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(values.get(DISTRICTS_CACHE_KEY)), freshRows);
});

test('demo trip items carry sample match_reason without overriding backend-provided reasons', async () => {
  const custom = [{ place_name: 'A', district: 'Quận 5', category: 'food', match_reason: { interest: 'chinatown', district: 'Quận 5' } }];
  assert.deepEqual(attachDemoMatchReasons(custom), custom);

  setUseBackend(false);
  try {
    const demo = await api.getTrip('demo');
    assert.ok(demo.itinerary_items.some((item) => item.match_reason?.interest && item.match_reason?.district));
  } finally {
    setUseBackend(true);
  }
});
