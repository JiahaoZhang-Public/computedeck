import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from './api';
import { errorText, formatMessage, localized, t } from './i18n';
import type { Message, MessageKey } from './i18n';
import { announceSources } from './sourceActions';
import type { SshHost } from './sshHosts';
import type { Localized, Source } from './types';

interface Choices {
  hosts: (SshHost & { code_host: boolean })[];
  cloud: { driver: string; name: string; credential: string }[];
}

interface Proposal {
  alias: string;
  status: 'found' | 'nothing' | 'failed';
  driver: string | null;
  name: string;
  username: string;
  options: Record<string, string>;
  cluster_id: string | null;
  cluster_name: string | null;
  gpus: { name: string; count: number }[];
  context: string | null;
  needs_python: boolean;
  exists: boolean;
  same_as: string | null;
  cause?: string;
  advice?: Localized;
  detail?: string;
}

/** The service's limit of hosts in one request. */
const BATCH = 50;
const SCHEDULERS: Record<string, string> = {
  slurm: 'Slurm',
  pbs: 'PBS',
  lsf: 'LSF',
  kubernetes: 'Kubernetes',
};
const CAUSES: Record<string, MessageKey> = {
  authentication: 'find.cause.authentication',
  host_key: 'find.cause.hostKey',
  timeout: 'find.cause.timeout',
  network: 'find.cause.network',
  refused: 'find.cause.refused',
  closed: 'find.cause.closed',
};
const cloudKey = (driver: string) => `cloud:${driver}`;
const addable = (row: Proposal) => !!row.driver && !row.exists && !row.same_as;

function description(row: Proposal) {
  const parts: (string | null)[] = [];
  if (row.gpus.length || row.driver === 'ssh' || row.needs_python) {
    parts.push(
      t('find.gpu'),
      row.gpus.map((gpu) => `${gpu.count} × ${gpu.name}`).join(', ') || t('find.gpuUnread'),
      row.needs_python ? t('find.needsPython') : null,
    );
  } else if (row.driver === 'kubernetes') {
    parts.push('Kubernetes', row.context, t('find.namespace', { name: row.username }));
  } else if (row.driver) {
    parts.push(SCHEDULERS[row.driver] ?? row.driver, row.cluster_name, row.username);
  } else parts.push(t('find.nothing'));
  if (row.exists) parts.push(t('find.exists'));
  if (row.same_as) parts.push(t('find.sameAs', { alias: row.same_as }));
  else if (row.cluster_id && !row.exists) parts.push(t('find.joins', { name: row.name }));
  return parts.filter(Boolean).join(' · ');
}

/** What the look found on one host, in plain words; a failure leads with its cause. */
function Result({ row }: { row: Proposal }) {
  if (row.status !== 'failed') return <span>{description(row)}</span>;
  const login = `ssh ${row.alias}`;
  return (
    <span>
      <span className="red-text">{t(CAUSES[row.cause!] ?? 'find.cause.unknown')}</span>
      <small>{localized(row.advice)}</small>
      <code className="diagnostic-command">{login}</code>
      {row.detail && <small className="muted">{row.detail}</small>}
    </span>
  );
}

