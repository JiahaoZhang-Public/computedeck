import { expect, ready, test } from './fixtures';

test('free GPUs, squares and own use align, and a silent cluster claims no figure', async ({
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
  await expect(page.getByRole('heading', { name })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // A cluster that did not answer, or is down, says so in a line: no figure and no squares.
  for (const silent of ['Cluster C', 'Cluster D']) {
    const row = page.getByRole('region', { name: silent });
    await expect(row.getByRole('heading')).toContainText(silent);
    await expect(row.locator('.figure, .cells')).toHaveCount(0);
  }
  // Where two cards stand side by side, their figures and squares do too.
  const rows = await cards.filter({ has: page.locator('.figure') }).evaluateAll((items) =>
    items.map((item) => {
      const top = (selector: string) => item.querySelector(selector)!.getBoundingClientRect().top;
      return {
        top: item.getBoundingClientRect().top,
        free: top('.figure'),
        cells: top('.cells'),
        overflow: item.scrollWidth - item.clientWidth,
      };
    }),
  );
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.overflow).toBeLessThanOrEqual(1);
    const first = rows.find((item) => item.top === row.top)!;
    expect(row.free).toBeCloseTo(first.free, 0);
    expect(row.cells).toBeCloseTo(first.cells, 0);
  }
});
