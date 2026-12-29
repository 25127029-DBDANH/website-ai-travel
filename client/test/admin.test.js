// T-230: CRM admin unit & rendered-component tests (mock fetch, guard, DataTable, broadcast, header link, SVG charts, i18n).
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import { adminApi, buildAdminQuery, buildExportCsvUrl, downloadExportCsv, extractDownloadFilename } from '../src/lib/adminApi.js';
import { ApiError, setUseBackend } from '../src/lib/api.js';
import { adminTranslations, translateAdminKey } from '../src/admin/adminTranslations.js';
import {
  buildNextSearchParams,
  computePaginationMeta,
  formatAdminCurrency,
  formatAdminDate,
  getAriaSortForColumn,
  isValidBroadcastLink,
  nextSortValue,
  resolveAdminGuardState,
  validateBroadcastInput
} from '../src/admin/lib/adminFormat.js';
import {
  buildBarChartGeometry,
  buildLineSeriesGeometry,
  buildSourceDistribution,
  computeNiceTicks,
  pickAxisTickIndices
} from '../src/admin/lib/chartGeometry.js';

const CLIENT_SRC = fileURLToPath(new URL('../src/', import.meta.url));
const readSrc = (rel) => readFileSync(join(CLIENT_SRC, rel), 'utf8');

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

function withFetchMock(responder, run) {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  const storage = memoryStorage();
  const calls = [];
  globalThis.localStorage = storage;
  globalThis.window = { localStorage: storage, dispatchEvent: () => {} };
  setUseBackend(true);
  globalThis.fetch = async (url, options = {}) => {
    const entry = { url: String(url), options };
    calls.push(entry);
    return responder(entry.url, options, calls);
  };
  return Promise.resolve()
    .then(() => run({ calls, storage }))
    .finally(() => {
      globalThis.fetch = originalFetch;
      globalThis.localStorage = originalStorage;
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      setUseBackend(null);
    });
}

let sharedUiBundlePromise = null;
let sharedUiBundleDir = null;

async function getAdminUiBundle() {
  if (!sharedUiBundlePromise) {
    sharedUiBundleDir = mkdtempSync(join(tmpdir(), 'admin-jsx-bundle-'));
    const outfile = join(sharedUiBundleDir, 'bundle.mjs');
    const entryCode = `
      export { default as AdminGuard } from './admin/AdminGuard.jsx';
      export { default as AdminLayout } from './admin/AdminLayout.jsx';
      export { default as DataTable } from './admin/components/DataTable.jsx';
      export { ActivityTrendChart, RevenueBarChart, AiSourceChart } from './admin/components/OverviewCharts.jsx';
      export { default as AdminNotificationsPage } from './admin/pages/AdminNotificationsPage.jsx';
      export { I18nProvider } from './i18n/I18nContext.jsx';
      export { AuthProvider } from './context/AuthContext.jsx';
      export { EntitlementsProvider } from './context/EntitlementsContext.jsx';
      export { NotificationProvider } from './context/NotificationContext.jsx';
      export { PreferencesProvider } from './context/PreferencesContext.jsx';
    `;
    const resolveExternalPlugin = {
      name: 'resolve-external-to-file-url',
      setup(b) {
        const pkgs = new Set([
          'react',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'react-dom',
          'react-dom/server',
          'react-router-dom',
          'lucide-react',
          'motion/react'
        ]);
        b.onResolve({ filter: /^[^./]/ }, (args) => {
          if (pkgs.has(args.path)) {
            return { path: import.meta.resolve(args.path), external: true };
          }
          return null;
        });
      }
    };
    sharedUiBundlePromise = build({
      stdin: { contents: entryCode, resolveDir: CLIENT_SRC, loader: 'jsx' },
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      plugins: [resolveExternalPlugin],
      logLevel: 'silent'
    }).then(() => import(pathToFileURL(outfile).href));
  }
  return sharedUiBundlePromise;
}

