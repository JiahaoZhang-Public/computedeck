// @vitest-environment jsdom
// A failing source says what happened and what to do next, in the health panel and its details.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyContext } from './copy';
import { computeHealth } from './health';
import { HealthPanel } from './HealthPanel';
import { hasKey, setLocale, t } from './i18n';
import { NEXT_STEPS, sourceFailure } from './sourceHelp';
import { SourceDiagnosis } from './SourceDiagnosis';
import { serverDemo } from './test-server';
import type { CollectionNode, Source } from './types';

const core = path.resolve(process.cwd(), '..', 'src', 'computedeck');

/** Every failure code the service's own code can put on a source, read from its source. */
function serviceCodes() {
  const files = (readdirSync(core, { recursive: true }) as string[])
    // The bundled tools report on their own channels and rules, not on sources.
    .filter((name) => name.endsWith('.py') && !name.startsWith(`tools${path.sep}`))
    .map((name) => ({ name, text: readFileSync(path.join(core, name), 'utf8') }));
  const all = files.map((file) => file.text).join('\n');
  const text = (name: string) => files.find((file) => file.name === name)!.text;
  const found = (source: string, pattern: RegExp) =>
    [...source.matchAll(pattern)].flatMap((match) => match.slice(1).filter(Boolean));
  // The cause of an SSH failure is appended to "ssh_"; an unknown cause is ssh_failed.
  const causes = text(path.join('drivers', 'ssh.py'))
    .split('def failure_cause')[1]
    .split('\ndef ')[0];
  return new Set([
    // Raised or returned with its code spelled out, and the one subclass that fixes its code.
    ...found(all, /(?:SourceError|super\(\)\.__init__)\(\s*"([a-z][a-z0-9_]*)"/g),
    // Chosen between two codes before it is raised; a built one is an SSH cause, below.
    ...found(all, /\bcode = "([a-z][a-z0-9_]*)" if .* else (?:"([a-z][a-z0-9_]*)")?/g),
    ...found(causes, /return "([a-z_]+)"/g)
      .filter((cause) => cause !== 'unknown')
      .map((cause) => `ssh_${cause}`),
    // Errors the collector, a collection machine and the store write without raising.
    ...['collector.py', 'nodes.py', 'store.py'].flatMap((name) =>
      found(text(name), /(?:\bmessage\(\s*|"code":\s*)"([a-z][a-z0-9_]*)"/g),
    ),
  ]);
}

describe('next steps cover what the service can report', () => {
  const codes = serviceCodes();

  it('reads the codes the way the service spells them', () => {
    // One of each form the scan knows: a literal, a subclass, a choice, an SSH cause, a record.
    for (const code of [
      'credential_unavailable',
      'credential_scheme_off',
      'node_command_missing',
      'ssh_host_key',
      'collection_interrupted',
    ])
      expect(codes).toContain(code);
    expect(codes).not.toContain('ssh_unknown');
    expect(codes.size).toBeGreaterThan(50);
  });

  it('has a decision for every code: a next step, or none on purpose', () => {
    // A new code fails here until it is listed in NEXT_STEPS, with a step or with null.
    expect([...codes].filter((code) => !(code in NEXT_STEPS)).sort()).toEqual([]);
  });

  it('lists no code the service stopped reporting', () => {
    expect(
      Object.keys(NEXT_STEPS)
        .filter((code) => !codes.has(code))
        .sort(),
    ).toEqual([]);
  });

  it.each(['en', 'zh-CN'] as const)('translates every listed code in %s', (locale) => {
    setLocale(locale);
    expect(Object.keys(NEXT_STEPS).filter((code) => !hasKey(`msg.${code}`))).toEqual([]);
  });
});

const source: Source = {
  ...serverDemo().sources[0],
  id: 'example:cluster-c-alice',
  ssh_alias: 'cluster-c',
  credential: 'env:EXAMPLE_API_KEY',
  options: { region: 'eu-west-1', profile: 'research' },
  node: '',
  status: 'error',
};
const node = (mode: 'jump' | 'collect'): CollectionNode => ({
  id: 'example:lab-gateway',
  name: 'Lab gateway',
  ssh_alias: 'lab-gateway',
  command: 'computedeck',
  mode,
  status: 'ok',
  version: null,
  drivers: [],
  checked_at: null,
  error: null,
});
const failed = (error: Source['error'], more: Partial<Source> = {}, nodes: CollectionNode[] = []) =>
  sourceFailure({ ...source, ...more, error }, nodes);

describe.each(['en', 'zh-CN'] as const)('next steps in %s', (locale) => {
  beforeEach(() => setLocale(locale));
  afterEach(() => setLocale('en'));

  it('offers the login to repeat in a terminal, by the route the collector takes', () => {
    const error = { code: 'ssh_failed', detail: 'Permission denied (publickey).' };
    expect(failed(error)).toEqual({
      line: t('msg.ssh_failed'),
      detail: 'Permission denied (publickey).',
      step: { text: t('help.ssh'), command: 'ssh cluster-c' },
    });
    const routed = { node: 'example:lab-gateway' };
    expect(failed(error, routed, [node('jump')])?.step?.command).toBe(
      'ssh -J lab-gateway cluster-c',
    );
    expect(failed(error, routed, [node('collect')])?.step?.command).toBe(
      'ssh -t lab-gateway ssh cluster-c',
    );
    // A route that is not known here, or an alias that is not one word: no command to get wrong.
    expect(failed(error, routed)?.step).toBeNull();
    expect(failed(error, { ssh_alias: 'cluster-c; true' })?.step).toBeNull();
    expect(failed({ code: 'ssh_timeout' })?.step?.text).toBe(t('help.sshNetwork'));
    expect(failed({ code: 'route_unreachable' }, routed, [node('jump')])?.step?.command).toBe(
      'ssh lab-gateway',
    );
  });

  it('names where an unreadable key belongs', () => {
    const unreadable = (reference: string, nodes: CollectionNode[] = []) =>
      failed(
        { code: 'credential_unavailable', reference },
        nodes.length ? { node: nodes[0].id } : {},
        nodes,
      )?.step;
    expect(unreadable('env:EXAMPLE_API_KEY')).toEqual({
      text: t('help.credential.env', { name: 'EXAMPLE_API_KEY' }),
    });
    expect(unreadable('keychain:computedeck/example')?.command).toBe(
      'keyring set computedeck example',
    );
    expect(unreadable('file:~/.config/computedeck/example')?.command).toBe(
      'chmod 600 ~/.config/computedeck/example',
    );
    // A collection machine reads the key itself: nothing to set on this one.
    expect(unreadable('env:EXAMPLE_API_KEY', [node('collect')])).toEqual({
      text: t('help.credential.node', { node: 'Lab gateway' }),
    });
    // A plugin's scheme: only its tool knows where the key lives.
    expect(unreadable('vault:team/example')).toBeNull();
  });

  it('reads an HTTP status as a refused key, a rate limit or an outage', () => {
    const http = (status: number) => failed({ code: 'http_status', status })?.step;
    const refused = { text: t('help.keyRefused', { reference: 'env:EXAMPLE_API_KEY' }) };
    expect(http(401)).toEqual(refused);
    expect(http(403)).toEqual(refused);
    expect(http(429)).toEqual({ text: t('help.rateLimited') });
    expect(http(503)).toEqual({ text: t('help.providerDown') });
    expect(http(404)).toBeNull();
  });

  it('links to where the fix lives', () => {
    expect(failed({ code: 'namespace_required' })?.step?.link).toBe('edit');
    expect(failed({ code: 'node_command_missing', node: 'Lab gateway' })?.step?.link).toBe(
      'sources',
    );
    expect(failed({ code: 'unknown_driver', driver: 'example' })?.step?.link).toBe('toolbox');
  });

  it('says whose terminal runs a command when that is not the reader’s machine', () => {
    const on = (machine: string) => ` ${t('help.onMachine', { machine })}`;
    const remote = (error: Source['error'], nodes: CollectionNode[] = []) =>
      sourceFailure(
        { ...source, node: nodes[0]?.id ?? '', error },
        nodes,
        'deck-server',
      )?.step?.text.endsWith(on('deck-server'));
    expect(remote({ code: 'ssh_failed' })).toBe(true);
    // The login to a collection machine starts at the service; its own tools run on it.
    expect(remote({ code: 'ssh_failed' }, [node('collect')])).toBe(true);
    const aws = sourceFailure(
      { ...source, node: 'example:lab-gateway', error: { code: 'aws_cli_failed' } },
      [node('collect')],
      'deck-server',
    )?.step;
    expect(aws?.command).toBe('aws sts get-caller-identity --region eu-west-1 --profile research');
    expect(aws?.text.endsWith(on('Lab gateway'))).toBe(true);
    // No command, no machine to name.
    expect(remote({ code: 'http_status', status: 429 })).toBe(false);
  });

  it('fills every sentence and keeps unknown codes as the service sent them', () => {
    for (const code of Object.keys(NEXT_STEPS)) {
      const result = failed(
        { code, status: 401, reference: 'env:EXAMPLE_API_KEY', node: 'Lab gateway' },
        { node: 'example:lab-gateway' },
        [node('jump')],
      )!;
      expect(result.line).not.toBe('');
      expect(result.step?.text ?? '').not.toMatch(/[{}]/);
    }
    expect(failed({ code: 'example_plugin_fault', detail: 'remote text' })).toEqual({
      line: '',
      detail: 'example_plugin_fault: remote text',
      step: null,
    });
    expect(failed('legacy text')).toEqual({ line: '', detail: 'legacy text', step: null });
    expect(failed(null)).toBeNull();
  });
});

describe('a failing source on the page', () => {
  let host: HTMLDivElement;
  let root: Root;
  const copy = vi.fn(async () => {});
  const show = (view: ReactNode) =>
    act(async () => root.render(<CopyContext value={copy}>{view}</CopyContext>));

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    copy.mockClear();
    setLocale('en');
  });

  it('shows at least two different next steps in the example data', () => {
    const data = serverDemo();
    const steps = data.sources.map((item) => sourceFailure(item, [])?.step?.text).filter(Boolean);
    expect(new Set(steps).size).toBeGreaterThanOrEqual(2);
  });

  it.each(['en', 'zh-CN'] as const)(
    'leads a health row with the error and one next step in %s',
    async (locale) => {
      setLocale(locale);
      const data = serverDemo();
      const configure = vi.fn();
      const refresh = vi.fn(async () => {});
      data.sources = [
        { ...source, error: { code: 'ssh_failed', detail: 'Permission denied (publickey).' } },
        { ...source, id: 'example:b', error: { code: 'http_status', status: 429 } },
        { ...source, id: 'example:c', error: { code: 'credential_required' } },
        { ...source, id: 'example:d', error: { code: 'example_plugin_fault' } },
      ];
      await show(
        <HealthPanel
          state={computeHealth(data, null, null, false, false)}
          data={data}
          busy={false}
          refresh={refresh}
          close={vi.fn()}
          configure={configure}
        />,
      );
      const [ssh, limited, unset, unknown] = [
        ...document.querySelectorAll('.health-row:not(.counted)'),
      ];
      // The translated line is the disclosure itself; only the remote's words are folded.
      expect(ssh.querySelector('summary')!.textContent).toBe(t('msg.ssh_failed'));
      expect(ssh.querySelector('details p')!.textContent).toBe('Permission denied (publickey).');
      expect(ssh.querySelector('details')!.open).toBe(false);
      expect(ssh.children[1].tagName).toBe('DETAILS');
      expect(ssh.children[2].textContent).toContain(t('help.ssh'));
      expect(ssh.querySelector('.copyable code')!.textContent).toBe('ssh cluster-c');
      await act(async () => ssh.querySelector<HTMLButtonElement>('.copyable button')!.click());
      expect(copy).toHaveBeenCalledWith('ssh cluster-c', { kind: 'command' });
      // Nothing to fold when the service sent no remote text.
      expect(limited.querySelector('details')).toBeNull();
      expect(limited.children[1].textContent).toBe(t('msg.http_status', { status: 429 }));
      expect(limited.children[2].textContent).toBe(t('help.rateLimited'));
      // A fix on another surface is a link to it.
      const edit = [...unset.querySelectorAll('button')].find(
        (button) => button.textContent === t('common.configure'),
      )!;
      await act(async () => edit.click());
      expect(configure).toHaveBeenCalledWith(data.sources[2]);
      // An unknown code keeps the fold and gets no advice; every row keeps Retry.
      expect(unknown.querySelector('summary')!.textContent).toBe(t('health.details'));
      expect(unknown.querySelector('.copyable, a')).toBeNull();
      for (const row of [ssh, limited, unset, unknown]) {
        expect(row.querySelectorAll('.lead').length).toBeLessThanOrEqual(2);
        expect([...row.querySelectorAll('button')].at(-1)!.textContent).toBe(t('common.retry'));
      }
    },
  );

  it.each(['en', 'zh-CN'] as const)(
    'replaces the general hint in the source details with the next step in %s',
    async (locale) => {
      setLocale(locale);
      const configure = vi.fn();
      const view = (error: Source['error']) => (
        <SourceDiagnosis source={{ ...source, error }} demo drivers={[]} configure={configure} />
      );
      await show(view({ code: 'ssh_failed', detail: 'Permission denied (publickey).' }));
      const callout = () => host.querySelector('.callout.red')!;
      // The cause leads; what ssh said follows it, smaller.
      expect(callout().children).toHaveLength(3);
      expect(callout().querySelector('.lead')!.textContent).toBe(t('msg.ssh_failed'));
      expect(callout().children[1].textContent).toBe('Permission denied (publickey).');
      expect(callout().children[2].textContent).toContain(t('help.ssh'));
      expect(callout().querySelector('code')!.textContent).toBe('ssh cluster-c');
      expect(host.textContent).not.toContain(t('sources.errorNext'));
      await show(view({ code: 'credential_required' }));
      await act(async () => callout().querySelector<HTMLButtonElement>('button.link')!.click());
      expect(configure).toHaveBeenCalledOnce();
      // No decision for this failure: Test connection is still the way to find out.
      await show(view({ code: 'unexpected_output', command: 'squeue' }));
      expect(callout().children[1].textContent).toBe(t('sources.errorNext'));
    },
  );
});
