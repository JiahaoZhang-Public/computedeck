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
