// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale, t } from './i18n';
import { SettingsPage } from './pages/Settings';
import type { Ctx } from './pages/shared';
import { serverDemo } from './test-server';
import type { Health } from './types';

vi.mock('./api', () => ({ api: vi.fn() }));
afterEach(() => setLocale('en'));

function page(health: Partial<Health> | null) {
  const ctx = {
    data: serverDemo(),
    demo: false,
    remote: false,
    busy: false,
    health,
    locale: 'en',
    webPlugins: [],
    serverName: 'Example server',
  } as unknown as Ctx;
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(<SettingsPage ctx={ctx} />);
  return element;
}
/** The Service block as label → value. */
const service = (element: Element) =>
  Object.fromEntries(
    [...element.querySelectorAll('dl.kv > div')].map((row) => [
      row.querySelector('dt')!.textContent,
      row.querySelector('dd')!.textContent,
    ]),
  );

it('opens with appearance, then thresholds, tools and the service', () => {
  const element = page({ polling: true, ssh_installed: true });
  const panels = [...element.querySelectorAll('.settings > .panel')];
  expect(panels.map((panel) => panel.querySelector('h2')?.textContent)).toEqual([
    t('settings.appearance'),
    t('lowUse.title'),
    undefined,
    t('settings.service'),
  ]);
  // Theme and language lead; every control keeps its id.
  expect([...panels[0].querySelectorAll('select, input')].map((field) => field.id)).toEqual([
    'appearance-theme',
    'settings-language',
    'appearance-density',
    'appearance-clock',
    'appearance-shortcuts',
    'settings-demo',
  ]);
});

it.each([
  ['en', 'Off · collects only on Refresh', 'SSH aliases in ~/.ssh/config', 'Not added', 'Added'],
  ['zh-CN', '未启用 · 仅在点击“刷新”时采集', '~/.ssh/config 中的 SSH 别名', '未添加', '已添加'],
] as const)(
  'words the service state so it explains itself in %s',
  (locale, off, include, no, yes) => {
    setLocale(locale);
    const polling = t('settings.service.polling');
    expect(service(page({ polling: false, ssh_installed: false }))).toMatchObject({
      [polling]: off,
      [include]: no,
    });
    expect(service(page({ polling: true, ssh_installed: true }))).toMatchObject({
      [polling]: t('common.on'),
      [include]: yes,
    });
    // Before the service answers, nothing is claimed either way.
    expect(service(page(null))).toMatchObject({ [polling]: '—', [include]: '—' });
  },
);

it('labels the SSH and backup rows by what they act on', () => {
  const rows = [...page(null).querySelectorAll('.setting-row')].filter((row) =>
    row.querySelector('button.button:not(.small)'),
  );
  expect(
    rows.map((row) => [
      row.querySelector('span')!.textContent,
      row.querySelector('button')!.textContent,
    ]),
  ).toEqual([
    ['SSH aliases for your machines', t('settings.ssh.preview')],
    ['Backup of sources and history', t('settings.backup.now')],
  ]);
});
