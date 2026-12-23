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
  await expect(page.locator('h1')).toHaveText(locale === 'zh-CN' ? '作业' : 'Jobs');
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
  await expect(page.locator('main tr.clickable').first()).toBeFocused();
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

test('a tablet keeps every page one press away, named, beside the content', async ({ page }) => {
  const height = 800;
  await page.setViewportSize({ width: 744, height });
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await expect(page.locator('.tabbar')).toBeHidden();
  await expect(page.locator('.sidebar-toggle')).toHaveCount(0);
  const links = page.locator('.sidebar a.nav-item');
  expect(await links.count()).toBeGreaterThan(9);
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