function renderClean(element) {
  const origError = console.error;
  console.error = (...args) => {
    if (typeof args[0] === 'string' && args[0].includes('useLayoutEffect does nothing on the server')) {
      return;
    }
    origError(...args);
  };
  try {
    return renderToStaticMarkup(element);
  } finally {
    console.error = origError;
  }
}

test.after(() => {
  if (sharedUiBundleDir) {
    rmSync(sharedUiBundleDir, { recursive: true, force: true });
    sharedUiBundleDir = null;
  }
});

test('adminApi calls all contract endpoints with cookie credentials and CSRF header on writes only', async () => {
  await withFetchMock(
    (url, options) => {
      if (url.endsWith('/notifications/broadcast')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 'n1',
            type: 'admin_broadcast',
            title: 'Hello',
            body: 'World',
            link: '/pricing',
            created_at: '2026-12-12T08:00:00Z'
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ is_admin: true, email: 'admin@example.com', items: [], total: 0 })
      };
    },
    async ({ calls }) => {
      await adminApi.getMe();
      await adminApi.getOverview('7d');
      await adminApi.listUsers({ q: 'an', plan: 'plus', active: 'true', sort: '-trips', page: 2, page_size: 50 });
      await adminApi.getUserDetail('u_42');
      await adminApi.listTrips({ owner: 'guest', ai_source: 'gemini', from: '2026-12-01', to: '2026-12-12' });
      await adminApi.listPayments({ status: 'paid', provider: 'payos' });
      await adminApi.listSubscriptions({ status: 'active', plan: 'plus' });
      await adminApi.listNotifications({ page: 1, page_size: 20 });
      const created = await adminApi.sendBroadcast({ title: '  Hello ', body: ' World ', link: ' /pricing ' });
      await adminApi.listAuditLog({ action: 'broadcast' });

      assert.equal(created.id, 'n1');
      assert.equal(calls[0].url, '/api/v1/admin/me');
      assert.equal(calls[1].url, '/api/v1/admin/overview?range=7d');
      assert.equal(calls[2].url, '/api/v1/admin/users?q=an&plan=plus&active=true&sort=-trips&page=2&page_size=50');
      assert.equal(calls[3].url, '/api/v1/admin/users/u_42');
      assert.equal(calls[4].url, '/api/v1/admin/trips?owner=guest&ai_source=gemini&from=2026-12-01&to=2026-12-12');
      assert.equal(calls[5].url, '/api/v1/admin/payments?status=paid&provider=payos');
      assert.equal(calls[6].url, '/api/v1/admin/subscriptions?status=active&plan=plus');
      assert.equal(calls[7].url, '/api/v1/admin/notifications?page=1&page_size=20');
      assert.equal(calls[8].url, '/api/v1/admin/notifications/broadcast');
      assert.equal(calls[8].options.method, 'POST');
      assert.equal(calls[8].options.headers['X-Requested-With'], 'saigonguide');
      assert.deepEqual(JSON.parse(calls[8].options.body), {
        title: 'Hello',
        body: 'World',
        link: '/pricing'
      });
      assert.equal(calls[9].url, '/api/v1/admin/audit-log?action=broadcast');

      for (let i = 0; i < calls.length; i += 1) {
        assert.equal(calls[i].options.credentials, 'same-origin', calls[i].url);
        assert.equal('Authorization' in (calls[i].options.headers || {}), false, calls[i].url);
        if (i !== 8) {
          assert.equal(calls[i].options.headers?.['X-Requested-With'], undefined, calls[i].url);
        }
      }
    }
  );
});

