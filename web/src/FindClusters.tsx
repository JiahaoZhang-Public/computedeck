import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from './api';
import { useCopy } from './copy';
import { errorText, formatMessage, locale, localized, t } from './i18n';
import { FieldError, useKeepEdits } from './formParts';
import { takeFocus } from './takeFocus';
import { checkFinished } from './sourceCheck';
import { causeText, KEYS_ONLY, SHOW_KEY } from './sourceHelp';
import { Command } from './ui/Command';
import './ui/board.css';
import type { Message, MessageKey } from './i18n';
import { announceSources } from './sourceActions';
import { NewHost } from './NewHost';
import { sshAddress, typedLogin } from './sshAddress';
import type { SshHost } from './sshHosts';
import type { Localized, Source } from './types';
import './pages/editor.css';
import './FindClusters.css';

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
/** What went wrong with a host, what the reader does about it, and the program they run. */
const CAUSES: Record<string, [MessageKey, MessageKey, string?]> = {
  authentication: ['find.cause.authentication', 'find.fix.authentication', 'ssh-copy-id'],
  host_key: ['find.cause.hostKey', 'find.fix.hostKey', 'ssh'],
  timeout: ['find.cause.timeout', 'find.fix.timeout', 'ssh'],
  network: ['find.cause.network', 'find.fix.network'],
  refused: ['find.cause.refused', 'find.fix.refused'],
  closed: ['find.cause.closed', 'find.fix.closed', 'ssh'],
};
/** Names that say a host serves something else; its box starts unticked. */
const NOT_A_CLUSTER = /(^|[-_.])(web|www|mail|blog|router|printer)([-_.]|$)/i;
const cloudKey = (driver: string) => `cloud:${driver}`;
const addable = (row: Proposal) => !!row.driver && !row.exists && !row.same_as;

