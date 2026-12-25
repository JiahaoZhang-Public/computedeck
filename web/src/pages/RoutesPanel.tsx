import { useConfirm } from '../layers/useConfirm';
import { routeParams, useRouteParam } from '../useRouteParam';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, Ref, RefObject } from 'react';
import { Ellipsis, Loader2 } from 'lucide-react';
import type { CollectionNode, RouteMode, Source } from '../types';
import { api } from '../api';
import { useCopy } from '../copy';
import { errorText, formatMessage, listText, t } from '../i18n';
import { FieldError, useFieldErrors, useKeepEdits } from '../formParts';
import { sshHostHint, useSshHosts } from '../sshHosts';
import { Panel } from '../ui';
import { Command } from '../ui/Command';
import { takeFocus } from '../takeFocus';
import '../ui/board.css';
import { LazyMenuButton } from './LazyMenu';
import type { Ctx } from './shared';
import { where } from './util';
import './editor.css';
import './sources.css';

const MODES: RouteMode[] = ['jump', 'collect'];
/** Destinations named on one line before the rest are counted. */
const NAMED = 4;

const routeMode = (node: CollectionNode | undefined): RouteMode =>
  node?.mode === 'jump' ? 'jump' : 'collect';

/** Why a route last failed, and the command that shows whether that is mended. */
function Fault({ node, step }: { node: CollectionNode; step: string }) {
  const copy = useCopy();
  const command = `ssh ${node.ssh_alias}`;
  return (
    <>
      <p className="red-text" role="alert">
        {formatMessage(node.error!)}
      </p>
      <p>{step}</p>
      <Command
        text={command}
        label={t('common.copyValue', { value: command })}
        copy={() => void copy?.(command, { kind: 'command' })}
      />
    </>
  );
}

/**
 * A route saved just now that did not answer. It is there already, so nothing here says Cancel:
 * what a connection offers after a failed check is offered instead.
 */
function Unreached({
  ref,
  node,
  busy,
  onChange,
  onClose,
  onAgain,
}: {
  ref: Ref<HTMLDivElement>;
  node: CollectionNode;
  busy: boolean;
  onChange: () => void;
  onClose: () => void;
  onAgain: () => void;
}) {
  return (
    <div
      ref={ref}
      data-route={node.id}
      className="inline-editor"
      onKeyDown={(event) => event.key === 'Escape' && onClose()}
    >
      <div className="route-fault">
        <p role="status" tabIndex={-1} ref={takeFocus}>
          <strong>{t('routes.notReached')}</strong>
        </p>
        {node.error && <Fault node={node} step={t('routes.fix.again')} />}
      </div>
      {/* Three buttons are more than a phone has room for on one line. */}
      <footer className="toolbar">
        <button type="button" className="button" onClick={onChange}>
          {t('common.edit')}
        </button>
        <button type="button" className="button" onClick={onClose}>
          {t('common.close')}
        </button>
        {/* aria-disabled keeps the focus, and so Escape, while the check runs. */}
        <button
          type="button"
          className="button primary"
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : onAgain}
        >
          {busy && <Loader2 className="spin" size={14} />}
          {t('find.again')}
        </button>
      </footer>
    </div>
  );
}