test('adminApi CSV export strips pagination, preserves filters, uses cookies, and parses Content-Disposition', async () => {
  assert.equal(
    buildExportCsvUrl('users', { q: 'minh', plan: 'plus', page: 3, page_size: 50 }),
    '/api/v1/admin/export/users.csv?q=minh&plan=plus'
  );
  assert.equal(buildAdminQuery({ a: '1', b: '', c: null }), '?a=1');
  assert.equal(
    extractDownloadFilename('attachment; filename="payments-2026.csv"'),
    'payments-2026.csv'
  );
  assert.equal(
    extractDownloadFilename("attachment; filename*=UTF-8''bao-cao%20users.csv"),
    'bao-cao users.csv'
  );

  const clicks = [];
  const fakeLink = {
    style: {},
    click: () => clicks.push({ href: fakeLink.href, download: fakeLink.download }),
    remove: () => {}
  };
  const fakeDoc = {
    createElement: () => fakeLink,
    body: { appendChild: () => {} }
  };
  const fakeUrl = {
    createObjectURL: () => 'blob:mock-csv',
    revokeObjectURL: () => {}
  };

  let requested = null;
  const result = await downloadExportCsv(
    'payments',
    { status: 'paid', page: 2, page_size: 20 },
    {
      fetchImpl: async (url, options) => {
        requested = { url, options };
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'content-disposition' ? 'attachment; filename="payments.csv"' : null) },
          blob: async () => new Blob(['\ufeffid,amount\n1,99000\n'], { type: 'text/csv;charset=utf-8' })
        };
      },
      doc: fakeDoc,
      urlApi: fakeUrl
    }
  );

  assert.equal(requested.url, '/api/v1/admin/export/payments.csv?status=paid');
  assert.equal(requested.options.credentials, 'same-origin');
  assert.equal(result.filename, 'payments.csv');
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, 'payments.csv');
});

test('AdminGuard state resolution maps 200 admin to authorized and 404/401/403 to not_found', () => {
  assert.deepEqual(
    resolveAdminGuardState({ is_admin: true, email: 'boss@example.com' }, null),
    { status: 'authorized', email: 'boss@example.com' }
  );
  assert.deepEqual(resolveAdminGuardState({ is_admin: false }, null), { status: 'not_found', email: null });
  assert.deepEqual(resolveAdminGuardState(null, new ApiError('Not found', 'NOT_FOUND', 404)), {
    status: 'not_found',
    email: null
  });
  assert.deepEqual(resolveAdminGuardState(null, new ApiError('Unauthorized', 'AUTH_REQUIRED', 401)), {
    status: 'not_found',
    email: null
  });
  assert.equal(resolveAdminGuardState(null, new ApiError('Down', 'NETWORK_ERROR', 503)).status, 'error');
});

test('AdminGuard renders children for admin, NotFoundPage for 404, and skeleton while loading', async () => {
  const ui = await getAdminUiBundle();
  const { AdminGuard, I18nProvider, AuthProvider, EntitlementsProvider, NotificationProvider, PreferencesProvider } = ui;

  const wrap = (node) =>
    React.createElement(
      PreferencesProvider,
      null,
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            NotificationProvider,
            null,
            React.createElement(
              MemoryRouter,
              { initialEntries: ['/admin'] },
              React.createElement(EntitlementsProvider, null, node)
            )
          )
        )
      )
    );

  const authorizedHtml = renderClean(
    wrap(
      React.createElement(
        AdminGuard,
        { initialState: { status: 'authorized', email: 'admin@example.com' } },
        React.createElement(ui.AdminLayout, null, React.createElement('div', null, 'ADMIN_LAYOUT_OK'))
      )
    )
  );
  assert.ok(authorizedHtml.includes('ADMIN_LAYOUT_OK'));
  assert.ok(authorizedHtml.includes('admin@example.com'));
  assert.ok(authorizedHtml.includes('href="/admin/users"'));
  assert.ok(authorizedHtml.includes('href="/admin/audit"'));
  assert.equal(authorizedHtml.includes('404'), false);

  const notFoundHtml = renderClean(
    wrap(
      React.createElement(
        AdminGuard,
        { initialState: { status: 'not_found', email: null } },
        React.createElement('div', null, 'ADMIN_LAYOUT_OK')
      )
    )
  );
  assert.ok(notFoundHtml.includes('404'));
  assert.equal(notFoundHtml.includes('ADMIN_LAYOUT_OK'), false);

  const loadingHtml = renderClean(
    wrap(
      React.createElement(
        AdminGuard,
        { initialState: { status: 'loading', email: null } },
        React.createElement('div', null, 'ADMIN_LAYOUT_OK')
      )
    )
  );
  assert.ok(loadingHtml.includes('aria-busy="true"'));
  assert.equal(loadingHtml.includes('ADMIN_LAYOUT_OK'), false);
});

