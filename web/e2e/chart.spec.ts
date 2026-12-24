import AxeBuilder from '@axe-core/playwright';
import { wcagTags, test, expect, ready } from './fixtures';
import { withScreenshotViewport } from './screenshots';

for (const forcedColors of ['none', 'active'] as const) {
  test(`cost charts: keyboard, fit and contrast ${forcedColors}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ forcedColors });
    await page.goto('/?demo=true#/usage');
    await ready(page);
    // One plot per currency, each a single tab stop, never one axis for two currencies.
    const bars = page.locator('.cost-bars .bars');
    await expect(bars).toHaveCount(2);
    for (const chart of await bars.all())
      await expect(chart.locator('[tabindex="0"]')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    const latest = bars.first().locator('[tabindex="0"]');
    const today = await bars.first().locator('.bars-reading').textContent();
    await latest.focus();
    await page.keyboard.press('Home');
    const first = bars.first().locator('[role="img"]').first();
    await expect(first).toBeFocused();
    expect(await bars.first().locator('.bars-reading').textContent()).not.toBe(today);
    await page.keyboard.press('End');
    await expect(latest).toBeFocused();

    const plot = page.locator('.chart-kit .chart-plot');
    await expect(plot).toHaveCSS('touch-action', 'pan-y');
    await expect(plot).toHaveAttribute('aria-describedby', /keys/);
    await plot.focus();
    await plot.press('Home');
    await plot.press('Shift+ArrowRight');
    await plot.press('Enter');
    const readout = page.locator('.chart-readout');
    await expect(readout).toHaveAttribute('data-pinned', 'true');
    const link = readout.getByRole('link');
    const href = await link.getAttribute('href');
    expect(href).toContain('from=');
    expect(href).toContain('to=');
    await plot.hover({ position: { x: 150, y: 50 } });
    await expect(link).toHaveAttribute('href', href!);
    await plot.press('Escape');
    await expect(readout).toHaveAttribute('data-pinned', 'false');
    await plot.press('End');
    await plot.press('Enter');
    await page.evaluate(() => window.scrollTo(0, 0));
    await withScreenshotViewport(page, testInfo, (options) =>
      expect(page).toHaveScreenshot(`chart-${forcedColors}.png`, options),
    );
    const audit = await new AxeBuilder({ page }).include('main').withTags(wcagTags).analyze();
    expect(audit.violations).toEqual([]);
  });
}

test('chart tap pins and opens the exact History interval', async ({ page, hasTouch }) => {
  await page.goto('/?demo=true#/usage');
  await ready(page);
  const plot = page.locator('.chart-plot');
  if (hasTouch) await plot.tap({ position: { x: 120, y: 70 } });
  else await plot.click({ position: { x: 120, y: 70 } });
  const readout = page.locator('.chart-readout');
  await expect(readout).toHaveAttribute('data-pinned', 'true');
  const href = await readout.getByRole('link').getAttribute('href');
  const params = new URLSearchParams(href!.split('?')[1]);
  const request = page.waitForRequest((req) => req.url().includes('/api/events?'));
  await readout.getByRole('link').click();
  const url = new URL((await request).url());
  expect(url.searchParams.get('since')).toBe(params.get('from'));
  expect(url.searchParams.get('until')).toBe(params.get('to'));
  expect(url.searchParams.has('range')).toBe(false);
  await ready(page);
});

test('one switch sets the period of the whole page; keys look further back', async ({
  page,
  locale,
}) => {
  await page.goto('/?demo=true#/usage');
  await ready(page);
  const answer = page.locator('.cost-lead .answer');
  const week = await answer.textContent();
  await page
    .locator('.cost-period')
    .getByRole('tab', { name: locale === 'en' ? 'Today' : '今天', exact: true })
    .click();
  await ready(page);
  await expect(page).toHaveURL(/range=24h/);
  await expect(answer).not.toHaveText(week!);
  await page.goto('/?demo=true#/usage?range=7d');
  await ready(page);
  const plot = page.locator('.chart-plot');
  await plot.focus();
  const liveUrl = page.url();
  // Nothing is later than now.
  await plot.press(']');
  expect(page.url()).toBe(liveUrl);
  const back = page.waitForRequest(
    (req) => req.url().includes('/api/history?') && new URL(req.url()).searchParams.has('end'),
  );
  await plot.press('[');
  const previousEnd = new URL((await back).url()).searchParams.get('end');
  await ready(page);
  expect(previousEnd).toBeTruthy();
  await expect(page).toHaveURL(/end=/);
  await expect(plot).toBeFocused();
  await page.reload();
  await ready(page);
  await expect(page).toHaveURL(/end=/);
  await page
    .getByRole('button', { name: locale === 'en' ? 'Latest' : '最新', exact: true })
    .click();
  await ready(page);
  expect(new URLSearchParams(page.url().split('?').at(-1)).has('end')).toBe(false);
  await expect(plot).toBeFocused();
});
