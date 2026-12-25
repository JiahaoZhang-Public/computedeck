import AxeBuilder from '@axe-core/playwright';
import { wcagTags, test, expect, ready } from './fixtures';

test('command palette: opens from the keyboard, passes axe and opens what is chosen', async ({
  page,
  locale,
}) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await page.keyboard.press('Control+k');
  const field = page.locator('.palette input');
  await expect(field).toBeFocused();
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).include('.palette').analyze()).violations,
  ).toEqual([]);
  // The id of an example job finds it in either language.
  await field.fill('48214');
  await expect(page.locator('.palette [role="option"]')).toHaveCount(1);
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).include('.palette').analyze()).violations,
  ).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.locator('.palette')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/jobs\?/);
  await expect(page.locator('#detail-title')).toBeVisible();
  await expect(page.locator('h1')).toHaveText(locale === 'zh-CN' ? '任务' : 'Jobs');
});

test('command palette: a state and a request lead where people mean', async ({ page }) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await page.keyboard.press('Control+k');
  await page.locator('.palette input').fill('failed');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/jobs\?state=failed$/);
  await ready(page);
  await page.keyboard.press('Control+k');
  await page.locator('.palette input').fill('4 h100');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/plan\?gpus=4&model=H100$/);
});

test('command palette: a narrow window closes it with Cancel or Back', async ({ page }) => {
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  const cancel = page.locator('.palette-cancel');
  const narrow = page.viewportSize()!.width < 600;
  await page.locator('.palette-trigger').click();
  await expect(page.locator('.palette input')).toBeFocused();
  // Where there may be no Escape key, the way out is on the screen.
  await expect(cancel).toBeVisible({ visible: narrow });
  if (narrow) await cancel.click();
  else await page.keyboard.press('Escape');
  await expect(page.locator('.palette')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/jobs$/);

  await page.evaluate(() => {
    location.hash = '#/activity';
  });
  await ready(page);
  await page.locator('.palette-trigger').click();
  await expect(page.locator('.palette input')).toBeFocused();
  await page.goBack();
  await expect(page.locator('.palette')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/jobs$/);
});

test('keyboard: G then a letter moves to the page and its heading, ? lists the shortcuts', async ({
  page,
}) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(page).toHaveURL(/#\/sources$/);
  await ready(page);
  await expect(page.locator('.topbar h1')).toBeFocused();
  // J and K step through rows that open a dialog, as they do through rows that open a pane.
  await page.keyboard.press('j');
  await expect(page.locator('main [data-detail-key][tabindex]').first()).toBeFocused();
  await page.keyboard.press('?');
  const sheet = page.locator('dialog.shortcuts');
  await expect(sheet).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).include('dialog.shortcuts').analyze())
      .violations,
  ).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('a tablet keeps the whole menu, named, beside the content', async ({ page }) => {
  const height = 800;
  await page.setViewportSize({ width: 744, height });
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await expect(page.locator('.tabbar')).toBeHidden();
  await expect(page.locator('.sidebar-toggle')).toHaveCount(0);
  const links = page.locator('.sidebar a.nav-item');
  expect(await links.count()).toBeGreaterThan(6);
  for (const link of await links.all()) {
    const box = (await link.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    // The name is on the screen, whole, not only in a tooltip.
    const name = link.locator('span').first();
    await expect(name).toBeVisible();
    expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  await links.nth(1).click();
  await expect(page).toHaveURL(/#\/jobs$/);
  const rail = (await page.locator('.sidebar').boundingBox())!;
  const content = (await page.locator('main').boundingBox())!;
  expect(content.x).toBeGreaterThanOrEqual(rail.x + rail.width);
});

test('a narrow phone reads names whole: the chosen cluster, a panel, a queue', async ({ page }) => {
  test.skip(page.viewportSize()!.width > 600, 'a phone’s layout');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/?demo=true#/jobs?group=example%3Acluster-b');
  await ready(page);
  // The list is as wide as its longest name needs, the arrow included.
  const list = page.locator('.jobs-find select');
  expect(
    await list.evaluate((node: HTMLSelectElement) => {
      const free = node.cloneNode(true) as HTMLSelectElement;
      free.style.cssText = 'position:absolute;width:max-content;max-width:none';
      node.after(free);
      const needs = free.offsetWidth;
      free.remove();
      return node.offsetWidth - needs;
    }),
  ).toBeGreaterThanOrEqual(0);

  await page.goto('/?demo=true#/jobs?array=example%3Acluster-a%3A48300');
  const title = page.locator('#detail-title');
  await expect(title).toBeVisible();
  const lines = await title.evaluate(
    (node) => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight),
  );
  expect(lines).toBeLessThan(1.5);

  await page.goto('/?demo=true#/plan?gpus=1&hours=5');
  await page.locator('.plan-queues-all > summary').first().click();
  const row = page.locator('.plan-queues tbody tr').first();
  const tops = await row
    .locator('td[data-label]')
    .evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().top)));
  expect(tops).toHaveLength(3);
  expect(new Set(tops).size).toBe(1);
});

test('Help is a page of its own, one press away', async ({ page, viewport }) => {
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  if (viewport!.width < 744) await page.locator('.tabbar button').click();
  await page.locator('a[href="#/help"]:visible').first().click();
  await expect(page.locator('main h2').first()).toBeInViewport();
  await expect(page.locator('main .setting-row').first()).toBeVisible();
});

test('a row opens in a tab of its own with ⌘ or Ctrl', async ({ page }) => {
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  const row = page.locator('main [data-detail-key="job"]').first();
  const [tab] = await Promise.all([
    page.context().waitForEvent('page'),
    row.click({ modifiers: ['ControlOrMeta'] }),
  ]);
  await expect(tab).toHaveURL(/#\/jobs\?job=/);
  await expect(tab.locator('#detail-title')).toBeVisible();
  await expect(page).toHaveURL(/#\/jobs$/);
  await tab.close();
});
