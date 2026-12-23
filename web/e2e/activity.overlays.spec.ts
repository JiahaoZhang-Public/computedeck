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
  await page.goto('/?demo=true#/overview');
  await ready(page);
  const list = page.locator('main ul.activity').first();
  const batch = list.locator('summary.event-row').first();
  await expect(list.locator('.event-location').filter({ hasText: source })).toHaveCount(1);
  await expect(batch).toContainText('train-sweep');
  await expect(batch.locator('.event-location')).toHaveText('Cluster B');
  const toggle = () => batch.press('Enter');
  const clock = batch.locator('time');
  const right = (await clock.boundingBox())!;
  await batch.focus();
  await toggle();
  await expect(list.locator('details[open] .event-row').first()).toBeVisible();
  const columns = await list.evaluate((ul) => {
    const rows = Array.from(ul.querySelectorAll('.event-row'));
    const edges = (key: string, edge: 'left' | 'right') =>
      rows.map((row) => row.querySelector(key)!.getBoundingClientRect()[edge]);
    const width = ul.clientWidth;
    // The list turns compact by its own width.
    const compact = width <= 700;
    return {
      width,
      overflow: rows.some((r) => r.scrollWidth > r.clientWidth + 1),
      titles: Array.from(
        ul.querySelectorAll(
          ':scope > li > .event-row .event-name, :scope > li > details > summary .event-name',
        ),
        (el) => el.getBoundingClientRect().left,
      ),
      clocks: edges('time', 'right'),
      states: edges('.event-state', compact ? 'right' : 'left'),
      origins: edges('.event-location', 'left'),
      compact,
    };
  });
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  expect(columns.overflow).toBe(false);
  expect(spread(columns.titles)).toBeLessThan(1);
  expect(spread(columns.clocks)).toBeLessThan(1);
  expect(spread(columns.states)).toBeLessThan(1);
  expect(spread(columns.origins)).toBeLessThan(1);
  await expect(clock).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(batch).toBeFocused();
  await toggle();
  await expect(list.locator('details[open]')).toHaveCount(0);
  const closed = (await clock.boundingBox())!;
  expect(closed.x + closed.width).toBeCloseTo(right.x + right.width, 0);
});
