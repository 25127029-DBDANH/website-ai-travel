import { test, expect } from './fixtures.js';

// T-221 budget: before, "/" paged the whole catalog with 13x /places/search and every GET
// carried Content-Type (CORS preflight); /trip/demo asked /places/demo-1..4 (404).
const PUBLIC_GET = /\/api\/v1\/(places|system|fx)\//;

async function watchApi(page) {
  const requests = [];
  const preflights = [];
  page.on('request', request => {
    if (request.url().includes('/api/v1/')) requests.push(request);
  });
  // Playwright hides CORS preflights; the DevTools protocol still reports them.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', event => {
    if (event.request.method === 'OPTIONS' && event.request.url.includes('/api/v1/')) {
      preflights.push(event.request.url);
    }
  });
  return { requests, preflights };
}

async function scrollThrough(page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 700) {
      window.scrollTo(0, y);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  });
  await page.waitForLoadState('networkidle');
}

test('home page reads catalog counts from one cacheable request, no preflight on public GETs', async ({ page }) => {
  const { requests, preflights } = await watchApi(page);
  await page.goto('/');
  await expect(page.locator('#hero-heading')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await scrollThrough(page);

  const searches = requests.filter(request => request.url().includes('/places/search'));
  expect(searches.length).toBeLessThanOrEqual(1);
  expect(requests.filter(request => request.url().includes('/places/stats'))).toHaveLength(1);

  const publicGets = requests.filter(request => request.method() === 'GET' && PUBLIC_GET.test(request.url()));
  expect(publicGets.length).toBeGreaterThan(0);
  for (const request of publicGets) {
    const headers = await request.allHeaders();
    expect(headers['content-type'], request.url()).toBeUndefined();
  }
  expect(preflights.filter(url => PUBLIC_GET.test(url))).toEqual([]);
});

test('demo trip stops point at real catalog places: no demo-* 404 and no search fallback', async ({ page }) => {
  const { requests } = await watchApi(page);
  await page.goto('/trip/demo');
  await expect(page.locator('main')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await scrollThrough(page);

  expect(requests.filter(request => /\/places\/demo-/.test(request.url()))).toEqual([]);
  expect(requests.filter(request => request.url().includes('/places/search'))).toEqual([]);
});
