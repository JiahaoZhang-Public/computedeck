import { demoNow, expect, ready, test } from './fixtures';

test('healthy queue: inspecting a pending job preserves the selected cluster', async ({ page }) => {
  await page.goto('/?demo=true#/jobs?group=example%3Acluster-b&state=pending');
  await ready(page);
  const row = page.locator('main [data-detail-id="example:cluster-b:48215"]');
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator('#detail-title')).toHaveText('rl-agent / rollout');
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail-title')).toHaveCount(0);
  await expect(page).toHaveURL(/group=example%3Acluster-b&state=pending$/);
  await expect(row).toBeVisible();
});

test('partial collection: a stale login opens its diagnosis from Overview', async ({ page }) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  const stale = page.locator('.attention-open').filter({ hasText: 'carol' });
  await expect(stale).toBeInViewport();
  await stale.click();
  await expect(page.locator('#modal-title')).toBeVisible();
  await expect(page).toHaveURL(/source=example%3Acluster-a-carol/);
});

test('service interruption leaves the job and query open through retry', async ({ page }) => {
  await page.goto('/?demo=true#/jobs?q=ablation&job=example%3Acluster-a%3A48214');
  await ready(page);
  const title = page.locator('#detail-title');
  await expect(title).toHaveText('llm-sft / ablation');
  const url = page.url();
  await page.route('**/api/**', (route) => route.abort('connectionfailed'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const alert = page.locator('.banner[role=alert]');
  await expect(alert).toHaveCount(1);
  await expect(title).toHaveText('llm-sft / ablation');
  await page.unroute('**/api/**');
  // Advance past the 250 ms focus debounce while preserving the example clock.
  await page.clock.setFixedTime(new Date(Date.parse(demoNow) + 1000));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(alert).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(title).toHaveText('llm-sft / ablation');
});

test('crowded queue: a grouped failure leads to the scheduler record', async ({ page }) => {
  await page.goto('/?demo=true#/jobs?state=failed');
  await ready(page);
  const batch = page.locator('.fold-row').filter({ hasText: 'train-sweep' });
  await expect(batch).toContainText('59');
  await batch.click();
  const items = page.locator('.fold-member[data-detail-key="failure"]');
  await expect(items).toHaveCount(59);
  await items.first().click();
  await expect(page.locator('#detail-title')).toHaveText('train-sweep');
  await expect(page.locator('.failure-explanation')).toBeVisible();
});
