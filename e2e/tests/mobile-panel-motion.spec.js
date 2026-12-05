import { expect, test } from './fixtures.js';

async function sampleOpening(page, trigger, selector, reducedMotion, testInfo) {
  await trigger.evaluate((button, selector) => {
    button.addEventListener('click', () => {
      window.panelFrames = new Promise((resolve) => {
        const frames = [];
        function sample(time) {
          const panel = document.querySelector(selector);
          if (panel?.getClientRects().length) {
            frames.push({ time, left: panel.getBoundingClientRect().left });
          }
          if (frames.length && time - frames[0].time >= 400) resolve(frames);
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
    }, { capture: true, once: true });
  }, selector);
  await trigger.click();
  await expect(page.locator(selector)).toBeVisible();
  const frames = await page.evaluate(() => window.panelFrames);
  await testInfo.attach(selector, { body: JSON.stringify(frames), contentType: 'application/json' });
  const end = frames.at(-1).left;
  expect(frames.length).toBeGreaterThan(1);
  if (!reducedMotion) expect(frames[0].left).toBeGreaterThan(end + 1);
  for (const [i, frame] of frames.entries()) {
    expect(frame.left).toBeGreaterThanOrEqual(end - 0.5);
    expect(frame.left).toBeLessThanOrEqual((reducedMotion ? end : frames[Math.max(0, i - 1)].left) + 0.5);
  }
}

for (const reducedMotion of ['no-preference', 'reduce']) {
  test('mobile menu and settings enter from the right — ' + reducedMotion, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion });
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/');
    const sample = (trigger, selector) =>
      sampleOpening(page, trigger, selector, reducedMotion === 'reduce', testInfo);
    await sample(page.getByRole('button', { name: 'Mở menu điều hướng' }), '.header-mobile-sheet');
    await sample(page.getByRole('dialog').getByRole('button', { name: 'Cài đặt', exact: true }), '.quick-dialog');
  });
}
