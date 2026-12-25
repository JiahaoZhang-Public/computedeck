import { useCallback, useEffect, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { api } from '../api';
import { ClockText } from '../data/ClockText';
import { relativeTime } from '../domain';
import { OUTCOME_LABELS } from '../events';
import { errorText, formatMessage, listText, t } from '../i18n';
import type { Message } from '../i18n';
import { useMedia } from '../layers/stack';
import { useConfirm } from '../layers/useConfirm';
import {
  bySlot,
  channelName,
  channelSummary,
  EVENT_LABELS,
  hasCostLimit,
  mend,
  notDelivered,
  readLimit,
  ruleName,
  sentTitle,
  serviceName,
  serviceOf,
  slotOf,
  slotRule,
  slotText,
} from '../notify';
import type { Channel, NotifyState, Rule, Slot } from '../notify';
import { useRefresh } from '../refresh';
import { routeHash } from '../routes';
import { Empty, Panel, Switch } from '../ui';
import { Named } from '../ui/board';
import { routeParams, setRouteParams } from '../useRouteParam';
import { useVisibleInterval } from '../useVisibleInterval';
import { LazyMenuButton } from './LazyMenu';
import { ChannelDialog } from './NotifyChannel';
import { CostLimits } from './NotifyCost';
import { RuleEditor } from './NotifyRule';
import type { Ctx } from './shared';
import { ToolsPending } from './ToolsPending';
import '../ui/board.css';
import './editor.css';
import './sources.css';
import './notify.css';

const BASE = '/plugins/notify';
/** Messages listed before "Show all". */
const RECENT = 3;
/** The page before the add-on is on: the same questions, nothing answered. */
const OFF: NotifyState = {
  channels: [],
  rules: [],
  watches: [],
  kinds: [],
  event_types: [],
  placeholders: [],
  log: [],
  ai_ready: false,
};

/** What a rule of its own reacts to, and where it is limited to. */
function ruleWhen(rule: Rule, clusters: (key: string) => string) {
  const events = rule.events.map((type) => {
    const label = EVENT_LABELS[type] ? t(EVENT_LABELS[type]) : type;
    if (type !== 'job.finished' || !rule.outcomes?.length) return label;
    // "A job fails" only when that is all of it: a rule that also tells of success lists both.
    if (slotOf({ ...rule, clusters: [], users: [], name_pattern: '', agent: false }) === 'failed')
      return t('notify.tell.failed');
    return t('notify.rule.filteredOutcomes', {
      event: label,
      outcomes: rule.outcomes
        .map((outcome) => (OUTCOME_LABELS[outcome] ? t(OUTCOME_LABELS[outcome]) : outcome))
        .join(t('common.listSeparator')),
    });
  });
  return [
    events.join(t('common.listSeparator')),
    rule.clusters.map(clusters).join(t('common.listSeparator')),
    rule.users.join(t('common.listSeparator')),
    rule.name_pattern,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What tells you, where it goes, and what was sent. */
export function NotifyPage({ ctx }: { ctx: Ctx }) {
  const [confirm, confirmation] = useConfirm();
  const [state, setState] = useState<NotifyState | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [said, setSaid] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ channel?: Channel; want?: Slot['id'] } | null>(null);
  const [editing, setEditing] = useState<{ item?: Rule } | null>(null);
  // The cost switch was pressed before there was an amount to watch.
  const [wanted, setWanted] = useState(false);
  const amounts = useRef<HTMLSpanElement>(null);
  const tool = ctx.tools.find((item) => item.id === 'notify');
  // A phone, like a browser on another machine, is not the computer ComputeDeck runs on.
  const away = useMedia('(max-width: 37.49em)') || !!ctx.remote;

  const load = useCallback(
    () =>
      api<NotifyState>(`${BASE}?demo=${ctx.demo}`)
        .then((next) => {
          setState(next);
          setError(null);
          return next;
        })
        .catch((reason) => {
          setError(errorText(reason, 'error.service'));
          return null;
        }),
    [ctx.demo],
  );
  const poll = useCallback(() => {
    if (tool?.enabled) return load().then(Boolean);
  }, [tool?.enabled, load]);
  useVisibleInterval(poll, 30000);
  useRefresh(poll);
  // A switch waits for the channel that the dialog adds; closed without one, it says so.
  const unsent = useRef(false);
  const { notify } = ctx;
  const closeDialog = useCallback(() => {
    setDialog(null);
    if (unsent.current) notify(t('notify.stillOff'), 'info');
    unsent.current = false;
  }, [notify]);
  // Coming from "Fix", the page starts at the channel that failed, which a phone shows further
  // down; from "tell me when a job ends", at that switch.
  const params = routeParams();
  const channel = params.get('channel');
  const asked = useRef(channel ? `channel:${channel}` : `rule:${params.get('rule')}`);
  const showAsked = useCallback((node: HTMLLIElement | null) => {
    if (!node || node.id !== asked.current) return;
    asked.current = '';
    node.scrollIntoView?.({ block: 'center' });
    node.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }, []);
  // "Add channel", chosen by that name in the search: a press of the button, where there is one.
  const addChannel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (channel !== 'new' || !addChannel.current) return;
    setRouteParams({ channel: null });
    addChannel.current.focus();
    addChannel.current.click();
  });

  if (ctx.toolsPending) return <ToolsPending ctx={ctx} />;
  if (!tool)
    return (
      <Panel>
        <Empty
          title={t('notify.off')}
          text={t('notify.offHint')}
          action={
            <a className="button primary" href={routeHash('toolbox')}>
              {t('nav.toolbox')}
            </a>
          }
        />
      </Panel>
    );
  const shown = tool.enabled ? state : OFF;
  if (!shown) return <Panel>{error ? <p className="panel-note red">{error}</p> : null}</Panel>;

  // The buttons look as usual on example data; pressing one says why nothing happens.
  function blocked() {
    if (ctx.demo)
      ctx.notify(t('toast.demoReadOnly'), 'info', {
        label: t('banner.demoOff'),
        run: ctx.toggleDemo,
      });
    return ctx.demo;
  }
  /** What the service holds, switching the add-on on first where it is off. */
  async function ready() {
    if (tool!.enabled) return state;
    // The empty page stays while the service answers: replacing it would drop the focus.
    setState(OFF);
    try {
      await ctx.updateTool('notify', { enabled: true });
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
      return null;
    }
    return load();
  }
  async function send(path: string, body: unknown, method?: 'PUT' | 'DELETE') {
    try {
      await api(path, body, method);
      return true;
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
      return false;
    } finally {
      await load();
    }
  }
  async function open(next: { channel?: Channel; want?: Slot['id'] }) {
    if (blocked() || !(await ready())) return;
    setDialog(next);
  }
  /** A switch: on without a place to send asks where first, and creates nothing by itself. */
  async function toggle(slot: Slot, rule: Rule | undefined, enabled: boolean) {
    if (blocked() || busy) return;
    const typed = [...(amounts.current?.querySelectorAll('input') ?? [])];
    if (
      slot.id === 'cost' &&
      enabled &&
      !hasCostLimit(ctx.data) &&
      !typed.some((field) => readLimit(ctx.data, field.value, field.name).limit)
    ) {
      setWanted(true);
      typed[0]?.focus();
      return;
    }
    setWanted(false);
    setBusy(true);
    const now = await ready();
    if (now && rule) await keep(rule, enabled);
    else if (now?.channels.length)
      await send(
        `${BASE}/rules`,
        slotRule(
          slot,
          now.channels.map((channel) => channel.id),
        ),
      );
    else if (now) {
      unsent.current = true;
      setDialog({ want: slot.id });
    }
    setBusy(false);
  }
  async function keep(rule: Rule, enabled: boolean) {
    const { id, ...body } = rule;
    await send(`${BASE}/rules/${encodeURIComponent(id)}`, { ...body, enabled }, 'PUT');
  }

  const channelNames = (ids: string[]) =>
    listText(
      ids.map((id) => channelName(id, shown.channels.find((item) => item.id === id)?.name, away)),
    );
  const clusterName = (key: string) => ctx.groups.find((group) => group.key === key)?.label ?? key;
  /** Why the last message to a channel did not arrive. */
  const failureOf = (channel: Channel) => {
    const item = ctx.attention.find(
      (item) => item.kind === 'notification_failed' && item.key.endsWith(`:${channel.id}`),
    );
    const last = shown.log.find(
      (row) => row.channel === channel.id && ['sent', 'failed'].includes(row.status),
    );
    const error = item?.message.error as Message | undefined;
    const logged = last?.status === 'failed' ? last.error : undefined;
    // The log keeps what the reminder leaves out, such as what could not be read.
    return error && logged?.code !== error.code ? error : (logged ?? undefined);
  };
  async function test(channel: Channel) {
    if (blocked()) return;
    setSaid('');
    const name = channelName(channel.id, channel.name, away);
    try {
      await api(`${BASE}/channels/${encodeURIComponent(channel.id)}/test`, {});
      ctx.notify(t('notify.testSent', { name }));
    } catch (reason) {
      // Said at the channel, where it can be fixed; no second message elsewhere.
      const why = errorText(reason, 'error.save');
      setSaid(notDelivered(why));
    }
    await load();
    // A failed delivery is reported on the other pages too.
    await ctx.reload();
  }

  const { slots, others } = bySlot(shown.rules);
  const watches = shown.watches ?? [];
  const slotLabel = (rule: Rule) => {
    const item = slots.find((item) => item.rule === rule);
    return item ? slotText(item.slot) : ruleName(rule.name);
  };
  async function removeRule(rule: Rule) {
    const name = slotLabel(rule);
    if (blocked()) return;
    if (await confirm(t('notify.removeConfirm', { name }), t('layer.removeNamed', { name })))
      await send(`${BASE}/rules/${encodeURIComponent(rule.id)}`, {}, 'DELETE');
  }
  /** Names what sends there before asking; what sends only there goes with it. */
  async function removeChannel(channel: Channel) {
    if (blocked()) return;
    const name = channelName(channel.id, channel.name, away);
    const using = [
      ...shown!.rules.map((rule) => ({ name: slotLabel(rule), channels: rule.channels })),
      ...watches.map((watch) => ({
        name: t('notify.reminderFor', { name: watch.name }),
        channels: watch.channels,
      })),
    ].filter((item) => item.channels.includes(channel.id));
    const quoted = (items: typeof using) => listText(items.map((item) => `“${item.name}”`));
    const dropped = using.filter((item) => item.channels.length === 1);
    const detail = !using.length
      ? undefined
      : dropped.length === using.length
        ? t('notify.usedBy.only', { rules: quoted(using), count: using.length })
        : dropped.length
          ? t('notify.usedBy.dropped', { rules: quoted(using), dropped: quoted(dropped) })
          : t('notify.usedBy.kept', { rules: quoted(using) });
    if (
      await confirm(
        t('notify.removeConfirm', { name }),
        t('layer.removeNamed', { name }),
        undefined,
        {
          detail,
        },
      )
    )
      await send(
        `${BASE}/channels/${encodeURIComponent(channel.id)}${using.length ? '?detach=true' : ''}`,
        {},
        'DELETE',
      );
  }

  const menu = (name: string, onEdit: () => void, onRemove: () => void) => (
    <LazyMenuButton
      className="icon-button"
      aria-label={t('routes.actions', { name })}
      items={[
        { id: 'edit', label: t('common.edit'), action: onEdit },
        { id: 'remove', label: t('common.remove'), action: onRemove },
      ]}
    >
      <Ellipsis size={16} />
    </LazyMenuButton>
  );
  const unwatched = shown.unwatched ?? [];
  /** A switch, and ⋯ once there is something to change. */
  const row = (key: string, label: string, rule: Rule | undefined, meta: string, slot?: Slot) => (
    <li key={key} id={`rule:${key}`} ref={showAsked} className="notify-rule">
      <div className="grow">
        {slot?.id === 'cost' ? (
          <div>
            {/* Not <strong>, which takes a line of its own here: the amount completes it. */}
            <b>{label}</b>
            {rule?.agent && <span className="tag">AI</span>}{' '}
            <CostLimits
              ctx={ctx}
              fields={amounts}
              asked={wanted}
              blocked={blocked}
              onSaved={() => wanted && void toggle(slot, rule, true)}
            />
          </div>
        ) : (
          <strong>
            {label}
            {rule?.agent && <span className="tag">AI</span>}
          </strong>
        )}
        {meta && <span className="meta">{meta}</span>}
        {slot?.id === 'idle' && (
          <span className="meta">
            <a className="link" href={routeHash('settings')}>
              {t('notify.idle.limit', {
                threshold: ctx.data.low_use_settings?.threshold ?? 10,
                minutes: ctx.data.low_use_settings?.window_minutes ?? 60,
              })}
            </a>
          </span>
        )}
        {slot?.id === 'idle' && unwatched.length > 0 && (
          <span className="meta">
            <Named>
              {t('notify.unwatched', {
                names: listText(
                  unwatched.length > 3
                    ? [
                        ...unwatched.slice(0, 2),
                        t('partial.others', { count: unwatched.length - 2 }),
                      ]
                    : unwatched,
                ),
              })}
            </Named>
          </span>
        )}
      </div>
      {ctx.readOnly ? (
        <span className="meta">{t(rule?.enabled ? 'common.on' : 'common.off')}</span>
      ) : (
        <div className="notify-actions">
          <Switch
            label=""
            name={label}
            // Never disabled while saving: a disabled switch would drop the focus.
            checked={!!rule?.enabled}
            onChange={(enabled) =>
              slot ? void toggle(slot, rule, enabled) : !blocked() && void keep(rule!, enabled)
            }
          />
          {rule
            ? menu(
                label,
                () => !blocked() && setEditing({ item: rule }),
                () => void removeRule(rule),
              )
            : shown.rules.length > 0 && <span className="notify-space" />}
        </div>
      )}
    </li>
  );
  const log = all ? shown.log : shown.log.slice(0, RECENT);
  const failing = new Set(shown.channels.filter(failureOf).map((channel) => channel.id));
  const phone = shown.channels.some((channel) => channel.kind !== 'desktop');

  return (
    <div className="settings notify">
      {confirmation}
      {dialog && (
        <ChannelDialog
          state={shown}
          channel={dialog.channel}
          want={dialog.want}
          limit={hasCostLimit(ctx.data)}
          failing={
            dialog.channel && failureOf(dialog.channel)
              ? t('notify.lastFailed', { error: formatMessage(failureOf(dialog.channel)) })
              : undefined
          }
          away={away}
          close={closeDialog}
          changed={async () => {
            unsent.current = false;
            await load();
            await ctx.reload();
          }}
        />
      )}
      <Panel
        title={t('notify.rules')}
        actions={
          !ctx.readOnly &&
          !!shown.channels.length && (
            <button className="button small" onClick={() => !blocked() && setEditing({})}>
              {t('notify.addRule')}
            </button>
          )
        }
      >
        {editing && (
          <RuleEditor
            key={editing.item?.id ?? 'new'}
            state={shown}
            rule={editing.item}
            ctx={ctx}
            away={away}
            onDone={(saved) => {
              setEditing(null);
              if (saved) void load();
            }}
          />
        )}
        <ul className="notify-list">
          {slots.map(({ slot, rule }) =>
            row(
              slot.id,
              t(slot.label),
              rule,
              rule ? `→\u00a0${channelNames(rule.channels)}` : '',
              slot,
            ),
          )}
          {others.map((rule) =>
            row(
              rule.id,
              ruleName(rule.name),
              rule,
              `${ruleWhen(rule, clusterName)} →\u00a0${channelNames(rule.channels)}`,
            ),
          )}
        </ul>
        {watches.length > 0 && (
          <>
            <h3 className="meta">{t('notify.reminders')}</h3>
            <ul className="notify-list">
              {watches.map((watch) => (
                <li key={watch.id}>
                  <div className="grow">
                    <strong>{watch.name}</strong>
                    <span className="meta">
                      {t(watch.starts ? 'notify.whenItStarts' : 'notify.whenItEnds')}{' '}
                      {`→\u00a0${channelNames(watch.channels)}`}
                    </span>
                  </div>
                  {!ctx.readOnly && (
                    <button
                      className="button small"
                      aria-label={t('notify.turnOffNamed', { name: watch.name })}
                      onClick={() =>
                        !blocked() &&
                        void send(`${BASE}/watches/${encodeURIComponent(watch.id)}`, {}, 'DELETE')
                      }
                    >
                      {t('notify.turnOff')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
      <Panel
        title={t('notify.channels')}
        actions={
          !ctx.readOnly && (
            <button ref={addChannel} className="button small" onClick={() => void open({})}>
              {t('notify.addChannel')}
            </button>
          )
        }
      >
        {shown.channels.length ? (
          <ul className="notify-list">
            {shown.channels.map((channel) => {
              const name = channelName(channel.id, channel.name, away);
              const service = serviceName(serviceOf(channel), shown.kinds, away);
              const failure = failureOf(channel);
              const summary =
                channel.kind === 'desktop'
                  ? t('notify.service.desktop.hint')
                  : [name === service ? '' : service, channelSummary(channel)]
                      .filter(Boolean)
                      .join(' · ');
              return (
                <li key={channel.id} id={`channel:${channel.id}`} ref={showAsked}>
                  <div className="grow">
                    <strong>{name}</strong>
                    {summary && <span className="meta">{summary}</span>}
                    {failure && (
                      <span className="meta red-text">
                        {notDelivered(formatMessage(failure), mend(channel.kind, failure.code))}
                      </span>
                    )}
                  </div>
                  {!ctx.readOnly && (
                    <div className="notify-actions">
                      {failure && (
                        <button
                          className="button small"
                          aria-label={t('connections.fixNamed', { name })}
                          // Also on example data: what is wrong can be read, not saved.
                          onClick={() => setDialog({ channel })}
                        >
                          {t('connections.fix')}
                        </button>
                      )}
                      <button
                        className="button small"
                        aria-label={t('notify.testNamed', { name })}
                        onClick={() => void test(channel)}
                      >
                        {t('notify.test')}
                      </button>
                      {menu(
                        name,
                        () => void open({ channel }),
                        () => void removeChannel(channel),
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="meta">{t('notify.noChannels')}</p>
        )}
        {(shown.channels.length > 0 || !phone) && !ctx.readOnly && (
          <p className="meta">
            {!phone && t('notify.phoneHint')}
            {!phone && shown.channels.length > 0 && <br />}
            {shown.channels.length > 0 && t('notify.testHint')}
          </p>
        )}
        {shown.channels.length > 0 && <p className="meta">{t('notify.awake')}</p>}
        {/* Last: the card's name stands on the line of what comes first. */}
        <p className="sr-only" role="status">
          {said}
        </p>
      </Panel>
      {shown.log.length > 0 && (
        <Panel title={t('notify.log')}>
          <ul className="notify-list">
            {log.map((entry) => {
              const gathered = entry.status === 'grouped' || entry.status === 'suppressed';
              // The reason is said at the channel while it keeps failing.
              const reason = entry.error && !failing.has(entry.channel ?? '') && entry.error;
              return (
                <li key={entry.id}>
                  <div className="grow">
                    <span>{sentTitle(entry)}</span>
                    <span className="meta">
                      <ClockText>{() => relativeTime(entry.at)}</ClockText>
                      {' · '}
                      {channelName(entry.channel, entry.channel_name, away)}
                      {entry.count && entry.channel && !gathered && !entry.about?.tasks
                        ? ` · ${t('notify.groupCount', { count: entry.count })}`
                        : ''}
                      {entry.notes?.length
                        ? ` · ${entry.notes.join(t('common.listSeparator'))}`
                        : ''}
                    </span>
                    {reason && <span className="meta red-text">{formatMessage(reason)}</span>}
                  </div>
                  {/* A message that arrived needs no mark. */}
                  {entry.status !== 'sent' && (
                    <span className={entry.status === 'failed' ? 'meta red-text' : 'meta'}>
                      {gathered && entry.count
                        ? t(
                            entry.status === 'grouped'
                              ? 'notify.groupedCount'
                              : 'notify.suppressedCount',
                            { count: entry.count },
                          )
                        : t(`notify.status.${entry.status}`)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {shown.log.length > RECENT && !all && (
            <div>
              <button className="button small" onClick={() => setAll(true)}>
                {t('notify.showAll', { count: shown.log.length })}
              </button>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
