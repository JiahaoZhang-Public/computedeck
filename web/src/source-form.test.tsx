// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InstanceForm, SourceForm } from './forms';
import type { SourcePreset } from './forms';
import { api } from './api';
import { driverInfo } from './drivers';
import { ApiError, setLocale, t } from './i18n';
import type { DriverField, DriverInfo, Instance } from './types';

vi.mock('./api', () => ({ api: vi.fn(), upload: vi.fn(), download: vi.fn() }));
const onSubmit = vi.fn();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(api).mockReset().mockResolvedValue([]);
  onSubmit.mockReset().mockResolvedValue({ id: 'cluster-a-alice' });
  setLocale('en');
  history.replaceState(null, '', '#/sources');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setLocale('en');
  vi.unstubAllGlobals();
});

const field = (key: string, patch: Partial<DriverField> = {}): DriverField => ({
  key,
  label: { en: key },
  hint: {},
  placeholder: '',
  default: '',
  required: true,
  pattern: null,
  choices: null,
  identity: false,
  ...patch,
});
// Mirror what the drivers serve from /api/drivers.
const SLURM: DriverInfo = {
  ...driverInfo([], 'slurm'),
  label: { en: 'Slurm cluster', 'zh-CN': 'Slurm 集群' },
  description: { en: 'Your jobs, nodes and QoS limits.', 'zh-CN': '你的作业、节点和 QoS 上限。' },
  fields: [
    field('username', { placeholder: 'alice', identity: true }),
    field('ssh_alias', { placeholder: 'cluster-a' }),
    field('partition', { required: false }),
  ],
  name_placeholder: 'Cluster A',
};
const RUNPOD: DriverInfo = {
  ...driverInfo([], 'runpod', 'cloud'),
  label: { en: 'RunPod' },
  description: { en: 'Instances and prices.' },
  fields: [field('credential', { default: 'env:RUNPOD_API_KEY' })],
  default_name: 'RunPod',
  beta: true,
};
const form = (preset: SourcePreset = {}) => (
  <SourceForm
    // Each driver's form is a fresh dialog, as in the app.
    key={preset.driver ?? 'type'}
    preset={preset}
    sources={[]}
    groups={[]}
    drivers={[SLURM, RUNPOD]}
    where="this computer"
    busy={false}
    onSubmit={onSubmit}
    onCancel={vi.fn()}
    onManual={vi.fn()}
    onDelete={vi.fn()}
  />
);
const input = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

it.each(['en', 'zh-CN'] as const)(
  'prints what each source type reads in its row in %s',
  async (locale) => {
    setLocale(locale);
    await act(async () => root.render(form()));
    const tiles = [...container.querySelectorAll('.choice')].map((tile) => ({
      name: tile.querySelector('strong')!.firstChild!.textContent,
      hint: tile.querySelector('strong + span')?.textContent,
      // A tooltip is invisible on touch and on keyboard focus.
      title: tile.getAttribute('title'),
    }));
    expect(tiles).toEqual([
      { name: SLURM.label[locale], hint: SLURM.description[locale], title: null },
      { name: 'RunPod', hint: 'Instances and prices.', title: null },
      { name: t('source.type.manual'), hint: t('source.type.manualHint'), title: null },
    ]);
    // The beta tag stays with the name, not in the description.
    expect(container.querySelectorAll('.choice strong .tag.beta')).toHaveLength(1);
  },
);

it('words placeholders as examples and keeps real defaults as values', async () => {
  await act(async () => root.render(form({ driver: 'slurm' })));
  expect(
    ['name', 'field:username', 'field:ssh_alias', 'field:partition'].map((name) => [
      input(name).placeholder,
      input(name).value,
    ]),
  ).toEqual([
    ['e.g. Cluster A', ''],
    ['e.g. alice', ''],
    ['e.g. cluster-a', ''],
    // No example to offer: nothing is printed in the field.
    ['', ''],
  ]);
  await act(async () => root.render(form({ driver: 'runpod' })));
  expect(input('name').value).toBe('RunPod');
  // A key is pasted; its usual variable is offered to those who keep it there.
  expect(input('field:credential').value).toBe('');
  const elsewhere = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === t('secret.elsewhere'),
  )!;
  await act(async () => elsewhere.click());
  expect(input('field:credential').value).toBe('env:RUNPOD_API_KEY');
  setLocale('zh-CN');
  await act(async () => root.render(form({ driver: 'slurm' })));
  expect(input('field:ssh_alias').placeholder).toBe('例如：cluster-a');
  setLocale('en');
  await act(async () =>
    root.render(
      <InstanceForm
        platforms={[]}
        where="this computer"
        busy={false}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    ),
  );
  expect(
    ['name', 'host', 'identity_file', 'gpu_type'].map((name) => input(name).placeholder),
  ).toEqual(['e.g. gpu-box-01', 'e.g. 192.0.2.10', 'e.g. ~/.ssh/id_ed25519', 'e.g. RTX 4090']);
});

