import AxeBuilder from '@axe-core/playwright';
import { checkLayout } from './checks';
import { expect, jobsMenu, ready, test, wcagTags } from './fixtures';

test('save, pin, reopen and remove a filtered experiment', async ({ page, locale }) => {
  const zh = locale === 'zh-CN';
  await page.goto('/?demo=true#/jobs?q=llm-sft&group=example%3Acluster-a');
  await ready(page);
  await jobsMenu(page, zh ? '保存视图' : 'Save view');
  const editor = page.getByRole('dialog');
  await expect(editor.locator('#view-name')).toBeFocused();
  // Save stays pressable and points at what is missing.
  await editor.locator('button.primary').click();
  await expect(editor).toBeVisible();
  await expect(editor.locator('#view-name:invalid')).toBeFocused();
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).include('dialog').analyze()).violations,
  ).toEqual([]);
  await editor.locator('#view-name').fill('Training & validation');
  await expect(editor.locator('.view-members')).toContainText('llm-sft / ablation');
  await expect(editor.locator('.view-members')).not.toContainText('train-sweep');
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  // A view's links name it by what a rename keeps.
  await expect(page).toHaveURL(/view=[a-z0-9]+(&|$)/);
  const saved = /view=([a-z0-9]+)/.exec(page.url())![1];
  await page.reload();
  await ready(page);
  await expect(page.locator('main .job-rows .item-open')).toHaveCount(3);
  await page.goto('/?demo=true#/overview');
  await ready(page);
  const pins = page.locator('.pinned-views');
  await expect(pins).toContainText('Training & validation');
  expect(await checkLayout(page)).toEqual([]);
  expect(
    (await new AxeBuilder({ page }).withTags(wcagTags).include('.pinned-views').analyze())
      .violations,
  ).toEqual([]);
  await pins.locator('a[href*="state=failed"]').click();
  const failure = page.locator('main [data-detail-key="failure"]');
  await expect(failure).toHaveCount(1);
  await failure.click();
  await expect(page.locator('#detail-title')).toHaveText('llm-sft / long context');
  const original = page.url();
  await page.locator('.drawer-actions a[href^="#/plan"]').click();
  await expect(page.locator('.plan-from')).toBeVisible();
  await page.reload();
  await ready(page);
  await page.locator('.plan-from a').click();
  await expect(page).toHaveURL(original);
  await expect(page.locator('#detail-title')).toHaveText('llm-sft / long context');
  await page.keyboard.press('Escape');
  await jobsMenu(page, zh ? '编辑视图' : 'Edit view');
  await editor.locator('#view-name').fill('My experiment');
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`view=${saved}(&|$)`));
  await expect(page.locator('main')).toContainText('My experiment');
  await jobsMenu(page, zh ? '编辑视图' : 'Edit view');
  await editor.getByRole('button', { name: zh ? '移除' : 'Remove', exact: true }).click();
  await page
    .locator('dialog.confirm-dialog')
    .getByRole('button', { name: zh ? '移除' : 'Remove', exact: true })
    .click();
  await expect(page).toHaveURL(/#\/jobs$/);
  await expect(
    page.locator('select[aria-label="' + (zh ? '已保存的视图' : 'Saved views') + '"]'),
  ).toHaveCount(0);
});

test('prefix views are scoped to one login and can be changed to an explicit selection', async ({
  page,
  locale,
}) => {
  const zh = locale === 'zh-CN';
  await page.goto('/?demo=true#/jobs');
  await ready(page);
  await jobsMenu(page, zh ? '保存视图' : 'Save view');
  const editor = page.getByRole('dialog');
  // The 60 tasks of one run are one entry.
  const members = editor.locator('.view-members strong');
  await expect(members.filter({ hasText: 'train-sweep' })).toHaveCount(1);
  await editor.locator('#view-name').fill('Sweep');
  await editor.locator('select').first().selectOption('prefix');
  await editor.locator('select').last().selectOption('example:cluster-a-alice');
  await editor
    .getByRole('textbox', { name: zh ? '任务名前缀' : 'Job name prefix' })
    .fill('vision /');
  await expect(editor.locator('.view-members')).toContainText('vision / parameter sweep');
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  // Only what begins with the prefix: a failed run, and an array in one row for all its tasks.
  const listed = page.locator('main .job-rows .item-open');
  await expect(listed).toHaveCount(2);
  await expect(listed.filter({ hasText: 'vision / parameter sweep' })).toHaveCount(1);
  await jobsMenu(page, zh ? '编辑视图' : 'Edit view');
  await editor.locator('select').first().selectOption('selection');
  // Chosen one by one, tasks are listed each, fifty at a time.
  await expect(members).toHaveCount(50);
  await editor.getByRole('button', { name: zh ? /^再显示/ : /^Show \d+ more/ }).click();
  expect(await members.count()).toBeGreaterThan(50);
  for (const name of ['rl-agent / rollout', 'llm-sft / ablation']) {
    await editor
      .locator('.view-members label')
      .filter({ hasText: name })
      .getByRole('checkbox')
      .check();
  }
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  await expect(page.locator('main [data-detail-key="job"]')).toHaveCount(2);
  await expect(page.locator('main [data-detail-key="array"]')).toHaveCount(0);
  // A disabled login should leave the other member visible without claiming a complete total.
  await page.route('**/api/dashboard?*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (!body.unchanged) {
      const login = 'example:cluster-b-alice';
      body.sources.find((source: { id: string }) => source.id === login).enabled = false;
      body.jobs = body.jobs.filter((job: { source_id: string }) => job.source_id !== login);
    }
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await ready(page);
  await expect(listed).toHaveCount(1);
  await expect(page.locator('main .panel-note[role=status]')).toContainText(
    zh ? '已暂停或已移除' : 'paused or removed',
  );
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await expect(page.locator('.pinned-views a[href*="state=pending"]')).toContainText('1');
  await expect(page.locator('.pinned-views')).toContainText(
    zh ? '已看不到 · 1' : 'No longer seen · 1',
  );
  await page.unroute('**/api/dashboard?*');
  await page.goto('/?demo=true#/jobs?view=Elsewhere');
  await ready(page);
  await expect(
    page.getByText(
      zh
        ? '此视图已删除，或保存在另一个浏览器里。'
        : 'This view was removed, or is saved in another browser.',
    ),
  ).toBeVisible();
});
