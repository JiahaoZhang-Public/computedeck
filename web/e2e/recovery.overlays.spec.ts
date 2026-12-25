import { demoNow, expect, ready, test } from './fixtures';

test('a service retry does not clear the missing source or lose the last job', async ({
  page,
  locale,
}) => {
  const zh = locale === 'zh-CN';
  await page.goto('/?demo=true&remote=1#/overview?source=example%3Acluster-a-carol');
  await ready(page);
  const panel = page.locator('.connection-panel');
  await expect(panel.locator('.connection-answer')).toContainText('Cluster A');
  await panel.locator('a').filter({ hasText: 'text-encoder / eval' }).click();
  await expect(page.locator('#detail-title')).toHaveText('text-encoder / eval');
  // The panel says whose data is missing, before and after the service itself was away.
  const stale = page.locator('.job-stale');
  await expect(stale).toContainText('Cluster A · carol');
  await page.route('**/api/**', (route) => route.abort('connectionfailed'));
  await page.clock.setFixedTime(new Date(Date.parse(demoNow) + 1000));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const fault = page.locator('.drawer .callout[role=status]');
  await expect(fault).toContainText(zh ? '暂时连不上服务' : 'Service unreachable');
  await page.unroute('**/api/**');
  await fault.getByRole('button').click();
  await expect(fault).toHaveCount(0);
  await expect(stale).toContainText('Cluster A · carol');
  await stale.getByRole('button').click();
  await expect(panel).toBeVisible();
  await expect(page.locator('#modal-title')).toHaveText('Cluster A · carol');
});

test('comparison keeps the observed time limit and returns to the requested job', async ({
  page,
  locale,
}) => {
  const zh = locale === 'zh-CN';
  await page.route('**/api/dashboard?*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (!body.unchanged)
      body.jobs.find((job: { id: string }) => job.id === 'example:cluster-b:48215').time_limit =
        '1-02:30:00';
    await route.fulfill({ response, json: body });
  });
  await page.goto('/?demo=true#/jobs?state=pending&job=example%3Acluster-b%3A48215');
  await ready(page);
  await page.locator('.drawer-actions a[href^="#/plan"]').click();
  await expect(page.locator('.plan-form input').last()).toHaveValue('26.5');
  await page.locator('.plan-form input').last().fill('12');
  await page.reload();
  await ready(page);
  await expect(page.locator('.plan-form input').last()).toHaveValue('12');
  await page.getByRole('link', { name: zh ? '查看任务' : 'View job' }).click();
  await expect(page.locator('#detail-title')).toHaveText('rl-agent / rollout');
});

test('a health check opened from a focused job search returns to the pill', async ({ page }) => {
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  const search = page.locator('main input[type=search], main .search input').first();
  const pill = page.locator('.health-pill');
  await search.focus();
  await expect(search).toBeFocused();
  await pill.click();
  await expect(page.locator('#health-title')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pill).toBeFocused();
});
