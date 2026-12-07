import { mkdir } from 'node:fs/promises';
import { expect, test } from './fixtures.js';

import snapshot from '../../client/src/lib/catalogSnapshot.json' with { type: 'json' };

const shots = '/tmp/t121/shots';

async function scrollRoute(page, fraction) {
  await page.locator('#mot-ngay').evaluate(async (section, progress) => {
    const top = window.scrollY + section.getBoundingClientRect().top;
    window.scrollTo({ top: top + progress * (section.offsetHeight - innerHeight), behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, fraction);
}

async function measure(page) {
  return page.locator('.day-route-viewport').evaluate(viewport => {
    const frame = viewport.getBoundingClientRect();
    const vehicle = viewport.querySelector('#route-vehicle');
    const sprite = vehicle.querySelector('svg');
    const { x, y, width, height } = sprite.viewBox.baseVal;
    const center = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(sprite.getScreenCTM());
    const scene = viewport.querySelector('.day-route-scene');
    return {
      x: (center.x - frame.left) / frame.width, y: (center.y - frame.top) / frame.height,
      pose: vehicle.getAttribute('transform'), camera: getComputedStyle(scene).transform,
      widthRatio: scene.offsetWidth / frame.width,
      active: Number(document.querySelector('#mot-ngay [data-stop-active="true"]').dataset.stop)
    };
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`day route at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, reducedMotion: 'no-preference' });

    test('scrolls the street route, keeps its pins registered and rotates about the artwork center', async ({ page }) => {
      await mkdir(shots, { recursive: true });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await scrollRoute(page, 0);
      await expect(page.locator('.day-route-leaflet.leaflet-container')).toBeAttached();
      const vehicle = page.locator('#route-vehicle');
      await expect(vehicle).toHaveAttribute('transform', /rotate/);
      const draw = page.locator('#route-draw');
      await expect(draw.locator('path')).toHaveCount(6);
      await expect(draw.locator('line')).toHaveCount(6);
      const first = await measure(page);
      const mobile = viewport.width < 640;
      if (mobile) expect(first.widthRatio).toBeGreaterThan(2);
      else expect(first.widthRatio).toBeCloseTo(1, 1);
      const active = new Set();
      // Sample the actual sprite center (including padding), not the position commanded by the camera.
      for (let step = 0; step <= 48; step++) {
        await scrollRoute(page, step / 48);
        const state = await measure(page);
        active.add(state.active);
        if (mobile) {
          expect(Math.abs(state.x - 0.5)).toBeLessThanOrEqual(0.25);
          expect(Math.abs(state.y - 0.5)).toBeLessThanOrEqual(0.25);
        } else expect(state.camera).toBe('none');
        if ([0, 24, 48].includes(step)) {
          await page.screenshot({ path: `${shots}/route-${viewport.width}-${step}.png` });
        }
      }
      expect([...active]).toEqual([0, 1, 2, 3, 4, 5, 6]);
      // T-121b: totals follow the drawn street route (21.8 km), never "straight-line" copy.
      const section = page.locator('#mot-ngay');
      await expect(section).not.toContainText(/straight-line|đường thẳng|chim bay/i);
      await expect(section.locator('dl dd').nth(1)).toHaveText(/^21[.,]8 km$/);
      if (!mobile) await expect(section).toContainText(/7 điểm · 21,8 km đường đi|7 stops · 21\.8 km by road/);
      const last = await measure(page);
      expect(last.pose).not.toBe(first.pose);
      if (mobile) expect(last.camera).not.toBe(first.camera);
      const drift = await vehicle.evaluate(group => {
        // Measure painted artwork in screen pixels during a 90° pivot at the final pin.
        const original = group.getAttribute('transform');
        const sprite = group.querySelector('svg');
        const b = sprite.viewBox.baseVal;
        const center = new DOMPoint(b.x + b.width / 2, b.y + b.height / 2);
        const before = center.matrixTransform(sprite.getScreenCTM());
        group.setAttribute('transform', original + ' rotate(90)');
        const after = center.matrixTransform(sprite.getScreenCTM());
        group.setAttribute('transform', original);
        return Math.hypot(after.x - before.x, after.y - before.y);
      });
      expect(drift).toBeLessThanOrEqual(1);

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(draw.locator('line[transform="scale(1 1)"]')).toHaveCount(6);
      await expect.poll(async () => (await measure(page)).camera).toBe('none');
      const parked = (await measure(page)).pose;
      await scrollRoute(page, 0.35);
      expect((await measure(page)).pose).toBe(parked);
    });
  });
}


test.describe('mobile camera continuity (T-121b)', () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' });

  test('the camera pans at one steady rate per scrolled pixel and keeps the vehicle centered', async ({ page }) => {
    const results = snapshot.sampleDayPlaces.map((row, i) => ({
      ...row, id: i + 1, latitude: row.latitude + 0.0018, entry_fee_vnd: 54300
    }));
    let releaseCatalog;
    const gate = new Promise(resolve => { releaseCatalog = resolve; });
    await page.route('**/api/v1/places/search**', async route => {
      await gate;
      await route.fulfill({ json: { total: results.length, results } });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await scrollRoute(page, 0);
    await expect(page.locator('#route-vehicle')).toHaveAttribute('transform', /rotate/);
    const read = () => page.locator('.day-route-viewport').evaluate(viewport => {
      const m = new DOMMatrix(getComputedStyle(viewport.querySelector('.day-route-scene')).transform);
      const sprite = viewport.querySelector('#route-vehicle svg');
      const b = sprite.viewBox.baseVal;
      const c = new DOMPoint(b.x + b.width / 2, b.y + b.height / 2).matrixTransform(sprite.getScreenCTM());
      // The sticky map moves on screen before it pins. Measure drift inside the map.
      const frame = viewport.getBoundingClientRect();
      return {
        tx: m.e, ty: m.f, scroll: scrollY,
        x: c.x - frame.left - frame.width / 2,
        y: c.y - frame.top - frame.height / 2
      };
    });
    const roads = page.locator('#route-draw path');
    await expect(page.locator('.day-route-leaflet.leaflet-container')).toBeAttached();
    await expect(roads).toHaveCount(6);
    const overlay = page.locator('.day-route-scene svg[role="group"]');
    await expect(overlay).toHaveAttribute('preserveAspectRatio', 'none');
    await expect(page.locator('.day-route-scene')).toHaveCSS('transform', /^matrix/);
    await page.evaluate(async () => { await document.fonts.ready; });
    await scrollRoute(page, 0);
    const streetPath = overlay.locator(':scope > path').first();
    const initialPath = await streetPath.getAttribute('d');
    let prev = await read();
    const rates = [];
    let maxVehicle = 0;
    let maxOffCenter = Math.hypot(prev.x, prev.y);
    function record(now) {
      const scrolled = Math.abs(now.scroll - prev.scroll);
      const pan = Math.hypot(now.tx - prev.tx, now.ty - prev.ty);
      if (scrolled > 0) rates.push(pan / scrolled);
      else expect(pan, 'camera moved with scroll held still').toBeLessThanOrEqual(0.01);
      maxVehicle = Math.max(maxVehicle, Math.hypot(now.x - prev.x, now.y - prev.y));
      maxOffCenter = Math.max(maxOffCenter, Math.hypot(now.x, now.y));
      prev = now;
    }
    // Keep the original ~3–4 CSS px sampling interval as the section grows.
    const samples = await page.locator('#mot-ngay').evaluate(section =>
      Math.ceil((section.offsetHeight - innerHeight) / 4)
    );
    for (let step = 1; step <= samples; step++) {
      await scrollRoute(page, step / samples);
      record(await read());
      if (step === Math.ceil(samples / 3)) {
        releaseCatalog();
        await expect(page.locator('#mot-ngay [data-stop="0"]')).toContainText(/54[.,]300đ/);
        expect(await streetPath.getAttribute('d')).toBe(initialPath);
        record(await read());
      }
    }
    const sorted = rates.filter(r => r > 0).sort((a, b) => a - b);
    expect(sorted.length, 'camera visibly panned during the drive').toBeGreaterThan(0);
    const typical = sorted[Math.floor(sorted.length * 0.75)];
    console.log(`T121B camera pan: typical ${typical.toFixed(1)} px, max ${sorted.at(-1).toFixed(1)} px per scrolled px; vehicle drift max ${maxVehicle.toFixed(1)} px/step`);
    // A jump would show as one step panning much faster than the steady drive rate.
    expect(sorted.at(-1)).toBeLessThanOrEqual(8);
    expect(sorted.at(-1)).toBeLessThanOrEqual(typical * 1.15);
    expect(maxVehicle).toBeLessThanOrEqual(8);
    expect(maxOffCenter).toBeLessThanOrEqual(8);
  });
});
