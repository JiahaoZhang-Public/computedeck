import { expect, ready, test } from './fixtures';

test('activity keeps names, status and clocks aligned when a batch opens', async ({ page }) => {
  const source = 'compute_cluster_background_priority_pool_east';
  await page.route('**/api/events?*', async (route) => {
    const response = await route.fetch();
    const events = await response.json();
    for (const event of events)
      if (event.data.job?.name === 'vision / baseline') event.data.source_name = source;
    await route.fulfill({ response, json: events });
  });
  await page.goto('/?demo=true#/activity');
  await ready(page);
  const list = page.locator('main ul.activity').first();
  const batch = list.locator('summary.event-row').filter({ hasText: 'train-sweep' }).first();
  // Where a job ran stands under its name.
  await expect(list.locator('.item-name small').filter({ hasText: source })).toHaveCount(1);
  await expect(batch.locator('.item-name small')).toContainText('Cluster B');
  const toggle = () => batch.press('Enter');
  const clock = batch.locator('time');
  const right = (await clock.boundingBox())!;
  await batch.focus();
  await toggle();
  await expect(list.locator('details[open] .event-row').first()).toBeVisible();
  const columns = await list.evaluate((ul) => {
    const rows = Array.from(ul.querySelectorAll('.event-row'));
    // The tasks of an open batch are set in; the rows of the list itself share their edges.
    const own = rows.filter((row) => row.closest('ul') === ul);
    const edges = (key: string, edge: 'left' | 'right') =>
      own.flatMap((row) => row.querySelector(key)?.getBoundingClientRect()[edge] ?? []);
    return {
      overflow: rows.some((r) => r.scrollWidth > r.clientWidth + 1),
      titles: edges('.item-name strong', 'left'),
      clocks: edges('.item-end', 'right'),
      states: edges('.item-what', 'left'),
    };
  });
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  expect(columns.overflow).toBe(false);
  expect(spread(columns.titles)).toBeLessThan(1);
  expect(spread(columns.clocks)).toBeLessThan(1);
  expect(spread(columns.states)).toBeLessThan(1);
  await expect(batch.locator('.item-end')).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(batch).toBeFocused();
  await toggle();
  await expect(list.locator('details[open]')).toHaveCount(0);
  const closed = (await clock.boundingBox())!;
  expect(closed.x + closed.width).toBeCloseTo(right.x + right.width, 0);
});
