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

test('partial collection: a silent login opens its diagnosis from Overview', async ({ page }) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  // One the reader has hidden stays named, and opens as well.
  await page.locator('.attention-muted summary').click();
  await page.locator('.attention-muted .attention-open').filter({ hasText: 'carol' }).click();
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
  const batch = page.locator('main [data-detail-key="array"]').filter({ hasText: 'train-sweep' });
  await expect(batch).toContainText('59');
  await batch.click();
  // The panel leads with the error itself, and with its line in the log.
  await expect(page.locator('#detail-title')).toContainText('train-sweep');
  await expect(page.locator('.pane-answer.red')).toContainText('KeyError');
  await expect(page.locator('.drawer .job-log')).toContainText('KeyError');
  const tasks = page.locator('.drawer .job-tasks details').filter({ hasText: '59' });
  await tasks.locator('summary').click();
  await tasks.locator('.item-open').first().click();
  // The title tells the tasks of an array apart.
  await expect(page.locator('#detail-title')).toHaveText(/^train-sweep \[\d+\]$/);
  await expect(page.locator('.pane-answer.red')).toBeVisible();
});

test('Overview leads with free GPUs, then failures, and opens the queue', async ({ page }) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await expect(page.locator('.free-card .answer')).toBeInViewport();
  const jobs = page.locator('.home-jobs');
  await expect(jobs.locator('.item-open').first()).toContainText('train-sweep');
  await jobs.locator('a[href="#/jobs?state=pending"]').click();
  await expect(page).toHaveURL(/#\/jobs\?state=pending/);
  await expect(page.locator('[data-detail-id="example:cluster-a:48214"]')).toBeVisible();
});

test('search reaches the pages that the menu leaves out', async ({ page, locale }) => {
  await page.goto('/?demo=true#/overview');
  await ready(page);
  const zh = locale === 'zh-CN';
  for (const [name, view] of [
    [zh ? '提醒' : 'Notifications', 'notify'],
    [zh ? '留言板' : 'Message board', 'chat'],
    [zh ? '历史' : 'History', 'activity'],
  ]) {
    await page.keyboard.press('Control+k');
    await page.locator('.palette input').fill(name);
    await expect(page.locator('.palette [role=option]').first()).toContainText(name);
    await page.keyboard.press('Enter');
    await ready(page);
    await expect(page.locator(`main.page-${view}`)).toBeVisible();
  }
});
