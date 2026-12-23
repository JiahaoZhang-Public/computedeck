import { expect, ready, test } from './fixtures';

test('cluster capacity and personal GPU counts align even when a reading is missing', async ({
  page,
}) => {
  const name = 'Research computing cluster with a long display name';
  await page.route('**/api/dashboard?*', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (!data.unchanged) data.sources[0].name = name;
    await route.fulfill({ response, json: data });
  });
  await page.goto('/?demo=true#/resources');
  await ready(page);
  const cards = page.locator('.cluster-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.first().locator('header')).toContainText(name);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const missing = page.getByRole('region', { name: 'Cluster C' });
  const down = page.getByRole('region', { name: 'Cluster D' });
  await expect(missing.locator('.cluster-hero')).toHaveText('—');
  await expect(missing.locator('.capacity-bar')).toHaveCount(0);
  // A cluster with no usable GPU says why instead of showing none free.
  await expect(down.locator('.cluster-hero.reason')).toBeVisible();
  await expect(down.locator('.capacity-bar')).toHaveCount(0);
  const rows = await cards.evaluateAll((items) =>
    items.map((item) => {
      const box = (selector: string) => item.querySelector(selector)!.getBoundingClientRect();
      return {
        top: item.getBoundingClientRect().top,
        // The figure or the reason: compare their cells, whose text sizes differ.
        free: box('dd').top,
        usage: box('footer').top,
        overflow: item.scrollWidth - item.clientWidth,
      };
    }),
  );
  for (const row of rows) {
    expect(row.overflow).toBeLessThanOrEqual(1);
    const first = rows.find((item) => item.top === row.top)!;
    expect(row.free).toBeCloseTo(first.free, 0);
    expect(row.usage).toBeCloseTo(first.usage, 0);
  }
});
