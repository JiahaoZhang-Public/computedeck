// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SourceForm } from './forms';
import { ConnectionChecks } from './ConnectionChecks';
import { api } from './api';
import { driverInfo } from './drivers';
import { groupsOf } from './groups';
import { setLocale, t } from './i18n';
import { serverDemo } from './test-server';
import { statusTone } from './labels';
import type { Source } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(api).mockReset().mockResolvedValue([]);
  setLocale('en');
  history.replaceState(null, '', '#/sources');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('keeps an edited credential reference pending until a new collection finishes', async () => {
  const data = serverDemo();
  const source = {
    ...data.sources[0],
    credential: 'env:EXAMPLE_KEY',
    last_attempt: '2026-01-05T10:00:00Z',
  };
  const saved = vi.fn(async () => source);
  const close = vi.fn();
  const info = driverInfo([], source.driver);
  info.fields = [
    {
      key: 'credential',
      label: { en: 'Credential reference' },
      hint: {},
      placeholder: '',
      default: '',
      required: false,
      pattern: null,
      choices: null,
      identity: false,
    },
  ];
  const form = (current: Source) => (
    <SourceForm
      source={source}
      sources={[current]}
      groups={groupsOf(data)}
      drivers={[info]}
      where="this service"
      busy={false}
      onSubmit={saved}
      onCancel={close}
      onManual={vi.fn()}
      onDelete={vi.fn()}
    />
  );
  await act(async () => root.render(form(source)));
  const credential = container.querySelector<HTMLInputElement>('[name="field:credential"]')!;
  expect(credential.value).toBe('env:EXAMPLE_KEY');
  credential.value = 'file:~/example-new';
  await act(async () =>
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(saved).toHaveBeenCalledWith(
    expect.objectContaining({ credential: 'file:~/example-new' }),
    source.id,
  );
  expect(close).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledWith(
    `/sources/${encodeURIComponent(source.id)}/check`,
    {},
    'POST',
    expect.any(Object),
  );
  expect(container.textContent).toContain(t('source.check.savedPending'));
  expect(container.textContent).toContain(t('source.check.running'));
  expect(container.textContent).not.toContain(t('source.check.done'));
  await act(async () =>
    root.render(
      form({
        ...source,
        last_attempt: '2026-01-05T10:05:00Z',
        last_success: '2026-01-05T10:05:00Z',
        status: 'ready',
      }),
    ),
  );
  expect(container.textContent).toContain(t('source.check.done'));
  // After one that failed, the same step asks again and begins at its heading.
  await act(async () =>
    root.render(form({ ...source, last_attempt: '2026-01-05T10:10:00Z', status: 'error' })),
  );
  const again = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === t('find.again'),
  )!;
  again.focus();
  await act(async () => again.click());
  expect(api).toHaveBeenCalledWith('/refresh', { source_id: source.id });
  expect(container.textContent).toContain(t('source.check.running'));
  expect(container.contains(again)).toBe(false);
  expect(document.activeElement).toBe(container.querySelector('#modal-title'));
});

it('cancels a diagnostic request when its view closes', async () => {
  vi.mocked(api).mockImplementation(() => new Promise(() => {}));
  await act(async () => root.render(<ConnectionChecks sourceId="example" />));
  const signal = vi.mocked(api).mock.calls[0][3]!.signal;
  expect(signal.aborted).toBe(false);
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
});

it('does not label normal queued and starting jobs as warnings', () => {
  for (const state of ['PENDING', 'CONFIGURING', 'COMPLETING', 'syncing'])
    expect(statusTone(state)).toBe('gray');
  expect(statusTone('stale')).toBe('amber');
  expect(statusTone('FAILED')).toBe('red');
});

it.each(['en', 'zh-CN'] as const)(
  'a cold saved-source step 3 in %s checks again by itself',
  async (locale) => {
    setLocale(locale);
    const data = serverDemo();
    const source = data.sources[0];
    vi.mocked(api).mockImplementation(() => new Promise(() => {}));
    history.replaceState(null, '', `#/sources?edit=${encodeURIComponent(source.id)}&step=3`);
    await act(async () =>
      root.render(
        <SourceForm
          source={source}
          sources={data.sources}
          groups={groupsOf(data)}
          drivers={[]}
          where="this service"
          busy={false}
          onSubmit={vi.fn()}
          onDelete={vi.fn()}
          onCancel={vi.fn()}
          onManual={vi.fn()}
        />,
      ),
    );
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/sources/${encodeURIComponent(source.id)}/check`,
      {},
      'POST',
      expect.any(Object),
    );
    // Nothing was saved just now, and nothing is done while the check runs.
    expect(container.textContent).not.toContain(t('source.check.savedPending'));
    expect(container.textContent).toContain(t('source.check.running'));
    const footer = [...container.querySelectorAll('.modal-footer button')];
    expect(footer.map((button) => button.textContent)).toEqual([t('common.close')]);
    expect(footer[0].className).toBe('button');
  },
);
