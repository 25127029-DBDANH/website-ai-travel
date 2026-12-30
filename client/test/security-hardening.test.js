import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { normalizePhotos, normalizePlace, resolvePlacePhotos, sanitizeHttpUrl } from '../src/lib/placeDetail.js';
import { buildTokenScrubbedUrl } from '../src/lib/recoveryCode.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

function readClientFile(relPath) {
  return fs.readFileSync(path.join(clientRoot, relPath), 'utf8');
}

test('sanitizeHttpUrl: accepts http/https URLs and rejects unsafe/relative schemes', () => {
  assert.equal(sanitizeHttpUrl('https://www.google.com/maps/place/Test'), 'https://www.google.com/maps/place/Test');
  assert.equal(sanitizeHttpUrl('http://localhost:8000/place?id=1#top'), 'http://localhost:8000/place?id=1#top');
  assert.equal(sanitizeHttpUrl('  https://example.com:8443/path?a=1&b=2  '), 'https://example.com:8443/path?a=1&b=2');

  const rejected = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    '  javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'javascript:\u0000alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://example.com/1234',
    'ftp://example.com/file',
    'mailto:test@example.com',
    'tel:+84123456789',
    '//evil.com/path',
    '/relative/path',
    'not-a-url',
    'https://example.com/a\nb',
    'https://example.com/a\rb',
    '',
    '   ',
    null,
    undefined,
    123,
    true,
    {}
  ];

  for (const candidate of rejected) {
    assert.equal(sanitizeHttpUrl(candidate), null, `Expected rejection for ${JSON.stringify(candidate)}`);
  }
});

test('placeDetail normalization strips unsafe source_url/sourceUrl while keeping valid photo credits', () => {
  const normalized = normalizePlace({
    id: 'p-xss',
    name: 'Test Place',
    source_url: 'javascript:alert(document.cookie)',
    photo: {
      url: 'https://lh3.googleusercontent.com/sample-photo=w800-h600-k-no',
      source: 'Google Maps',
      source_url: 'data:text/html,<script>alert(1)</script>'
    },
    photos: [
      {
        url: 'https://lh3.googleusercontent.com/photo-1=w800-h600-k-no',
        source: 'Wikimedia',
        source_url: 'vbscript:msgbox(1)',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Test.jpg'
      },
      {
        url: 'https://lh3.googleusercontent.com/photo-2=w800-h600-k-no',
        source: 'Local Contributor',
        source_url: 'javascript:void(0)'
      }
    ]
  });

  assert.equal(normalized.sourceUrl, null);
  assert.equal(normalized.photo?.url, 'https://lh3.googleusercontent.com/sample-photo=w800-h600-k-no');
  assert.equal(normalized.photo?.source, 'Google Maps');
  assert.equal(normalized.photo?.sourceUrl, null);

  assert.equal(normalized.photos.length, 2);
  assert.equal(normalized.photos[0].sourceUrl, 'https://commons.wikimedia.org/wiki/File:Test.jpg');
  assert.equal(normalized.photos[1].sourceUrl, null);

  const safePhotos = normalizePhotos([
    { url: '/images/local.jpg', source: 'Guide', source_url: 'https://example.com/credit' }
  ]);
  assert.equal(safePhotos[0].url, '/images/local.jpg');
  assert.equal(safePhotos[0].sourceUrl, 'https://example.com/credit');

  const resolved = resolvePlacePhotos(normalized);
  assert.equal(resolved[0].sourceUrl, 'https://commons.wikimedia.org/wiki/File:Test.jpg');
  assert.equal(resolved[1].sourceUrl, null);
});

test('PlaceDrawer and PlaceGallery sanitize photo credit links at render sites', () => {
  const drawerSrc = readClientFile('src/components/place/PlaceDrawer.jsx');
  const gallerySrc = readClientFile('src/components/place/PlaceGallery.jsx');

  assert.match(drawerSrc, /sanitizeHttpUrl/);
  assert.match(drawerSrc, /const photoSourceUrl = sanitizeHttpUrl\(place\?\.photo\?\.sourceUrl\);/);
  assert.match(drawerSrc, /href=\{photoSourceUrl\}/);
  assert.doesNotMatch(drawerSrc, /href=\{place\.photo\.sourceUrl\}/);

  assert.match(gallerySrc, /sanitizeHttpUrl/);
  assert.match(gallerySrc, /sanitizeHttpUrl\(currentPhoto\?\.sourceUrl\) \|\| sanitizeHttpUrl\(fallbackSourceUrl\)/);
});