function RouteEditor({
  form: fields,
  node,
  inUse,
  demo,
  hint,
  onDone,
}: {
  /** For the panel, which asks before another editor takes this one's place. */
  form: RefObject<HTMLFormElement | null>;
  node?: CollectionNode;
  /** Sources use the route, so its kind stays what they were saved with. */
  inUse: boolean;
  demo: boolean;
  /** What a route is, said where one is made. */
  hint: string;
  onDone: (saved?: CollectionNode) => void;
}) {
  const [mode, setMode] = useState<RouteMode>(node ? routeMode(node) : 'jump');
  const [busy, setBusy] = useState(false);
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const invalid = (name: string) => !!errors[name] || undefined;
  const hosts = useSshHosts(demo);
  const kept = useKeepEdits(fields, () => onDone());
  const first = useRef<HTMLInputElement>(null);
  // A dialog that closes as this opens hands the focus back to its button: take it after that.
  useEffect(() => {
    const timer = setTimeout(() => first.current?.focus());
    return () => clearTimeout(timer);
  }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const data = new FormData(target);
    const body = {
      name: String(data.get('name') ?? '').trim(),
      ssh_alias: String(data.get('ssh_alias') ?? '').trim(),
      command: String(data.get('command') ?? node?.command ?? '').trim() || 'computedeck',
      mode,
    };
    clear();
    setBusy(true);
    try {
      onDone(
        await api<CollectionNode>(
          node ? `/nodes/${encodeURIComponent(node.id)}` : '/nodes',
          body,
          node ? 'PUT' : 'POST',
        ),
      );
    } catch (reason) {
      refuse(reason, target);
      setBusy(false);
    }
  }
  return (
    <>
      {/* Outside the form, whose looks it would otherwise take. */}
      {kept}
      <form {...form} ref={fields} className="inline-editor" onSubmit={(event) => void save(event)}>
        {/* The route's last failure is here, in its editor, not on the list. */}
        {node?.error && (
          <div className="route-fault">
            <Fault node={node} step={t('routes.fix.step')} />
          </div>
        )}
        <p className="meta">{hint}</p>
        <div className="form-grid">
          <fieldset
            className="span-two choice-group route-kinds"
            disabled={inUse}
            aria-invalid={invalid('mode')}
          >
            <legend>{t('routes.form.kind')}</legend>
            {MODES.map((kind) => (
              <label key={kind} className="route-kind">
                <input
                  type="radio"
                  name="mode"
                  value={kind}
                  checked={mode === kind}
                  onChange={() => setMode(kind)}
                />
                <span>
                  <strong>{t(`routes.kind.${kind}`)}</strong>
                  <small>{t(`routes.kindHint.${kind}`)}</small>
                </span>
              </label>
            ))}
            {inUse && <small>{t('routes.form.kindLocked')}</small>}
            <FieldError text={errors.mode} />
          </fieldset>
          <label>
            {t('nodes.name')}
            <input
              ref={first}
              name="name"
              defaultValue={node?.name ?? ''}
              placeholder={t('nodes.namePlaceholder')}
              required
              maxLength={80}
              aria-invalid={invalid('name')}
            />
            <FieldError text={errors.name} />
          </label>
          <label>
            {t('source.form.sshAliasLabel')}
            <input
              name="ssh_alias"
              list="route-ssh-hosts"
              defaultValue={node?.ssh_alias ?? ''}
              placeholder={t('common.example', { value: 'lab-gateway' })}
              pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*"
              data-format={t('format.sshName')}
              required
              aria-invalid={invalid('ssh_alias')}
            />
            <FieldError text={errors.ssh_alias} />
            <datalist id="route-ssh-hosts">
              {hosts.map((host) => (
                <option key={host.alias} value={host.alias}>
                  {sshHostHint(host)}
                </option>
              ))}
            </datalist>
          </label>
          {mode === 'collect' && (
            <label className="span-two">
              {t('nodes.command')}
              <input
                name="command"
                defaultValue={node?.command ?? 'computedeck'}
                placeholder={t('common.example', { value: '~/.local/bin/computedeck' })}
                aria-invalid={invalid('command')}
              />
              <FieldError text={errors.command} />
            </label>
          )}
        </div>
        {rest && (
          <p className="form-error" role="alert">
            {rest}
          </p>
        )}
        <footer>
          <button type="button" className="button" onClick={() => onDone()}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {t('routes.form.save')}
          </button>
        </footer>
      </form>
    </>
  );
}

