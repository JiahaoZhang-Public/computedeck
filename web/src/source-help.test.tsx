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
import { dateTime } from './format';
import { computeHealth } from './health';
import { HealthPanel } from './HealthPanel';
import { hasKey, setLocale, t } from './i18n';
import { groupsOf } from './groups';
import { causeText, connectionName, NEXT_STEPS, removalMore, sourceFailure } from './sourceHelp';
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

  it('gives a refused key to the other side, by the route the collector takes', () => {
    const detail = 'Permission denied (publickey,password).';
    const error = { code: 'ssh_failed', detail };
    const unknown = { last_success: null };
    expect(failed(error, unknown)).toEqual({
      line: t('msg.ssh_failed'),
      detail,
      step: { text: t('help.copyKey'), command: 'ssh-copy-id alice@cluster-c' },
    });
    const routed = { ...unknown, node: 'example:lab-gateway' };
    expect(failed(error, routed, [node('jump')])?.step?.command).toBe(
      'ssh-copy-id -o ProxyJump=lab-gateway alice@cluster-c',
    );
    expect(failed(error, routed, [node('collect')])?.step?.command).toBe(
      'ssh -t lab-gateway ssh-copy-id alice@cluster-c',
    );
  });

  it('knows a server that takes only keys, and a key that worked before', () => {
    const error = { code: 'ssh_failed', detail: 'Permission denied (publickey,gssapi-with-mic).' };
    // ssh-copy-id would be refused as well: there is no password to come in with.
    expect(failed(error, { last_success: null })?.step).toEqual({
      text: t('help.sendKey'),
      command: 'cat ~/.ssh/*.pub',
    });
    expect(failed(error, { last_success: '2026-01-15T12:00:00Z' })?.step).toEqual({
      text: t('help.keyStopped'),
      command: 'ssh alice@cluster-c',
    });
  });

  it('offers the login to repeat in a terminal, by the route the collector takes', () => {
    const error = { code: 'ssh_host_key' };
    expect(failed(error)?.step).toEqual({ text: t('help.ssh'), command: 'ssh alice@cluster-c' });
    const routed = { node: 'example:lab-gateway' };
    expect(failed(error, routed, [node('jump')])?.step?.command).toBe(
      'ssh -J lab-gateway alice@cluster-c',
    );
    expect(failed(error, routed, [node('collect')])?.step?.command).toBe(
      'ssh -t lab-gateway ssh alice@cluster-c',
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

  it('says of a key ComputeDeck keeps itself to replace it, with no name of its own', () => {
    const credential = 'keychain:computedeck/runpod-1a2b3c';
    const replace = { text: t('help.replaceKey'), link: 'edit' };
    const unreadable = failed(
      { code: 'credential_unavailable', reference: credential },
      { credential },
    );
    expect(unreadable?.line).toBe(t('msg.secret_lost'));
    expect(unreadable?.step).toEqual(replace);
    expect(failed({ code: 'credential_malformed' }, { credential })?.step).toEqual(replace);
    expect(failed({ code: 'http_status', status: 401 }, { credential })?.step).toEqual(replace);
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
      detail: t('msg.detail', { text: 'example_plugin_fault', detail: 'remote text' }),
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
    'names each connection that is out of date with its cause, and links to it, in %s',
    async (locale) => {
      setLocale(locale);
      const data = serverDemo();
      data.sources = [
        { ...source, error: { code: 'ssh_failed', detail: 'Permission denied (publickey).' } },
        {
          ...source,
          id: 'example:b',
          username: 'bob',
          error: { code: 'http_status', status: 429 },
        },
      ];
      await show(
        <HealthPanel
          state={computeHealth(data, null, null, false, false)}
          data={data}
          busy={false}
          refresh={async () => {}}
          close={vi.fn()}
        />,
      );
      const links = [...document.querySelectorAll('.health-panel li a')];
      expect(links.map((link) => link.getAttribute('href'))).toEqual(
        data.sources.map((item) => `#/sources?source=${encodeURIComponent(item.id)}`),
      );
      const groups = groupsOf(data);
      expect(links.map((link) => link.textContent)).toEqual(
        data.sources.map((item) => causeText(item, connectionName(item, groups))),
      );
      expect(links[0].textContent).not.toBe(t('msg.ssh_failed'));
      // What to do about it is on the connection's own panel, and is not said twice.
      expect(document.querySelector('.health-panel code, .health-panel details')).toBeNull();
    },
  );

  it.each(['en', 'zh-CN'] as const)(
    'answers with the cause, then what the remote said and one next step, in %s',
    async (locale) => {
      setLocale(locale);
      const configure = vi.fn();
      const view = (error: Source['error']) => (
        <SourceDiagnosis source={{ ...source, error }} demo drivers={[]} configure={configure} />
      );
      await show(view({ code: 'ssh_failed', detail: 'Permission denied (publickey).' }));
      const next = () => host.querySelector('.connection-next')!;
      // The heading says whose login it is; the answer under it names the cluster alone.
      expect(host.querySelector('#modal-title')!.textContent).toBe(
        `${source.name} · ${source.username}`,
      );
      expect(host.querySelector('.connection-answer .figure')!.textContent).toBe(
        t('source.cause.key', { name: source.name }),
      );
      expect(next().children[0].textContent).toBe('Permission denied (publickey).');
      expect(next().children[1].textContent).toContain(t('help.keyStopped'));
      expect(next().querySelector('code')!.textContent).toBe('ssh alice@cluster-c');
      await act(async () => next().querySelector<HTMLButtonElement>('.command button')!.click());
      expect(copy).toHaveBeenCalledWith('ssh alice@cluster-c', { kind: 'command' });
      expect(host.textContent).not.toContain(t('sources.errorNext'));
      // The note for someone else speaks to them: what the panel tells the reader to do is not in it.
      const ask = () =>
        [...host.querySelectorAll('button')].find(
          (button) => button.textContent === t('connection.askSomeone'),
        )!;
      await act(async () => ask().click());
      expect(copy).toHaveBeenLastCalledWith(
        [
          t('ask.unread', { name: `${source.name} · ${source.username} (cluster-c)` }),
          t('ask.error', { error: 'Permission denied (publickey).' }),
          t('ask.read', { time: dateTime(source.last_success) }),
          t('ask.command', { command: 'ssh alice@cluster-c' }),
          t('ask.key'),
        ].join('\n'),
      );
      // A cause without words of its own keeps the service's line, and may open the form.
      await show(view({ code: 'credential_required' }));
      expect(next().textContent).toContain(t('msg.credential_required'));
      await act(async () => next().querySelector<HTMLButtonElement>('button.link')!.click());
      expect(configure).toHaveBeenCalledOnce();
      // No decision for this failure: Test connection is still the way to find out.
      await show(view({ code: 'unexpected_output', command: 'squeue' }));
      expect(next().textContent).toContain(t('sources.errorNext'));
    },
  );
});

it('says of each kind of connection what removing it leaves, the stored key included', () => {
  const of = (patch: Partial<Source>, others: Source[] = [], nodes: CollectionNode[] = []) => {
    const source = { id: 'one', kind: 'cloud', driver: 'runpod', credential: '', ...patch };
    return removalMore(source as Source, [source as Source, ...others], nodes, () => {});
  };
  expect(of({ kind: 'cluster', driver: 'slurm' }).detail).toBe(t('source.deleteDetail'));
  expect(of({ driver: 'ssh' }).detail).toBe(t('source.deleteDetail.machine'));
  expect(of({ credential: 'env:RUNPOD_API_KEY' })).toEqual({
    detail: t('source.deleteDetail.account'),
  });
  // A key that stays is named, so that it can be found in the keychain.
  const credential = 'keychain:computedeck/runpod-1a2b3c';
  const named = t('source.deleteDetail.key', { service: 'computedeck', account: 'runpod-1a2b3c' });
  expect(named).toContain('runpod-1a2b3c');
  expect(of({ credential })).toMatchObject({
    detail: named,
    option: { label: t('source.deleteKey') },
  });
  // Not offered for a key someone else stored, another connection uses or another machine keeps.
  expect(of({ credential: 'keychain:other-app/alice' }).option).toBeUndefined();
  expect(of({ credential }, [{ id: 'two', credential } as Source]).option).toBeUndefined();
  const route = node('collect');
  expect(of({ credential, node: route.id }, [], [route]).option).toBeUndefined();
  expect(of({ credential, node: route.id }, [], [node('jump')]).option).toBeDefined();
});
