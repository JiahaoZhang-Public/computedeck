import AxeBuilder from '@axe-core/playwright';
import { wcagTags, test, expect, ready, demoNow } from './fixtures';
import { withScreenshotViewport } from './screenshots';
import { checkLayout } from './checks';

for (const forcedColors of ['none', 'active'] as const) {
  test(`display shapes survive grayscale and forced colours ${forcedColors}`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ forcedColors });
    await page.goto('/?demo=true#/__gallery');
    await ready(page);
    const samples = page.locator('.shape-gallery');
    await expect(samples.locator('svg')).toHaveCount(48);
    const sizes = await samples.locator('.shape-samples.normal svg').evaluateAll((nodes) =>
      nodes.map((node) => ({
        kind: node.closest('[data-kind]')!.getAttribute('data-kind'),
        width: node.getBoundingClientRect().width,
        height: node.getBoundingClientRect().height,
      })),
    );
    for (const shape of sizes) {
      expect(shape.width).toBeGreaterThanOrEqual(shape.kind === 'unknown' ? 12 : 10);
      expect(shape.height).toBe(shape.width);
    }
    await withScreenshotViewport(page, testInfo, (options) =>
      expect(page).toHaveScreenshot(`display-${forcedColors}.png`, options),
    );
    const results = await new AxeBuilder({ page }).include('.gallery').withTags(wcagTags).analyze();
    expect(results.violations).toEqual([]);
  });
}

test('status outlines remain distinct when rasterised at ten pixels in grayscale', async ({
  page,
}) => {
  await page.goto('/?demo=true#/__gallery');
  await ready(page);
  const differences = await page
    .locator('.shape-samples.normal [data-size="10"] svg')
    .evaluateAll(async (nodes) => {
      const rasters = await Promise.all(
        nodes.map(async (node) => {
          const svg = node.cloneNode(true) as SVGElement;
          svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          svg.setAttribute('width', '10');
          svg.setAttribute('height', '10');
          svg.removeAttribute('style');
          svg.removeAttribute('class');
          svg.style.color = 'black';
          const image = new Image();
          image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 10;
          const ctx = canvas.getContext('2d')!;
          ctx.filter = 'grayscale(1)';
          ctx.drawImage(image, 0, 0, 10, 10);
          return ctx.getImageData(0, 0, 10, 10).data;
        }),
      );
      return rasters.flatMap((a, i) =>
        rasters.slice(i + 1).map((b, j) => ({
          pair: [
            nodes[i].closest('[data-kind]')!.getAttribute('data-kind'),
            nodes[i + j + 1].closest('[data-kind]')!.getAttribute('data-kind'),
          ],
          pixels: Array.from(
            { length: 100 },
            (_, k) => Math.abs(a[k * 4 + 3] - b[k * 4 + 3]) / 255,
          ).reduce((sum, n) => sum + n, 0),
        })),
      );
    });
  expect(differences).toHaveLength(15);
  expect(
    differences.filter(({ pixels }) => !(pixels >= 8)),
    `All shape differences (minimum 8 pixels): ${JSON.stringify(differences, null, 2)}`,
  ).toEqual([]);
});

test('time disclosures support Enter, Space and Escape', async ({ page, hasTouch }) => {
  await page.goto('/?demo=true#/__gallery');
  await ready(page);
  const time = page.locator('.display-time').first();
  const button = time.getByRole('button');
  const disclosure = time.locator('.time-disclosure');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toHaveAttribute(
    'aria-controls',
    (await disclosure.getAttribute('id')) as string,
  );
  await expect(disclosure).toBeHidden();
  for (const key of ['Enter', 'Space']) {
    await button.focus();
    await page.keyboard.press(key);
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(disclosure).toBeVisible();
    await expect(disclosure).toContainText(String(new Date(demoNow).getUTCFullYear()));
    await page.keyboard.press(key);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(disclosure).toBeHidden();
    await page.keyboard.press(key);
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(disclosure).toBeHidden();
    await expect(button).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  if (hasTouch) {
    const box = await button.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await button.click();
  await expect(disclosure).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await expect(disclosure).toBeHidden();
});

test('clock choice persists across routes and reloads', async ({ page, locale }) => {
  await page.goto('/?demo=true#/settings');
  await ready(page);
  await page.locator('#appearance-clock').selectOption('12');
  await page.reload();
  await ready(page);
  await expect(page.locator('#appearance-clock')).toHaveValue('12');
  for (const clock of ['12', '24']) {
    await page.goto('/?demo=true#/settings');
    await ready(page);
    await page.locator('#appearance-clock').selectOption(clock);
    await page.goto('/?demo=true#/__gallery');
    await ready(page);
    const time = page.locator('.gallery .display-time > button > time');
    const at = new Date((await time.getAttribute('datetime'))!);
    await expect(time).toHaveText(
      new Intl.DateTimeFormat(locale, {
        hour12: clock === '12',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(at),
    );
  }
});

test('a copied command stays local, is announced and says that it is an example', async ({
  page,
}) => {
  await page.goto('/?demo=true#/cloud');
  await ready(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
  await page.locator('[data-detail-key]', { hasText: 'sd-inference' }).click();
  const command = page.locator('.drawer .command');
  const text = await command.locator('code').innerText();
  await command.getByRole('button').click();
  await expect(page.locator('.toasts [data-toast-id]')).not.toBeEmpty();
  await expect(page.locator('body')).toHaveAttribute('data-copied', `${text}\n# example data`);
  await expect(page.locator('.toasts [data-toast-id]')).toHaveCount(0, { timeout: 6000 });
});

test('display gallery controls fit the viewport and meet touch targets, collapsed and expanded', async ({
  page,
  hasTouch,
}) => {
  await page.goto('/?demo=true#/__gallery');
  await ready(page);
  if (hasTouch)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  expect(await checkLayout(page)).toEqual([]);
  for (const button of await page.locator('.gallery .display-time > button').all()) {
    await expect(button).toBeVisible();
    await button.click();
  }
  expect(await checkLayout(page)).toEqual([]);
  // Audit the expanded state from the top; axe still checks off-screen targets.
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  const results = await new AxeBuilder({ page }).include('.gallery').withTags(wcagTags).analyze();
  expect(results.violations).toEqual([]);
});

test('previous-day readings show their date before disclosure', async ({ page, locale }) => {
  await page.clock.setFixedTime(new Date(Date.parse(demoNow) + 86400000));
  await page.goto('/?demo=true#/__gallery');
  await ready(page);
  const time = page.locator('.gallery .display-time > button > time');
  const at = new Date((await time.getAttribute('datetime'))!);
  await expect(time).toHaveText(
    new Intl.DateTimeFormat(locale, {
      hourCycle: 'h23',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(at),
  );
});