test('DataTable renders pagination, empty state, and accessible aria-sort headers', async (t) => {
  assert.deepEqual(computePaginationMeta({ page: 1, pageSize: 20, total: 55 }), {
    page: 1,
    pageSize: 20,
    total: 55,
    totalPages: 3,
    start: 1,
    end: 20,
    canPrev: false,
    canNext: true
  });
  assert.deepEqual(computePaginationMeta({ page: 3, pageSize: 20, total: 55 }), {
    page: 3,
    pageSize: 20,
    total: 55,
    totalPages: 3,
    start: 41,
    end: 55,
    canPrev: true,
    canNext: false
  });
  assert.equal(nextSortValue('-created_at', 'created_at'), 'created_at');
  assert.equal(nextSortValue('created_at', 'created_at'), '-created_at');
  assert.equal(getAriaSortForColumn('-created_at', 'created_at'), 'descending');
  assert.equal(getAriaSortForColumn('created_at', 'created_at'), 'ascending');
  assert.equal(getAriaSortForColumn('-created_at', 'trips'), undefined);

  const { DataTable, I18nProvider } = await getAdminUiBundle();

  const columns = [
    { key: 'username', header: 'Username' },
    { key: 'trips', sortKey: 'trips', header: 'Trips', align: 'right' }
  ];

  const emptyHtml = renderClean(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(DataTable, {
        caption: 'Users',
        columns,
        rows: [],
        total: 0,
        page: 1,
        pageSize: 20,
        onPageChange: () => {},
        onResetFilters: () => {}
      })
    )
  );
  assert.ok(emptyHtml.includes('role="region"'));
  assert.ok(emptyHtml.includes('tabindex="0"'));
  assert.ok(emptyHtml.includes('No records found') || emptyHtml.includes('Chưa có dữ liệu'));
  assert.ok(emptyHtml.includes('disabled=""'));

  const populatedHtml = renderClean(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(DataTable, {
        caption: 'Users',
        columns,
        rows: [{ id: 'u1', username: 'an_nguyen', trips: 4 }],
        total: 45,
        page: 2,
        pageSize: 20,
        sort: '-trips',
        onSortChange: () => {},
        onPageChange: () => {},
        onPageSizeChange: () => {}
      })
    )
  );
  assert.ok(populatedHtml.includes('an_nguyen'));
  assert.ok(populatedHtml.includes('aria-sort="descending"'));
  assert.equal(populatedHtml.includes('aria-sort="none"'), false, 'never emit aria-sort="none"');
  assert.ok(populatedHtml.includes('21–40'));
});

