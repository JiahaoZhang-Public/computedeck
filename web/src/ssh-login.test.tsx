// @vitest-environment jsdom
// A whole SSH login typed into a cluster's form is a host and a username.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceForm } from './forms';
import { driverInfo } from './drivers';
import { t } from './i18n';
import type { DriverField, DriverInfo } from './types';

vi.mock('./api', () => ({
  api: vi.fn(() => Promise.resolve([])),
  upload: vi.fn(),
  download: vi.fn(),
}));
const onSubmit = vi.fn();
let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onSubmit.mockReset().mockResolvedValue({ id: 'cluster-a-erin' });
  history.replaceState(null, '', '#/sources');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <SourceForm
        preset={{ driver: 'slurm' }}
        sources={[]}
        groups={[]}
        drivers={[SLURM]}
        where="this computer"
        busy={false}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
        onManual={vi.fn()}
        onDelete={vi.fn()}
      />,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const field = (key: string, pattern: string | null = null): DriverField => ({
  key,
  label: { en: key },
  hint: {},
  placeholder: '',
  default: '',
  required: true,
  pattern,
  choices: null,
  identity: false,
});
// As /api/drivers serves them, pattern included: it is what the browser holds the field to.
const SLURM: DriverInfo = {
  ...driverInfo([], 'slurm'),
  fields: [field('username'), field('ssh_alias', '[a-zA-Z0-9][a-zA-Z0-9._-]*')],
};
const input = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
/** Types as a person does, so that React and the form both hear of it. */
const type = (name: string, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input(name),
      value,
    );
    input(name).dispatchEvent(new Event('input', { bubbles: true }));
  });
/** Saves without a first collection, and gives back what was sent. */
async function save() {
  input('name').value = 'Cluster A';
  input('enabled').checked = false;
  await act(async () => container.querySelector('form')!.requestSubmit());
  return onSubmit.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
}

describe('a cluster’s SSH field', () => {
  it.each(['erin@login.example.edu', 'ssh erin@login.example.edu'])(
    'takes %s apart into the host and the username',
    async (login) => {
      await type('field:ssh_alias', login);
      // The username shows at once, and no short name is asked for.
      expect(input('field:username').value).toBe('erin');
      expect(container.querySelector('.new-host')).toBeNull();
      expect(await save()).toMatchObject({ ssh_alias: 'login.example.edu', username: 'erin' });
    },
  );

  it('keeps a username the reader typed', async () => {
    await type('field:username', 'alice');
    await type('field:ssh_alias', 'erin@login.example.edu');
    expect(input('field:username').value).toBe('alice');
    expect(await save()).toMatchObject({ ssh_alias: 'login.example.edu', username: 'alice' });
  });

  it('takes a name typed with its ssh as the name', async () => {
    await type('field:username', 'erin');
    await type('field:ssh_alias', 'ssh cluster-a');
    expect(await save()).toMatchObject({ ssh_alias: 'cluster-a', username: 'erin' });
  });

  it.each([
    ['-p 2222', 'Port 2222'],
    ['-J erin@gate.example.edu', 'ProxyJump erin@gate.example.edu'],
    ['-i ~/Downloads/lab.pem', 'IdentityFile ~/Downloads/lab.pem'],
  ])('asks for a short name for %s, which these fields cannot hold', async (option, line) => {
    await type('field:ssh_alias', `ssh ${option} erin@login.example.edu`);
    expect(container.querySelector('.new-host')!.textContent).toContain(line);
    expect(await save()).toBeUndefined();
  });

  it.each(['erin@login.example.edu:2222', 'ssh://erin@login.example.edu:2222'])(
    'reads the port in %s',
    async (login) => {
      await type('field:ssh_alias', login);
      const line = 'Port 2222';
      expect(container.querySelector('.new-host')!.textContent).toContain(line);
      expect(await save()).toBeUndefined();
    },
  );

  it('says which options it reads, rather than to take a space away', async () => {
    await type('field:ssh_alias', 'ssh -o ProxyCommand=x erin@login.example.edu');
    expect(input('field:ssh_alias').dataset.format).toBe(t('sshAddress.options'));
    await type('field:ssh_alias', 'my cluster');
    expect(input('field:ssh_alias').dataset.format).toBe(t('format.noSpace'));
  });
});
