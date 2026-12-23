import { expect, ready, test } from './fixtures';

test('read-only viewer reloads observations and saves views without writes', async ({
  page,
  locale,
}) => {
  const zh = locale === 'zh-CN';
  const writes: string[] = [];
  let dashboards = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.pathname !== '/api/dashboard') return route.fallback();
    expect(url.searchParams.get('demo')).toBe('false');
    dashboards++;
    // Keep the real client mode, but supply only the isolated service's examples.
    url.searchParams.set('demo', 'true');
    const response = await route.fetch({ url: url.href });
    return route.fulfill({ response });
  });
  const viewer = '/?remote=1&readonly=1#/';
  await page.goto(viewer + 'overview');
  await ready(page);
  await expect(page.locator('.example-mode:visible')).toHaveText(zh ? '只读' : 'Read-only');
  await expect(page.locator('.attention-dismiss')).toHaveCount(0);
  // A phone has the same links in a sheet from the bottom.
  const drawer = await page.locator('.tabbar button').isVisible();
  if (drawer) await page.locator('.tabbar button').click();
  const sidebar = page.locator(drawer ? 'dialog.more-sheet' : '.sidebar');
  const host = sidebar.getByText('Example server', { exact: true });
  await expect(host).toBeVisible();
  expect(await host.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (drawer) await sidebar.getByRole('link', { name: zh ? /总览/ : /Overview/ }).click();
  const count = dashboards;
  await page
    .getByTitle(
      zh ? '重新读取最新数据，不触发采集' : 'Read the latest snapshot without starting collection',
    )
    .click();
  await expect.poll(() => dashboards).toBeGreaterThan(count);
  await ready(page);
  await page.locator('.attention-open').filter({ hasText: 'carol' }).click();
  await expect(page.locator('.collection-path')).toContainText('Cluster A');
  await expect(page.locator('.source-diagnosis .drawer-actions')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Closing a panel goes back in history. Let that navigation finish before changing pages.
  await expect(page).toHaveURL(/#\/overview$/);
  await expect(page.locator('.collection-path')).toHaveCount(0);
  await page.goto(viewer + 'jobs?q=llm-sft');
  await ready(page);
  await expect(page.locator('main .jobs-table')).toContainText('llm-sft');
  await page.getByRole('button', { name: zh ? '保存视图' : 'Save view' }).click();
  await page.locator('#view-name').fill('Local only');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: zh ? '保存' : 'Save', exact: true })
    .click();
  await expect(page).toHaveURL(/view=Local\+only/);
  await page.reload();
  await ready(page);
  await expect(page.locator('main .jobs-table')).toContainText('llm-sft');
  await page.goto(viewer + 'toolbox');
  await ready(page);
  const switches = page.locator('main [role=switch]');
  await expect(switches.first()).toBeVisible();
  for (const toggle of await switches.all()) await expect(toggle).toBeDisabled();
  expect(writes).toEqual([]);
});