test('Broadcast validation and AdminNotificationsPage confirmation dialog contract', async (t) => {
  assert.equal(isValidBroadcastLink(''), true);
  assert.equal(isValidBroadcastLink('/pricing'), true);
  assert.equal(isValidBroadcastLink('https://saigonguide.vn/news'), true);
  assert.equal(isValidBroadcastLink('//evil.com'), false);
  assert.equal(isValidBroadcastLink('/bad\\path'), false);
  assert.equal(isValidBroadcastLink('/' + 'a'.repeat(500)), false);
  assert.equal(isValidBroadcastLink('http://insecure.example'), false);
  assert.equal(isValidBroadcastLink('javascript:alert(1)'), false);

  const invalid = validateBroadcastInput({ title: '   ', body: 'x'.repeat(2001), link: 'http://bad' });
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.errors, {
    title: 'title_required',
    body: 'body_too_long',
    link: 'link_invalid'
  });

  const valid = validateBroadcastInput({ title: '  Update  ', body: '  Details  ', link: ' /plan ' });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.payload, { title: 'Update', body: 'Details', link: '/plan' });

  // Verify the page wires a two-step ConfirmDialog before either send route is called
  const pageSrc = readSrc('admin/pages/AdminNotificationsPage.jsx');
  assert.ok(pageSrc.includes('<ConfirmDialog'), 'broadcast page must use ConfirmDialog');
  const [review, confirm] = pageSrc.split('const handleConfirmSend');
  assert.match(review, /handleReviewSubmit[\s\S]*setPendingPayload\(\{/, 'form submit must open confirm preview first');
  assert.doesNotMatch(review, /adminApi\.(sendBroadcast|sendNotification)/, 'nothing is sent before confirming');
  assert.ok(pageSrc.includes('onConfirm={handleConfirmSend}'), 'sending runs only on confirm');
  assert.match(confirm, /adminApi\.sendBroadcast/);
  assert.match(confirm, /adminApi\.sendNotification/);
  assert.ok(readSrc('admin/components/ConfirmDialog.jsx').includes('<dialog'), 'ConfirmDialog uses native <dialog>');

  const { AdminNotificationsPage, I18nProvider } = await getAdminUiBundle();
  const html = renderClean(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MemoryRouter, { initialEntries: ['/admin/notifications'] }, React.createElement(AdminNotificationsPage))
    )
  );
  assert.ok(html.includes('0 / 200'));
  assert.ok(html.includes('0 / 2000'));
  assert.ok(html.includes('<dialog'));
});

test('SiteHeader and QuickSettingsMenu show Admin link only when user.is_admin is true', () => {
  const headerSrc = readSrc('components/SiteHeader.jsx');
  const quickSrc = readSrc('components/QuickSettingsMenu.jsx');
  assert.match(headerSrc, /!loading && user\?\.is_admin[\s\S]{0,160}to="\/admin"/);
  assert.match(headerSrc, /t\('nav\.admin'\)/);
  assert.match(quickSrc, /!authLoading && user\?\.is_admin[\s\S]{0,120}to="\/admin"/);
  assert.match(quickSrc, /t\('nav\.admin'\)/);

  // Ensure neither file renders /admin unconditionally
  const headerMatches = headerSrc.match(/to="\/admin"/g) || [];
  assert.equal(headerMatches.length, 2, 'desktop nav + mobile drawer each gate /admin on user?.is_admin');
  const quickMatches = quickSrc.match(/to="\/admin"/g) || [];
  assert.equal(quickMatches.length, 1, 'QuickSettingsMenu gates /admin on user?.is_admin');
});