it('reads a new machine by itself unless told not to, and needs no user name', async () => {
  const save = vi.fn(async () => {});
  const props = {
    platforms: [],
    where: 'this computer',
    busy: false,
    onSubmit: save,
    onCancel: vi.fn(),
  };
  await act(async () => root.render(<InstanceForm {...props} />));
  // Among what a machine is added with, not folded away with its price.
  expect(input('monitoring').checked).toBe(true);
  expect(input('monitoring').closest('details')).toBeNull();
  expect(input('username').required).toBe(false);
  input('name').value = 'box';
  input('platform').value = 'Lab';
  input('host').value = 'box.example.org';
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ monitoring: true, username: '' }));
  const kept = { id: 'manual:lab-box', name: 'box', platform: 'Lab', monitoring: false };
  await act(async () =>
    root.render(<InstanceForm key="kept" {...props} item={kept as unknown as Instance} />),
  );
  expect(input('monitoring').checked).toBe(false);
});

it('reads a price typed with a decimal comma, and asks where it could mean thousands', async () => {
  const save = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <InstanceForm
        platforms={[]}
        where="this computer"
        busy={false}
        onSubmit={save}
        onCancel={vi.fn()}
      />,
    ),
  );
  const type = async (name: string, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input(name),
        value,
      );
      input(name).dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  for (const [name, value] of [
    ['name', 'box'],
    ['platform', 'Lab'],
    ['host', '192.0.2.10'],
    ['hourly_cost', '0,40'],
  ])
    await type(name, value);
  // A number field would drop the comma without a word.
  expect(input('hourly_cost').type).toBe('text');
  await act(async () =>
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })),
  );
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hourly_cost: 0.4 }));
  for (const [text, fits] of [
    ['2', true],
    ['1.125', true],
    ['1,000', false],
    ['about 2', false],
    ['-1', false],
  ] as const) {
    await type('hourly_cost', text);
    expect([text, input('hourly_cost').checkValidity()]).toEqual([text, fits]);
  }
});

it('takes a price as the form of a machine read over SSH does, with a sign or a currency', async () => {
  const save = vi.fn(async (body: unknown) => void body);
  await act(async () =>
    root.render(
      <InstanceForm
        platforms={[]}
        where="this computer"
        busy={false}
        onSubmit={save}
        onCancel={vi.fn()}
      />,
    ),
  );
  input('name').value = 'box';
  input('host').value = '192.0.2.10';
  const price = input('hourly_cost');
  const saved = async (text: string) => {
    price.value = text;
    save.mockClear();
    await act(async () => container.querySelector('form')!.requestSubmit());
    const [body] = save.mock.calls[0] ?? [];
    return body && [(body as Instance).hourly_cost, (body as Instance).currency];
  };
  expect(await saved('2.50')).toEqual([2.5, 'USD']);
  expect(await saved('0.40 EUR')).toEqual([0.4, 'EUR']);
  expect(await saved('0.5260')).toEqual([0.526, 'USD']);
  expect(await saved('€ 0,40')).toEqual([0.4, 'EUR']);
  expect(await saved('2.5£')).toEqual([2.5, 'GBP']);
  expect(await saved('3 元')).toEqual([3, 'CNY']);
  // The reader's own machine costs nothing, which is not the same as no price.
  expect(await saved('0')).toEqual([0, 'USD']);
  expect(await saved('')).toEqual([null, 'USD']);
  for (const text of ['$2 EUR', '$2€', '€1,000', 'about $2', '$', '-1'])
    expect([text, await saved(text)]).toEqual([text, undefined]);
});