test('buildTokenScrubbedUrl strips only token query param and ResetPasswordPage scrubs URL on load', () => {
  assert.equal(
    buildTokenScrubbedUrl('https://website-ai-travel.vercel.app/reset-password?token=secret-123'),
    '/reset-password'
  );
  assert.equal(
    buildTokenScrubbedUrl('https://website-ai-travel.vercel.app/reset-password?token='),
    '/reset-password'
  );
  assert.equal(
    buildTokenScrubbedUrl('https://website-ai-travel.vercel.app/reset-password?token=a&token=b&lang=vi#form'),
    '/reset-password?lang=vi#form'
  );
  assert.equal(
    buildTokenScrubbedUrl('https://website-ai-travel.vercel.app/reset-password?lang=en'),
    null
  );
  assert.equal(buildTokenScrubbedUrl(''), null);
  assert.equal(buildTokenScrubbedUrl(null), null);

  const resetSrc = readClientFile('src/pages/ResetPasswordPage.jsx');
  assert.match(resetSrc, /useState\(\(\)\s*=>\s*urlToken\)/);
  assert.match(resetSrc, /buildTokenScrubbedUrl\(window\.location\.href,\s*'token'\)/);
  assert.match(resetSrc, /window\.history\.replaceState\(window\.history\.state,\s*'',\s*cleaned\)/);
  assert.match(resetSrc, /meta\.setAttribute\('content',\s*'no-referrer'\)/);
});

test('TripMap coerces stop order with Number/Math.trunc before divIcon interpolation', () => {
  const mapSrc = readClientFile('src/components/itinerary/TripMap.jsx');
  assert.match(mapSrc, /function resolveStopOrder\(rawOrder,\s*fallbackIndex\)/);
  assert.match(mapSrc, /Number\.isFinite\(parsed\)/);
  assert.match(mapSrc, /Math\.trunc\(parsed\)/);
  assert.match(mapSrc, /const safeOrder = Number\(order\);/);
  assert.match(mapSrc, /trip-map-pin-label">\$\{safeOrder\}/);
  assert.doesNotMatch(mapSrc, /stop\.order_index \?\? index \+ 1/);
});

test('client/vercel.json sets X-Frame-Options, Permissions-Policy, and CSP Report-Only safely', () => {
  const vercelRaw = readClientFile('vercel.json');
  const config = JSON.parse(vercelRaw);

  assert.equal(config.git?.deploymentEnabled, false);
  // T-227: /api/* never falls into the SPA fallback; it is proxied to Render (same origin = first-party cookie).
  assert.ok(
    config.rewrites?.some((rule) => rule.source === '/((?!assets/|api/).*)' && rule.destination === '/index.html')
  );
  const apiRoute = config.routes?.find((rule) => rule.src === '/api/(.*)');
  assert.equal(apiRoute?.dest, 'https://website-ai-travel.onrender.com/api/$1');
  // The origin secret is set (not appended) from the Vercel env, so a visitor cannot forge it.
  assert.deepEqual(apiRoute?.transforms, [
    {
      type: 'request.headers',
      op: 'set',
      target: { key: 'x-origin-secret' },
      args: '$ORIGIN_SECRET',
      env: ['ORIGIN_SECRET']
    }
  ]);
  assert.equal(vercelRaw.includes('ORIGIN_SECRET='), false, 'the secret value must never be committed');
  const assetsRule = config.headers?.find((rule) => rule.source === '/assets/(.*)');
  assert.ok(assetsRule?.headers?.some((h) => h.key === 'Cache-Control' && h.value.includes('immutable')));

  const rootRule = config.headers?.find((rule) => rule.source === '/(.*)');
  assert.ok(rootRule && Array.isArray(rootRule.headers));

  const headerMap = new Map();
  for (const entry of rootRule.headers) {
    assert.equal(headerMap.has(entry.key), false, `Duplicate header key: ${entry.key}`);
    headerMap.set(entry.key, entry.value);
  }

  assert.equal(headerMap.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(headerMap.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(headerMap.get('Cross-Origin-Opener-Policy'), 'same-origin-allow-popups');
  assert.equal(headerMap.get('X-Frame-Options'), 'DENY');
  assert.equal(
    headerMap.get('Permissions-Policy'),
    'camera=(self), microphone=(), geolocation=(self), payment=()'
  );

  const csp = headerMap.get('Content-Security-Policy-Report-Only');
  assert.ok(typeof csp === 'string' && csp.length > 0);
  const expectedSnippets = [
    "default-src 'self'",
    "script-src 'self' https://accounts.google.com/gsi/client",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://server.arcgisonline.com https://tile.openstreetmap.org https://*.tile.openstreetmap.fr",
    "connect-src 'self' https://website-ai-travel.onrender.com https://accounts.google.com https://accounts.google.com/gsi/ https://www.googleapis.com",
    "frame-src https://accounts.google.com/gsi/",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ];
  for (const snippet of expectedSnippets) {
    assert.ok(csp.includes(snippet), `Missing CSP directive snippet: ${snippet}`);
  }
  assert.equal(csp.includes("'unsafe-eval'"), false);
  // Chromium logs a console error when frame-ancestors or upgrade-insecure-requests appear in Report-Only.
  assert.equal(/\bframe-ancestors\b/i.test(csp), false);
  assert.equal(/\bupgrade-insecure-requests\b/i.test(csp), false);
});
