import { expect, test } from './fixtures.js';

const sections = [
  ['Xếp lịch', '/plan'],
  ['Một ngày', '#mot-ngay'],
  ['Đi theo khu', '#khu']
];

const routes = [
  {
    path: '/',
    links: [
      ['Sài Gòn Guide', '#top'],
      ...sections,
      ['Hỏi đáp', '#hoi-dap'],
      ['Quyền riêng tư', '/privacy'],
      ['© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright']
    ],
    buttons: ['Góp ý', 'Facebook', 'Instagram', 'TikTok', 'Zalo']
  },
  {
    path: '/pricing',
    links: [
      ['Sài Gòn Guide', '/'],
      ...sections.map(([name, target]) => [name, target.startsWith('/') ? target : `/${target}`]),
      ['Chuyến đi của tôi', '/trips'],
      ['Quyền riêng tư', '/privacy'],
      ['phamgiah602@gmail.com', 'mailto:phamgiah602@gmail.com'],
      ['0348 940 290', 'tel:+840348940290']
    ],
    buttons: ['Góp ý']
  }
];

for (const viewport of [{ width: 360, height: 740 }, { width: 390, height: 844 }]) {
  test.describe(`Footer at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true, reducedMotion: 'reduce' });

    for (const { path, links, buttons } of routes) {
      test(`${path} keeps every destination visible and touch-sized`, async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
        await page.goto(path);
        const footer = page.getByRole('contentinfo');
        await footer.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await expect(footer.getByRole('link')).toHaveCount(links.length);
        await expect(footer.getByRole('button')).toHaveCount(buttons.length);

        for (const [name, href] of links) {
          const link = footer.getByRole('link', { name, exact: true });
          await expect(link).toBeVisible();
          await expect(link).toHaveAttribute('href', href);
        }
        for (const name of buttons) {
          await expect(footer.getByRole('button', { name, exact: true })).toBeVisible();
        }

        const widths = await footer.evaluate((element) => ({
          page: document.documentElement.scrollWidth,
          footer: element.scrollWidth
        }));
        expect(widths.page).toBeLessThanOrEqual(viewport.width);
        expect(widths.footer).toBeLessThanOrEqual(viewport.width);

        const controls = await footer.locator('a, button').evaluateAll((elements) =>
          elements.map((element) => ({
            name: element.getAttribute('aria-label') || element.textContent || element.href,
            rect: element.getBoundingClientRect().toJSON()
          }))
        );
        for (const { name, rect } of controls) {
          expect(rect.height, name).toBeGreaterThanOrEqual(44);
          expect(rect.width, name).toBeGreaterThanOrEqual(44);
          expect(rect.left, name).toBeGreaterThanOrEqual(0);
          expect(rect.right, name).toBeLessThanOrEqual(viewport.width);
        }
      });
    }
  });
}