/** The machines some connections are reached through; most setups have none. */
export function RoutesPanel({ ctx, onChange }: { ctx: Ctx; onChange: () => Promise<void> }) {
  const [confirm, confirmation] = useConfirm();
  const [routeParam, setRouteParam] = useRouteParam('route');
  const [checking, setChecking] = useState<string | null>(null);
  // Saved just now and not reached: said so, in place of a form that reads as if nothing was.
  const [unreached, setUnreached] = useState<string | null>(null);
  const editor = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const editing =
    routeParam === 'new'
      ? {}
      : routeParam
        ? { node: ctx.nodes.find((node) => node.id === routeParam) }
        : null;
  const using = (id: string) => ctx.data.sources.filter((source) => (source.node ?? '') === id);
  /** Each cluster or platform once, however many logins it has. */
  const destinations = (sources: Source[]) => [
    ...new Set(
      sources.map(
        (source) =>
          ctx.groups.find((group) => group.sources.includes(source))?.label ?? source.name,
      ),
    ),
  ];
  function use(node: CollectionNode) {
    const names = destinations(using(node.id));
    if (!names.length) return t('routes.unused');
    const shown =
      names.length > NAMED
        ? `${listText(names.slice(0, NAMED))} ${t('summary.more', { count: names.length - NAMED })}`
        : listText(names);
    return t(`routes.use.${routeMode(node)}`, { names: shown });
  }

  const close = () => {
    setUnreached(null);
    setRouteParam('');
  };
  /** Another editor takes the place of this one: what was typed there is asked about first. */
  async function open(id: string) {
    if (id !== routeParam && editor.current?.dataset.edited !== undefined) {
      const options = { danger: true };
      if (!(await confirm(t('form.discard'), t('form.discardYes'), t('form.keep'), options)))
        return;
    }
    setUnreached(null);
    setRouteParam(id);
  }

  async function check(node: CollectionNode, saved = false) {
    setChecking(node.id);
    try {
      const result = await api<CollectionNode>(`/nodes/${encodeURIComponent(node.id)}/check`, {});
      if (result.status === 'ok')
        ctx.notify(
          routeMode(result) === 'jump'
            ? t('routes.checkedJump', { name: node.name })
            : t('nodes.checked', { name: node.name, version: result.version ?? '' }),
        );
      await onChange();
      // The answer may come late: the reader may have moved on, to another editor or page.
      const here = window.location.hash.startsWith('#/sources');
      if (result.status === 'ok') {
        if (summary.current?.dataset.route === node.id) close();
      } else if (here && !routeParams().get('route')) {
        // What went wrong is said where it is put right, and is gone with the route.
        setUnreached(saved ? node.id : null);
        setRouteParam(node.id);
      }
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
    } finally {
      setChecking(null);
    }
  }
  async function remove(node: CollectionNode) {
    if (!(await confirm(t('notify.removeConfirm', { name: node.name }), t('layer.removeNode'))))
      return;
    try {
      await api(`/nodes/${encodeURIComponent(node.id)}`, {}, 'DELETE');
      // Its editor goes with it, rather than turning into one for a new route.
      if (routeParams().get('route') === node.id) close();
      await onChange();
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
    }
  }
  const fixed = ctx.demo || ctx.readOnly;

  return (
    <Panel
      id="routes"
      title={t('routes.title')}
      actions={
        !fixed &&
        routeParam !== 'new' && (
          <button className="button small" onClick={() => void open('new')}>
            {t('routes.add')}
          </button>
        )
      }
    >
      {confirmation}
      {editing &&
        !fixed &&
        (editing.node && editing.node.id === unreached ? (
          <Unreached
            key={editing.node.id}
            ref={summary}
            node={editing.node}
            busy={checking === editing.node.id}
            onChange={() => setUnreached(null)}
            onClose={close}
            onAgain={() => void check(editing.node!, true)}
          />
        ) : (
          <RouteEditor
            key={editing.node?.id ?? 'new'}
            form={editor}
            node={editing.node}
            inUse={!!editing.node && using(editing.node.id).length > 0}
            demo={ctx.demo}
            hint={t('routes.hint', { where: where(ctx) })}
            onDone={(saved) => {
              if (!saved) return close();
              // The editor closes once the route is on the list: the page drops this panel
              // while it has neither, and what is known of the check with it.
              void onChange().then(() => {
                close();
                return check(saved, true);
              });
            }}
          />
        ))}
      <ul className="routes">
        {ctx.nodes.map((node) => (
          <li key={node.id}>
            <span>
              <strong title={node.ssh_alias}>{node.name}</strong>
              <small className="meta">{use(node)}</small>
            </span>
            {checking === node.id ? (
              <Loader2 size={16} className="spin" aria-label={t('sources.checking')} />
            ) : (
              node.status === 'error' && (
                <>
                  <span className="red-text">{t('status.error')}</span>
                  {!fixed && (
                    <button
                      type="button"
                      className="button small"
                      aria-label={t('connections.fixNamed', { name: node.name })}
                      onClick={() => void open(node.id)}
                    >
                      {t('connections.fix')}
                    </button>
                  )}
                </>
              )
            )}
            {!fixed && (
              <LazyMenuButton
                className="icon-button"
                aria-label={t('routes.actions', { name: node.name })}
                items={[
                  {
                    id: 'test',
                    label: t('sources.testConnection'),
                    disabled: checking === node.id,
                    action: () => void check(node),
                  },
                  { id: 'edit', label: t('common.edit'), action: () => void open(node.id) },
                  { id: 'remove', label: t('common.remove'), action: () => void remove(node) },
                ]}
              >
                <Ellipsis size={16} />
              </LazyMenuButton>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
