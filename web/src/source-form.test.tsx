// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InstanceForm, SourceForm } from './forms';
import type { SourcePreset } from './forms';
import { api } from './api';
import { driverInfo } from './drivers';
import { setLocale, t } from './i18n';
import type { DriverField, DriverInfo } from './types';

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
  'prints what each source type reads on its tile in %s',
  async (locale) => {
    setLocale(locale);
    await act(async () => root.render(form()));
    const tiles = [...container.querySelectorAll('.type-card')].map((tile) => ({
      name: tile.querySelector('strong')!.firstChild!.textContent,
      hint: tile.querySelector('.type-hint')?.textContent,
      // A tooltip is invisible on touch and on keyboard focus.
      title: tile.getAttribute('title'),
    }));
    expect(tiles).toEqual([
      { name: SLURM.label[locale], hint: SLURM.description[locale], title: null },
      { name: 'RunPod', hint: 'Instances and prices.', title: null },
      { name: t('source.type.manual'), hint: t('source.type.manualHint'), title: null },
    ]);
    // The beta tag stays with the name, not in the description.
    expect(container.querySelectorAll('.type-card strong .tag.beta')).toHaveLength(1);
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
  expect(input('field:credential').value).toBe('env:RUNPOD_API_KEY');
  setLocale('zh-CN');
  await act(async () => root.render(form({ driver: 'slurm' })));
  expect(input('field:ssh_alias').placeholder).toBe('例如 cluster-a');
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