function description(row: Proposal) {
  const parts: (string | null)[] = [];
  if (row.gpus.length || row.driver === 'ssh' || row.needs_python) {
    parts.push(
      t('find.gpu'),
      row.gpus.map((gpu) => `${gpu.count} × ${gpu.name}`).join(t('common.listSeparator')) ||
        t('find.gpuUnread'),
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

/** What the look found on one host, in plain words; a failure says what to do. */
function Result({ row }: { row: Proposal }) {
  const copy = useCopy();
  if (row.status !== 'failed') return <span>{description(row)}</span>;
  const found = CAUSES[row.cause!] ?? ['find.cause.unknown', 'find.fix.unknown', 'ssh'];
  // The same advice as on Connections: a server that takes only keys has to be handed one.
  const keysOnly = row.cause === 'authentication' && KEYS_ONLY.test(row.detail ?? '');
  const [cause] = found;
  const [, fix, program] = keysOnly ? [cause, 'help.sendKey' as const] : found;
  const command = keysOnly ? SHOW_KEY : program && `${program} ${row.alias}`;
  return (
    <>
      <p>
        <span className="red-text">{t(cause, { alias: row.alias })}</span>
        {locale() === 'en' && ' '}
        {t(fix)}
      </p>
      {command && (
        <Command
          text={command}
          label={t('common.copyValue', { value: command })}
          copy={() => void copy?.(command, { kind: 'command' })}
        />
      )}
      <details>
        <summary>{t('find.details')}</summary>
        {/* A line each: ssh's own words start with a login, which ran into the sentence. */}
        <p>
          <small>{localized(row.advice)}</small>
        </p>
        {row.detail && (
          <p>
            <small className="muted">{row.detail}</small>
          </p>
        )}
      </details>
    </>
  );
}

/** What became of an added connection, as far as is known. */
function Added({ source }: { source?: Source }) {
  if (!source || !checkFinished(source))
    return (
      <small>
        <Loader2 size={12} className="spin" /> {t('find.added.reading')}
      </small>
    );
  if (source.status !== 'error') return <small>{t('find.added.read')}</small>;
  return (
    <small className="red-text">
      {t('find.added.failed', { reason: causeText(source, source.name) })}
    </small>
  );
}

/** For a cluster that is not listed: the command it is logged in to with becomes a host. */
function OtherHost({
  hosts,
  picked,
  where,
  busy,
  text,
  setText,
  use: choose,
}: {
  hosts: SshHost[];
  picked: Set<string>;
  where: string;
  busy: boolean;
  text: string;
  setText: (text: string) => void;
  /** Reads the list again; whether the name is in it now. */
  use: (alias: string) => Promise<boolean>;
}) {
  const [missing, setMissing] = useState('');
  const [refused, setRefused] = useState('');
  const aliases = hosts.map((host) => host.alias);
  const entry = sshAddress(text, aliases);
  // A name in the list may be written here too: Enter ticks it.
  const word = typedLogin(text);
  const unreadable = (value: string) =>
    typedLogin(value) && !sshAddress(value, aliases) && !aliases.includes(typedLogin(value))
      ? t(/\s-/.test(value) ? 'sshAddress.options' : 'find.other.unread')
      : '';
  // What is typed is checked with the others only once it is in the list.
  const waiting = word && !picked.has(word) && (unreadable(text) || t('find.other.waiting'));
  const added = async (alias: string) => {
    if (await choose(alias)) setText('');
    else setMissing(t('find.other.missing', { name: alias }));
  };
  return (
    <details className="find-other" open={!hosts.length || undefined}>
      <summary>{t('find.other')}</summary>
      <div className="form-grid one">
        <label>
          {t('find.other.login')}
          <input
            // While it holds anything, the form around it is not sent: it would be left out.
            ref={(input) => input?.setCustomValidity(waiting || '')}
            value={text}
            placeholder={t('common.example', { value: 'ssh alice@login.example.org' })}
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            aria-invalid={!!refused || undefined}
            onInvalid={(event) => {
              // The sentence under the field, not the browser's bubble.
              event.preventDefault();
              if (aliases.includes(word)) return void added(word);
              event.currentTarget.closest('details')!.open = true;
              event.currentTarget.focus();
              // It may have the focus already, and stand out of sight above the steps.
              event.currentTarget.scrollIntoView?.({ block: 'center' });
              setRefused(waiting || '');
            }}
            onChange={(event) => {
              setText(event.target.value);
              setMissing('');
              // What was pasted is whole already: if it cannot be read, that is said at once.
              const { inputType } = event.nativeEvent as InputEvent;
              setRefused(inputType === 'insertFromPaste' ? unreadable(event.target.value) : '');
            }}
            onBlur={() => setRefused((said) => said || unreadable(text))}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              // The form around it checks hosts, which this is not one of yet.
              event.preventDefault();
              event.currentTarget.checkValidity();
            }}
          />
          <FieldError text={refused} />
        </label>
        {entry && <NewHost entry={entry} where={where} use={() => void added(entry.alias)} />}
        {/* Under the button that was pressed, which may be the last thing in sight. */}
        <div ref={(line) => void (missing && line?.scrollIntoView?.({ block: 'center' }))}>
          <FieldError text={missing} />
        </div>
      </div>
    </details>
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
  // The login being typed; until it is in the list, its own steps come before checking the others.
  const [typed, setTyped] = useState('');
  const [failures, setFailures] = useState<Record<string, string>>({});
  // The connection made from each row that was added.
  const [added, setAdded] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // Escape asks before it drops the typed names.
  const kept = useKeepEdits(form, onClose);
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
              .filter(
                (host) =>
                  !host.code_host && !NOT_A_CLUSTER.test(host.alias) && !known.has(host.alias),
              )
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
  const looked = hosts.filter((host) => picked.has(host.alias) && !(host.alias in added));
  const listed =
    phase === 'pick' ? hosts : hosts.filter((host) => host.alias in rows || looked.includes(host));
  const done = looked.filter((host) => host.alias in rows).length;
  const chosenHosts = looked.filter((host) => {
    const row = rows[host.alias];
    return row && addable(row) && !(host.alias in added);
  });
  const chosenCloud = cloud.filter(
    (item) => picked.has(cloudKey(item.driver)) && !(cloudKey(item.driver) in added),
  );
  const chosen = chosenHosts.length + chosenCloud.length;
  const unreached =
    phase === 'results' ? looked.filter((h) => rows[h.alias]?.status === 'failed') : [];

  /** A host the reader has just written into ~/.ssh/config joins the list, ticked. */
  async function use(alias: string) {
    const next = await api<Choices>(`/discover?demo=${demo}`).catch(() => null);
    if (!next?.hosts.some((host) => host.alias === alias)) return false;
    setChoices(next);
    setPicked((now) => new Set([...now, alias]));
    // What was typed is in the list now: closing has nothing to ask about.
    delete form.current?.dataset.edited;
    primary.current?.focus();
    return true;
  }

  function toggle(key: string) {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    setPicked(next);
  }

  /**
   * A name typed for a host not yet added stays unsaved: neither a look nor a refused save
   * keeps it, though both send the form.
   */
  function keepNames(saved: Record<string, string> = added) {
    if (form.current && Object.keys(names).some((alias) => !(alias in saved)))
      form.current.dataset.edited = '';
  }

  async function look(these = looked) {
    keepNames();
    const controller = new AbortController();
    abort.current = controller;
    setPhase('looking');
    setError(null);
    const aliases = these.map((host) => host.alias);
    setRows((current) =>
      Object.fromEntries(Object.entries(current).filter(([alias]) => !aliases.includes(alias))),
    );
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
        result.failed.map((item) => [
          entries[item.index].key,
          item.error.code === 'source_exists' ? t('find.nameTaken') : formatMessage(item.error),
        ]),
      );
      setFailures(failed);
      const created = result.created.map((source) => source.id);
      // The service answers in the order it was asked, leaving out what it refused.
      const saved = entries.filter((entry) => !(entry.key in failed));
      const now = {
        ...added,
        ...Object.fromEntries(saved.map((entry, index) => [entry.key, created[index]])),
      };
      setAdded(now);
      // A refused refresh only delays the first collection to the service's next cycle.
      await Promise.allSettled(created.map((source_id) => api('/refresh', { source_id })));
      if (created.length) announceSources(created);
      // A host that did not answer keeps the dialog open, so that it is not forgotten.
      if (!result.failed.length && !looked.some((host) => rows[host.alias]?.status === 'failed'))
        return onClose();
      keepNames(now);
    } catch (reason) {
      setError(errorText(reason, 'error.save'));
      keepNames();
    }
    setPhase('results');
  }

  const busy = phase === 'looking' || phase === 'adding';
  // With nothing to look at, cloud keys are added straight away.
  const looks = phase === 'pick' && looked.length > 0;
  // With nothing left to add, the way on is to try the hosts that failed again.
  const retries = !looks && !chosen && unreached.length > 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (looks) void look();
    else if (chosen) void add();
    else if (retries) void look(unreached);
  }

  // Nothing is ticked: the button waits, and names what a tick is for.
  const waits = phase === 'pick' && !chosen && !looks && !retries;
  const label = waits
    ? t('find.lookNone')
    : looks
      ? t('find.look', { count: looked.length })
      : phase === 'looking'
        ? t('find.looking', { done, total: looked.length })
        : phase === 'adding'
          ? t('common.saving')
          : retries
            ? t('find.again')
            : t('find.add', { count: chosen });
  const idle = busy || !(looks || chosen || retries);
  const sourceOf = (key: string) => sources.find((source) => source.id === added[key]);
  const cloudRows = cloud.map((item) => {
    const key = cloudKey(item.driver);
    return (
      <li key={key}>
        <label className="find-pick">
          <input
            type="checkbox"
            checked={picked.has(key) && !(key in added)}
            disabled={busy || key in added}
            onChange={() => toggle(key)}
          />
          <strong>{item.name}</strong>
          <small>{t('find.cloudKey', { reference: item.credential.slice(4) })}</small>
        </label>
        <div className="find-what">
          {key in added && <Added source={sourceOf(key)} />}
          <FieldError text={failures[key]} />
        </div>
      </li>
    );
  });
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title" tabIndex={-1} ref={takeFocus}>
          {t('find.title')}
        </h2>
        <p>{t(phase === 'pick' ? 'find.lead' : 'find.leadDone', { where })}</p>
      </header>
      {kept}
      <form ref={form} onSubmit={submit}>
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
            const isAdded = host.alias in added;
            const offered = row && addable(row) && !isAdded;
            const failure = failures[host.alias];
            const failureId = `${ids}${host.alias}-failure`;
            return (
              <li key={host.alias}>
                <label className="find-pick">
                  <input
                    type="checkbox"
                    checked={
                      picked.has(host.alias) &&
                      !isAdded &&
                      (phase === 'pick' || phase === 'looking' || !!offered)
                    }
                    // In the results a tick takes a host out of what is added.
                    disabled={busy || isAdded || (phase === 'results' && !offered)}
                    onChange={() => toggle(host.alias)}
                  />
                  <strong>{host.alias}</strong>
                  <small className="muted">
                    {[
                      host.hostname,
                      phase === 'pick' && known.has(host.alias) && t('find.exists'),
                      phase === 'pick' && host.code_host && t('find.gitServer'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </label>
                <div className="find-what">
                  {isAdded && <Added source={sourceOf(host.alias)} />}
                  {phase === 'looking' && !row && (
                    <small>
                      <Loader2 size={12} className="spin" /> {t('find.row.looking')}
                    </small>
                  )}
                  {phase !== 'pick' && row && !isAdded && <Result row={row} />}
                  {phase !== 'pick' && offered && (
                    <label className="find-name toolbar">
                      {t('find.name')}
                      <input
                        aria-label={t('find.nameFor', { alias: host.alias })}
                        value={names[host.alias] ?? row.name}
                        maxLength={80}
                        required
                        disabled={busy}
                        aria-invalid={failure ? true : undefined}
                        aria-describedby={failure ? failureId : undefined}
                        onChange={(event) => {
                          setNames({ ...names, [host.alias]: event.target.value });
                          setFailures((now) => ({ ...now, [host.alias]: '' }));
                        }}
                      />
                    </label>
                  )}
                  {failure && (
                    <span id={failureId}>
                      <FieldError text={failure} />
                    </span>
                  )}
                </div>
              </li>
            );
          })}
          {cloudRows}
        </ul>
        {choices && phase === 'pick' && !demo && (
          <OtherHost
            hosts={hosts}
            picked={picked}
            where={where}
            busy={busy}
            text={typed}
            setText={setTyped}
            use={use}
          />
        )}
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
            <button type="button" className="button" data-leaves onClick={onBack}>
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
          {unreached.length > 0 && !retries && (
            <button type="button" className="button" onClick={() => void look(unreached)}>
              {t('find.again')}
            </button>
          )}
          <button
            type="button"
            // What was asked is done: another try is only for who wants it.
            className={retries && Object.keys(added).length ? 'button primary' : 'button'}
            onClick={onClose}
          >
            {t(Object.keys(added).length ? 'common.done' : 'common.cancel')}
          </button>
          {/* aria-disabled keeps the focus on the button while its label counts. */}
          <button
            ref={primary}
            className={
              (retries && Object.keys(added).length) || (phase === 'pick' && typed.trim())
                ? 'button'
                : 'button primary'
            }
            aria-disabled={idle || undefined}
          >
            {busy && <Loader2 className="spin" size={14} />}
            {label}
          </button>
        </footer>
      </form>
    </>
  );
}
