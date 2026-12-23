import AxeBuilder from '@axe-core/playwright';
import { checkLayout } from './checks';
import { expect, ready, test, wcagTags } from './fixtures';

test('save, pin, reopen and remove a filtered experiment', async ({ page, locale }) => {
  const zh = locale === 'zh-CN';
  await page.goto('/?demo=true#/jobs?q=llm-sft&group=example%3Acluster-a');
  await ready(page);
  await page.getByRole('button', { name: zh ? '保存视图' : 'Save view' }).click();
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
  await expect(page).toHaveURL(/view=Training\+%26\+validation/);
  await page.reload();
  await ready(page);
  await expect(page.locator('main .jobs-table tbody tr')).toHaveCount(2);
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
  await page.getByRole('button', { name: zh ? '编辑视图' : 'Edit view' }).click();
  await editor.locator('#view-name').fill('My experiment');
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  await expect(page).toHaveURL(/view=My\+experiment/);
  await page.getByRole('button', { name: zh ? '编辑视图' : 'Edit view' }).click();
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
  await page.getByRole('button', { name: zh ? '保存视图' : 'Save view' }).click();
  const editor = page.getByRole('dialog');
  const entries = editor.locator('.view-members strong');
  await expect(entries).toHaveCount(50);
  await editor.getByRole('button', { name: zh ? '显示全部' : 'Show all', exact: true }).click();
  expect(await entries.count()).toBeGreaterThan(50);
  await editor.locator('#view-name').fill('Sweep');
  await editor.locator('select').first().selectOption('prefix');
  await editor.locator('select').last().selectOption('example:cluster-a-alice');
  await editor
    .getByRole('textbox', { name: zh ? '作业名前缀' : 'Job name prefix' })
    .fill('vision /');
  await expect(editor.locator('.view-members')).toContainText('vision / parameter sweep');
  await editor.getByRole('button', { name: zh ? '保存' : 'Save', exact: true }).click();
  await expect(page.locator('main [data-detail-key="array"]')).toHaveCount(1);
  await expect(page.locator('main [data-detail-key="job"]')).toHaveCount(0);
  await page.getByRole('button', { name: zh ? '编辑视图' : 'Edit view' }).click();
  await editor.locator('select').first().selectOption('selection');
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
  await expect(page.locator('main .result-count')).toContainText('≥ 1');
  await expect(page.locator('main .panel-note[role=status]')).toContainText(
    zh ? '已停用或移除' : 'disabled or missing',
  );
  await page.goto('/?demo=true#/overview');
  await ready(page);
  await expect(page.locator('.pinned-views a[href*="state=pending"]')).toContainText('≥ 1');
  await expect(page.locator('.pinned-views')).toContainText(zh ? '未观测 · 1' : 'Not observed · 1');
  await page.unroute('**/api/dashboard?*');
  await page.goto('/?demo=false#/jobs?view=Sweep');
  await ready(page);
  await expect(
    page.getByText(zh ? '此设备上没有这个视图。' : 'This view is unavailable on this device.'),
  ).toBeVisible();
});