test('SVG chart geometry and OverviewCharts render accessible SVG + fallback tables', async (t) => {
  assert.deepEqual(computeNiceTicks(0), { max: 4, ticks: [0, 1, 2, 3, 4] });
  assert.ok(computeNiceTicks(950000).max >= 950000);
  assert.deepEqual(pickAxisTickIndices(7, 6).length, 6);
  assert.equal(pickAxisTickIndices(90, 6).length, 6);
  assert.equal(pickAxisTickIndices(90, 6)[0], 0);
  assert.equal(pickAxisTickIndices(90, 6)[5], 89);

  const series = [
    { date: '2026-12-01', new_users: 4, trips: 10, revenue_vnd: 99000 },
    { date: '2026-12-02', new_users: 8, trips: 15, revenue_vnd: 799000 }
  ];
  const lineGeom = buildLineSeriesGeometry(series, ['new_users', 'trips']);
  assert.equal(lineGeom.hasData, true);
  assert.ok(lineGeom.lines.new_users.path.startsWith('M '));
  assert.equal(lineGeom.lines.trips.points.length, 2);

  const barGeom = buildBarChartGeometry(series, 'revenue_vnd');
  assert.equal(barGeom.bars.length, 2);
  assert.ok(barGeom.bars[1].height > barGeom.bars[0].height);

  const dist = buildSourceDistribution({ gemini: 75, fallback: 25, unknown: 0 });
  assert.equal(dist.total, 100);
  assert.equal(dist.items.length, 2);
  assert.equal(dist.items[0].percent, 75);

  const { ActivityTrendChart, RevenueBarChart, AiSourceChart, I18nProvider } = await getAdminUiBundle();
  const html = renderClean(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        'div',
        null,
        React.createElement(ActivityTrendChart, { series }),
        React.createElement(RevenueBarChart, { series }),
        React.createElement(AiSourceChart, { sourceMap: { gemini: 75, fallback: 25 } })
      )
    )
  );
  assert.equal((html.match(/role="img"/g) || []).length, 3);
  assert.equal((html.match(/<table/g) || []).length, 3, 'every SVG chart includes an accessible fallback table');
  assert.ok(html.includes('75%'));
});

test('admin i18n has 100% vi/en parity, locale formatters work, and admin source obeys CI guards', () => {
  const viKeys = Object.keys(adminTranslations.vi).sort();
  const enKeys = Object.keys(adminTranslations.en).sort();
  assert.deepEqual(viKeys, enKeys, 'adminTranslations vi and en keys must match 100%');

  const placeholderRe = /\{([a-zA-Z0-9_]+)\}/g;
  for (const key of viKeys) {
    const viPh = [...adminTranslations.vi[key].matchAll(placeholderRe)].map((m) => m[1]).sort();
    const enPh = [...adminTranslations.en[key].matchAll(placeholderRe)].map((m) => m[1]).sort();
    assert.deepEqual(viPh, enPh, `Placeholder mismatch in ${key}`);
  }
  assert.equal(translateAdminKey('vi', 'admin.nav.overview'), 'Tổng quan');
  assert.equal(translateAdminKey('en', 'admin.nav.overview'), 'Overview');

  assert.ok(formatAdminCurrency(1200000, 'vi').includes('1.200.000'));
  assert.ok(formatAdminCurrency(1200000, 'en').includes('1,200,000'));
  assert.ok(formatAdminDate('2026-12-12', 'vi').includes('2026'));

  const nextParams = buildNextSearchParams(new URLSearchParams('page=3&q=old'), { q: 'new' }, { resetPage: true });
  assert.equal(nextParams.toString(), 'q=new');

  // Verify App.jsx lazy-loads /admin/* and AdminApp/AdminLayout consume ADMIN_MODULES
  const appSrc = readSrc('App.jsx');
  assert.match(appSrc, /lazy\(\(\)\s*=>\s*import\('\.\/admin\/AdminApp\.jsx'\)\)/);
  assert.match(appSrc, /path="\/admin\/\*"/);
  assert.ok(readSrc('admin/AdminLayout.jsx').includes('ADMIN_MODULES'));
  assert.ok(readSrc('admin/AdminApp.jsx').includes('ADMIN_MODULES'));

  // No transition-all, font-serif, font-mono, or decorative gradients inside client/src/admin/
  const adminDir = join(CLIENT_SRC, 'admin');
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|jsx)$/.test(name)) files.push(full);
    }
  };
  walk(adminDir);
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(src.includes('transition-all'), false, `transition-all in ${file}`);
    assert.equal(/\bfont-serif\b|\bfont-mono\b/.test(src), false, `disallowed font utility in ${file}`);
    assert.equal(/bg-gradient-to-/.test(src), false, `decorative gradient in ${file}`);
  }
});
