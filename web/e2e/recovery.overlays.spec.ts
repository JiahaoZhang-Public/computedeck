import { demoNow, expect, ready, test } from './fixtures';

test('a service retry does not clear the missing source or lose the last job', async ({
  page,
  locale,
}) => {
  const zh = locale === 'zh-CN';
  await page.goto('/?demo=true&remote=1#/overview?source=example%3Acluster-a-carol');
  await ready(page);
  const path = page.locator('.source-diagnosis .collection-path');
  await expect(path).toContainText('Cluster A');
  await expect(path).toContainText('→');
  await page.locator('.source-diagnosis a').filter({ hasText: 'text-encoder / eval' }).click();
  await expect(page.locator('#detail-title')).toHaveText('text-encoder / eval');
  await expect(page.locator('.drawer-title .status')).toHaveText(zh ? '最后已知' : 'last known');
  await page.route('**/api/**', (route) => route.abort('connectionfailed'));
  await page.clock.setFixedTime(new Date(Date.parse(demoNow) + 1000));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const fault = page.locator('.drawer .callout[role=status]');
  await expect(fault).toContainText(zh ? '服务暂时不可达' : 'Service unreachable');
  await page.unroute('**/api/**');
  await fault.getByRole('button').click();
  await expect(fault).toHaveCount(0);
  await expect(page.locator('.drawer-title .status')).toHaveText(zh ? '最后已知' : 'last known');
  await page
    .getByRole('button', { name: zh ? '检查连接' : 'Check connection', exact: true })
    .click();
  await expect(page.locator('.source-diagnosis #modal-title')).toContainText('Cluster A');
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
      body.jobs.find((job: { id: string }) => job.id === 'example:cluster-a:48214').time_limit =
        '1-02:30:00';
    await route.fulfill({ response, json: body });
  });
  await page.goto('/?demo=true#/jobs?state=pending&job=example%3Acluster-a%3A48214');
  await ready(page);
  await page.locator('.drawer-actions a[href^="#/plan"]').click();
  await expect(page.locator('.plan-form input').last()).toHaveValue('26.5');
  await expect(page.locator('.plan-origin')).toContainText('1-02:30:00');
  // A request that came from a job is one line until it is asked to change.
  await expect(page.locator('.plan-form')).toBeHidden();
  await page.locator('.plan-from span button').click();
  await page.locator('.plan-form input').last().fill('12');
  await page.reload();
  await ready(page);
  await expect(page.locator('.plan-form input').last()).toHaveValue('12');
  await expect(page.locator('.plan-origin')).not.toContainText('1-02:30:00');
  await page.getByRole('link', { name: zh ? '查看原作业' : 'View original job' }).click();
  await expect(page.locator('#detail-title')).toHaveText('llm-sft / ablation');
});

test('a health check opened from a focused job search returns to the pill', async ({ page }) => {
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  const search = page.locator('main input[type=search], main .search input').first();
  const pill = page.locator('.health-pill');
  // On a phone the search waits behind the filter button.
  const filters = page.locator('.filter-toggle');
  if (await filters.isVisible()) await filters.click();
  await search.focus();
  await expect(search).toBeFocused();
  await pill.click();
  await expect(page.locator('#health-title')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pill).toBeFocused();
});
