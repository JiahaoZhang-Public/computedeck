// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale, t } from './i18n';
import { HelpPage, TERMS } from './pages/Help';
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

it('has a card a topic, what a newcomer changes first and the facts last', () => {
  const element = page({ polling: true, ssh_installed: true });
  const panels = [...element.querySelectorAll('.settings > .panel')];
  expect(panels.map((panel) => panel.querySelector('h2')?.textContent)).toEqual([
    t('settings.appearance'),
    t('settings.data'),
    t('settings.idle'),
    t('settings.about'),
  ]);
  // Theme and language lead; every control keeps its id.
  expect([...panels[0].querySelectorAll('select, input')].map((field) => field.id)).toEqual([
    'appearance-theme',
    'settings-language',
    'appearance-density',
    'appearance-clock',
    'appearance-shortcuts',
  ]);
  // The example-data switch comes first among the data.
  expect(panels[1].querySelector('button, input, select, a')!.id).toBe('settings-demo');
});

it.each(['en', 'zh-CN'] as const)(
  'asks for each idle number in a row of its own in %s',
  (locale) => {
    setLocale(locale);
    const element = page(null);
    const inputs = [...element.querySelectorAll<HTMLInputElement>('.setting-number input')];
    expect(inputs.map((input) => [input.id, input.value])).toEqual([
      ['low-use-threshold', '10'],
      ['low-use-window', '60'],
    ]);
    // Its visible words name each field.
    expect(
      inputs.map((input) => element.querySelector(`label[for="${input.id}"]`)!.textContent),
    ).toEqual([t('lowUse.threshold'), t('lowUse.window')]);
  },
);

it('says what the words mean on a page of its own, each word with its meaning', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<HelpPage ctx={{ remote: false }} />);
  // First what the empty start page promised, which is gone once something is connected.
  expect([...host.querySelectorAll('h2')].map((title) => title.textContent)).toEqual([
    t('help.does'),
    t('help.words'),
    t('help.more'),
  ]);
  expect(host.querySelector('.list')!.textContent).toContain(t('setup.reads'));
  const rows = host.querySelectorAll('.setting-row');
  expect(rows).toHaveLength(TERMS.length);
  expect([...rows].every((row) => row.querySelector('small')!.textContent)).toBe(true);
});

it('says which version is running and links the change log', () => {
  const element = page({ database_path: '/srv/example/computedeck.sqlite' });
  // A release candidate is said in plain words.
  expect(service(element)[t('settings.version')]).toMatch(/^\d+\.\d+\.\d+(, preview \d+)?$/);
  expect(service(element)[t('settings.service.database')]).toBe('/srv/example/computedeck.sqlite');
  expect(
    [...element.querySelectorAll('a.link')].map((link) => link.getAttribute('href')),
  ).toContain('#/activity?type=changes&range=30d');
});

it.each([
  ['en', 'Off · only when you press Refresh', 'SSH aliases in ~/.ssh/config', 'Not added', 'Added'],
  ['zh-CN', '关闭 · 仅在点“刷新”时', '~/.ssh/config 中的 SSH 别名', '未添加', '已添加'],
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
      [polling]: t('settings.service.pollingOn'),
      [include]: yes,
    });
    // Before the service answers, nothing is claimed either way.
    expect(service(page(null))).toMatchObject({ [polling]: '—', [include]: '—' });
  },
);

it('labels the SSH and backup rows by what they act on', () => {
  const rows = [...page(null).querySelectorAll('.setting-row')].filter((row) =>
    row.querySelector('button.button'),
  );
  expect(
    rows.map((row) => [
      row.querySelector('span')!.textContent,
      row.querySelector('button')!.textContent,
    ]),
  ).toEqual([
    ['SSH aliases for your machines', t('settings.ssh.preview')],
    ['Backup of connections and history', t('settings.backup.now')],
  ]);
});

it('says beside a button it cannot use why it cannot', () => {
  const ctx = {
    data: serverDemo(),
    demo: true,
    webPlugins: [],
    health: null,
    locale: 'en',
  } as unknown as Ctx;
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(<SettingsPage ctx={ctx} />);
  for (const control of element.querySelectorAll('button:disabled, input:disabled'))
    expect(control.closest('.panel')!.textContent).toContain(t('settings.exampleOff'));
});