/** Tick hosts of ~/.ssh/config, look at each once, add what was found with one click. */
export function FindClusters({
  demo,
  where,
  sources,
  onBack,
  onClose,
}: {
  demo: boolean;
  where: string;
  sources: Source[];
  onBack?: () => void;
  onClose: () => void;
}) {
  const ids = useId();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Record<string, Proposal>>({});
  const [phase, setPhase] = useState<'pick' | 'looking' | 'results' | 'adding'>('pick');
  const [names, setNames] = useState<Record<string, string>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const primary = useRef<HTMLButtonElement>(null);
  // Read once: a source added here must not untick or relabel the rows behind the dialog.
  const [known] = useState(() => new Set(sources.map((source) => source.ssh_alias)));

  useEffect(() => {
    let current = true;
    api<Choices>(`/discover?demo=${demo}`).then(
      (next) => {
        if (!current) return;
        setChoices(next);
        setPicked(
          new Set([
            ...next.hosts
              .filter((host) => !host.code_host && !known.has(host.alias))
              .map((host) => host.alias),
            ...next.cloud.map((item) => cloudKey(item.driver)),
          ]),
        );
      },
      (reason) => {
        if (current) setError(errorText(reason, 'error.service'));
      },
    );
    return () => {
      current = false;
      abort.current?.abort();
    };
  }, [demo, known]);
  useEffect(() => {
    if (phase === 'results') primary.current?.focus();
  }, [phase]);

  const hosts = choices?.hosts ?? [];
  const cloud = choices?.cloud ?? [];
  const looked = hosts.filter((host) => picked.has(host.alias) && !added.has(host.alias));
  const listed =
    phase === 'pick' ? hosts : hosts.filter((host) => host.alias in rows || looked.includes(host));
  const done = looked.filter((host) => host.alias in rows).length;
  const chosenHosts = looked.filter((host) => {
    const row = rows[host.alias];
    return row && addable(row) && !added.has(host.alias);
  });
  const chosenCloud = cloud.filter(
    (item) => picked.has(cloudKey(item.driver)) && !added.has(cloudKey(item.driver)),
  );
  const chosen = chosenHosts.length + chosenCloud.length;

  function toggle(key: string) {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    setPicked(next);
  }

  async function look() {
    const controller = new AbortController();
    abort.current = controller;
    setPhase('looking');
    setError(null);
    const aliases = looked.map((host) => host.alias);
    const show = (found: Proposal[]) =>
      setRows((current) => ({
        ...current,
        ...Object.fromEntries(found.map((row) => [row.alias, row])),
      }));
    try {
      for (let start = 0; start < aliases.length; start += BATCH) {
        await api<Proposal[]>(
          '/discover',
          { aliases: aliases.slice(start, start + BATCH) },
          'POST',
          { onRows: show, signal: controller.signal },
        );
      }
      setPhase('results');
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(errorText(reason, 'error.service'));
      setPhase('pick');
    }
  }

  async function add() {
    const entries = [
      ...chosenHosts.map((host) => {
        const row = rows[host.alias];
        const name = names[host.alias]?.trim() || row.name;
        return {
          key: host.alias,
          body: {
            name,
            driver: row.driver,
            ssh_alias: host.alias,
            options: row.options,
            ...(row.username ? { username: row.username } : {}),
            // Joining a cluster there is already; a new name starts its own.
            ...(row.cluster_id && name === row.name ? { cluster_id: row.cluster_id } : {}),
          },
        };
      }),
      ...chosenCloud.map((item) => ({
        key: cloudKey(item.driver),
        body: { name: item.name, driver: item.driver, credential: item.credential },
      })),
    ];
    setPhase('adding');
    setError(null);
    try {
      const result = await api<{
        created: Source[];
        failed: { index: number; error: Message }[];
      }>('/sources/bulk', { sources: entries.map((entry) => entry.body) });
      const failed = Object.fromEntries(
        result.failed.map((item) => [entries[item.index].key, formatMessage(item.error)]),
      );
      setFailures(failed);
      setAdded(
        new Set([...added, ...entries.map((entry) => entry.key).filter((key) => !(key in failed))]),
      );
      const created = result.created.map((source) => source.id);
      // A refused refresh only delays the first collection to the service's next cycle.
      await Promise.allSettled(created.map((source_id) => api('/refresh', { source_id })));
      if (created.length) announceSources(created);
      if (!result.failed.length) return onClose();
    } catch (reason) {
      setError(errorText(reason, 'error.save'));
    }
    setPhase('results');
  }

  const busy = phase === 'looking' || phase === 'adding';
  // With nothing to look at, cloud keys are added straight away.
  const looks = phase === 'pick' && looked.length > 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (looks) void look();
    else if (chosen) void add();
  }

  const label = looks
    ? t('find.look', { count: looked.length })
    : phase === 'looking'
      ? t('find.looking', { done, total: looked.length })
      : phase === 'adding'
        ? t('common.saving')
        : t('find.add', { count: chosen });
  const idle = busy || !(looks || chosen);
  const cloudRows = cloud.map((item) => {
    const key = cloudKey(item.driver);
    const id = `${ids}${key}`;
    return (
      <li key={key}>
        <input
          id={id}
          type="checkbox"
          checked={picked.has(key) && !added.has(key)}
          disabled={busy || added.has(key)}
          onChange={() => toggle(key)}
        />
        <span>
          <label htmlFor={id}>
            <strong>{item.name}</strong>{' '}
            <small>{t('find.cloudKey', { reference: item.credential.slice(4) })}</small>
          </label>
          {added.has(key) && <small>{t('find.exists')}</small>}
          {failures[key] && <small className="red-text">{failures[key]}</small>}
        </span>
      </li>
    );
  });
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title">{t('find.title')}</h2>
        <p>{t('find.lead', { where })}</p>
      </header>
      <form onSubmit={submit}>
        {!choices && !error && (
          <p className="panel-note dialog-note">
            <Loader2 size={16} className="spin" /> {t('common.loading')}
          </p>
        )}
        {choices && !hosts.length && !cloud.length && (
          <p className="panel-note dialog-note">{t('find.none')}</p>
        )}
        <ul className="checklist find-list">
          {listed.map((host) => {
            const row = rows[host.alias];
            const id = `${ids}${host.alias}`;
            const offered = row && addable(row) && !added.has(host.alias);
            return (
              <li key={host.alias}>
                <input
                  id={id}
                  type="checkbox"
                  checked={
                    picked.has(host.alias) &&
                    !added.has(host.alias) &&
                    (phase === 'pick' || phase === 'looking' || !!offered)
                  }
                  // In the results a tick takes a host out of what is added.
                  disabled={busy || added.has(host.alias) || (phase === 'results' && !offered)}
                  onChange={() => toggle(host.alias)}
                />
                <span>
                  <label htmlFor={id}>
                    <strong>{host.alias}</strong> <small className="muted">{host.hostname}</small>
                  </label>
                  {(added.has(host.alias) || (phase === 'pick' && known.has(host.alias))) && (
                    <small>{t('find.exists')}</small>
                  )}
                  {phase === 'pick' && host.code_host && <small>{t('find.gitServer')}</small>}
                  {phase === 'looking' && !row && (
                    <small>
                      <Loader2 size={12} className="spin" /> {t('find.row.looking')}
                    </small>
                  )}
                  {phase !== 'pick' && row && <Result row={row} />}
                  {phase !== 'pick' && offered && (
                    <label className="find-name">
                      {t('find.name')}
                      <input
                        aria-label={t('find.nameFor', { alias: host.alias })}
                        value={names[host.alias] ?? row.name}
                        maxLength={80}
                        required
                        disabled={busy}
                        onChange={(event) =>
                          setNames({ ...names, [host.alias]: event.target.value })
                        }
                      />
                    </label>
                  )}
                  {failures[host.alias] && (
                    <small className="red-text">{failures[host.alias]}</small>
                  )}
                </span>
              </li>
            );
          })}
          {cloudRows}
        </ul>
        <p className="sr-only" role="status">
          {phase === 'looking'
            ? t('find.looking', { done, total: looked.length })
            : phase === 'results'
              ? t('find.ready', { count: chosen })
              : ''}
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="modal-footer">
          {phase === 'pick' && onBack && (
            <button type="button" className="button" onClick={onBack}>
              {t('common.back')}
            </button>
          )}
          {phase === 'results' && (
            <button
              type="button"
              className="button"
              onClick={() => {
                setRows({});
                setFailures({});
                setPhase('pick');
              }}
            >
              {t('common.back')}
            </button>
          )}
          <span className="grow" />
          <button type="button" className="button" onClick={onClose}>
            {t(added.size ? 'common.done' : 'common.cancel')}
          </button>
          {/* aria-disabled keeps the focus on the button while its label counts. */}
          <button ref={primary} className="button primary" aria-disabled={idle || undefined}>
            {busy && <Loader2 className="spin" size={14} />}
            {label}
          </button>
        </footer>
      </form>
    </>
  );
}