it('puts a machine with no platform among the own ones, and says a kept price with its currency', async () => {
  const save = vi.fn(async () => {});
  const props = {
    platforms: [],
    where: 'this computer',
    busy: false,
    onSubmit: save,
    onCancel: vi.fn(),
  };
  await act(async () => root.render(<InstanceForm {...props} />));
  input('name').value = 'box';
  input('platform').value = '';
  input('host').value = '192.0.2.10';
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ platform: t('instance.form.mine'), existing_alias: false }),
  );
  const kept = {
    id: 'manual:lab-box',
    name: 'box',
    platform: 'Lab',
    hourly_cost: 0.4,
    currency: 'EUR',
  };
  await act(async () =>
    root.render(<InstanceForm key="kept" {...props} item={kept as unknown as Instance} />),
  );
  expect(input('hourly_cost').value).toBe('0.4 EUR');
});

it('stops an empty form at its required fields and leaves the button enabled', async () => {
  await act(async () => root.render(form({ driver: 'slurm' })));
  const element = container.querySelector('form')!;
  const required = (name: string) => input(name).required;
  expect(['name', 'field:username', 'field:ssh_alias'].every(required)).toBe(true);
  // An optional field says so beside its label instead.
  expect(required('field:partition')).toBe(false);
  expect(input('field:partition').closest('label')!.textContent).toContain(t('common.optional'));
  const save = element.querySelector<HTMLButtonElement>('button.primary')!;
  expect(save.textContent).toBe(t('source.form.saveAndCheck'));
  expect(save.disabled).toBe(false);
  // The browser names the first missing field itself; nothing is sent.
  expect(element.checkValidity()).toBe(false);
  expect(input('name').validity.valueMissing).toBe(true);
  await act(async () => save.click());
  expect(onSubmit).not.toHaveBeenCalled();
  input('name').value = 'Cluster A';
  input('field:username').value = 'alice';
  input('field:ssh_alias').value = 'cluster-a';
  // Saved without a first collection, so the form closes instead of opening the check.
  input('enabled').checked = false;
  await act(async () => save.click());
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: 'Cluster A', username: 'alice' });
});

it('saves where a pasted key is kept, never the key', async () => {
  vi.mocked(api).mockImplementation(async (path) =>
    path === '/credentials' ? { reference: 'keychain:computedeck/runpod-1a2b3c' } : [],
  );
  await act(async () => root.render(form({ driver: 'runpod' })));
  input('field:credential').value = 'rp_example';
  input('enabled').checked = false;
  await act(async () => container.querySelector('form')!.requestSubmit());
  const stored = { name: 'runpod', value: 'rp_example', kind: 'key' };
  expect(api).toHaveBeenCalledWith('/credentials', stored);
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit.mock.calls[0][0].credential).toBe('keychain:computedeck/runpod-1a2b3c');
  expect(JSON.stringify(onSubmit.mock.calls)).not.toContain('rp_example');
});

it('says at the key why it could not be kept, and saves nothing', async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/credentials') throw new ApiError(503, { code: 'keychain_unavailable' });
    return [];
  });
  await act(async () => root.render(form({ driver: 'runpod' })));
  input('field:credential').value = 'rp_example';
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(container.querySelector('.field [role="alert"]')!.textContent).toBe(
    t('msg.keychain_unavailable'),
  );
  expect(document.activeElement).toBe(input('field:credential'));
  // Another way to give it starts without the complaint about the first.
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
  const elsewhere = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === t('secret.elsewhere'),
  )!;
  await act(async () => elsewhere.click());
  expect(input('field:credential').value).toBe('env:RUNPOD_API_KEY');
  expect(container.querySelector('.field [role="alert"]')).toBeNull();
});

it('says at the key field what a key path takes', async () => {
  const submit = vi.fn();
  await act(async () =>
    root.render(
      <InstanceForm
        platforms={[]}
        where="this computer"
        busy={false}
        onSubmit={submit}
        onCancel={vi.fn()}
      />,
    ),
  );
  input('name').value = 'gpu box';
  input('platform').value = 'Lab';
  input('external_id').value = 'box';
  input('host').value = '192.0.2.10';
  input('identity_file').value = 'id_ed25519';
  await act(async () => container.querySelector<HTMLButtonElement>('button.primary')!.click());
  expect(submit).not.toHaveBeenCalled();
  const label = input('identity_file').closest('label')!;
  expect(label.querySelector('.field-error')!.textContent).toBe(t('format.keyPath'));
  // Nothing at the foot of the form, which would not say which field it means.
  expect(container.querySelector('.form-error')).toBeNull();
  for (const path of ['~/.ssh/id_ed25519', '/keys/my key', ''])
    expect(((input('identity_file').value = path), input('identity_file').validity.valid)).toBe(
      true,
    );
  expect(((input('identity_file').value = '~/.ssh/*'), input('identity_file').validity.valid)).toBe(
    false,
  );
});
