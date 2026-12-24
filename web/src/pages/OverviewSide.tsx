import { Fragment, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../api';
import { ClockText } from '../data/ClockText';
import { money, duration } from '../format';
import { attentionText } from '../health';
import { dateTime, unwatched } from '../domain';
import { errorText, listText, locale, t, type Message } from '../i18n';
import { groupLabel } from '../groups';
import { routeHash } from '../routes';
import type { Attention, UsageRollups } from '../types';
import { Panel } from '../ui';
import { causeText, connectionName, shutText, stillCosts } from '../sourceHelp';
import { attentionTone } from '../standing';
import { periodTotal, type UsageTotal } from '../usage';
import { useRouteParam } from '../useRouteParam';
import { idleButHeld } from '../machines';
import { notCounted } from '../notCounted';
import { Named } from '../ui/board';
import type { Ctx } from './shared';

/** What the machines cost; nothing where none has a price. */
export function Spend({ ctx }: { ctx: Ctx }) {
  const priced =
    !!ctx.data.summary.spend?.priced || ctx.data.instances.some((item) => item.hourly_cost != null);
  return priced ? <SpendCard ctx={ctx} /> : null;
}

function SpendCard({ ctx }: { ctx: Ctx }) {
  const spend = ctx.data.summary.spend;
  const [week, setWeek] = useState<{ demo: boolean; rollups: UsageRollups } | null>(null);
  const latest = ctx.data.history.at(-1)?.at;
  useEffect(() => {
    let current = true;
    api<{ rollups: UsageRollups }>(`/history?hours=168&rollup=1&demo=${ctx.demo}`)
      .then(({ rollups }) => {
        if (current && rollups) setWeek({ demo: ctx.demo, rollups });
      })
      // The rate still shows; the Cost page says what is wrong with the history.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [ctx.demo, latest]);
  const rates = Object.entries(spend?.rates ?? {}).map(([currency, value]) =>
    money(value, currency),
  );
  // The same sum as on the Cost page.
  const total: UsageTotal | null = week?.demo === ctx.demo ? periodTotal(week.rollups, '7d') : null;
  const sums = total?.spendKnown
    ? Object.entries(total.spend).map(([currency, value]) => money(value, currency))
    : [];
  if (!rates.length && !sums.length) return null;
  const unread = (spend?.unpriced ?? []).filter(({ subject }) => subject.kind === 'source');
  // An idle one among these would not be under "Needs you".
  const unseen = unwatched(ctx.data, ctx.data.instances).length;
  const uncounted = [
    unread.length &&
      t('partial.silent', { names: listText(unread.map(({ subject }) => subject.name)) }),
    notCounted(ctx.data, ctx.data.instances),
  ].filter(Boolean);
  return (
    <Panel
      title={t('overview.spend')}
      className="spend-card"
      actions={
        <a className="link" href={routeHash('usage')}>
          {t('overview.spend.details')}
        </a>
      }
    >
      {rates.length > 0 && (
        <>
          <p>
            <strong className="figure">
              {rates.map((text, index) => (
                <Fragment key={index}>
                  {index > 0 && t('overview.and')}
                  {text}
                </Fragment>
              ))}
            </strong>
          </p>
          <p className="meta">{t('overview.spend.hourly')}</p>
        </>
      )}
      {sums.length > 0 && <p>{t('overview.spend.week', { spend: listText(sums) })}</p>}
      {rates.length > 0 && unseen > 0 && (
        <p>
          <a className="link" href={`${routeHash('cloud')}?use=unknown`}>
            {t('overview.spend.unseen', { count: unseen })}
          </a>
        </p>
      )}
      {uncounted.length > 0 && (
        <p className="meta">
          <Named>{uncounted.join(locale() === 'en' ? ' ' : '')}</Named>
        </p>
      )}
    </Panel>
  );
}

const code = (detail: Message | string) => (typeof detail === 'string' ? '' : detail.code);

/**
 * Whether the reader has to know. A rate limit or a provider's own fault ends by itself; a
 * cluster's outage is for its administrator, but the reader's jobs stand still.
 */
function theirs(item: Attention) {
  if (item.kind === 'cluster_degraded') return false;
  return !item.details.some(
    (detail) =>
      code(detail) === 'http_status' &&
      (Number((detail as Message).status) === 429 || Number((detail as Message).status) >= 500),
  );
}

/** A span of time that does not break between its number and its unit. */
const span = (seconds: number) => duration(seconds).replaceAll(' ', '\u00a0');

const sourceOf = (item: Attention, ctx: Ctx) =>
  item.subject.kind === 'source'
    ? ctx.data.sources.find((source) => source.id === item.subject.id)
    : undefined;

/** Whom it is about, by the name the Connections page uses. */
function nameOf(item: Attention, ctx: Ctx) {
  const source = sourceOf(item, ctx);
  if (item.kind === 'cluster_unavailable' && source)
    return groupLabel(ctx.groups, source.cluster_id);
  if (source) return connectionName(source, ctx.groups);
  return item.kind === 'notification_failed' ? String(item.message.channel) : item.subject.name;
}

/** One thing that needs the reader, as a sentence they can act on. */
function sentence(item: Attention, ctx: Ctx) {
  const name = nameOf(item, ctx);
  const source = sourceOf(item, ctx);
  if (source && (item.kind === 'source_failed' || item.kind === 'source_stale'))
    return causeText(source, name, ctx.nodes);
  if (item.kind === 'cluster_unavailable') return t('clusters.row.down', { name });
  const machine = ctx.data.instances.find((instance) => instance.id === item.subject.id);
  if (item.kind === 'instance_ssh_failed') return shutText(name, machine?.ssh_error);
  if (item.kind === 'instance_low_use') {
    const params = { name, duration: span(Number(item.message.minutes) * 60) };
    return machine?.hourly_cost && machine.currency
      ? t('overview.need.idlePaid', {
          ...params,
          price: money(machine.hourly_cost, machine.currency),
        })
      : t('overview.need.idle', params);
  }
  if (item.kind === 'notification_failed') return t('overview.need.alerts', { name });
  return attentionText(item, ctx.tools);
}

/** Under the sentence: what an unseen machine goes on costing, or who can end an outage. */
function hint(item: Attention, ctx: Ctx) {
  if (item.kind === 'cluster_unavailable') return t('overview.need.admin');
  const machine = ctx.data.instances.find((instance) => instance.id === item.subject.id);
  if (item.kind === 'instance_low_use') return machine && idleButHeld(machine) && t('machine.held');
  return item.kind === 'instance_ssh_failed' && machine ? stillCosts(machine) : null;
}

/** What the reader can fix or decide, each hidden until it changes. Nothing when there is none. */
export function Needs({ ctx }: { ctx: Ctx }) {
  const items = ctx.attention.filter(theirs);
  const active = items.filter((item) => !item.muted);
  const hidden = items.filter((item) => item.muted);
  const [busy, setBusy] = useState('');
  const hiddenAt = useRef(-Infinity);
  const [instance] = useRouteParam('instance');

  async function update(item: Attention, action: 'acknowledge' | 'clear', from: HTMLElement) {
    // Focus moves to the next item (or the previous one, or the place) once this one leaves.
    const row = from.closest('li');
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button');
    setBusy(item.key);
    try {
      await ctx.muteAttention(item, action);
      if (action === 'acknowledge')
        ctx.notify(t('attention.hiddenToast', { name: nameOf(item, ctx) }), 'ok', {
          label: t('layer.undo'),
          undo: true,
          run: () =>
            void ctx
              .muteAttention(item, 'clear')
              .catch((error) => ctx.notify(errorText(error, 'error.save'), 'error')),
        });
      else ctx.notify(t('attention.unmutedToast'));
      (next?.isConnected ? next : document.getElementById('attention'))?.focus();
    } catch (error) {
      ctx.notify(errorText(error, 'error.save'), 'error');
    } finally {
      setBusy('');
    }
  }

  const row = (item: Attention) => {
    const text = sentence(item, ctx);
    const can = !ctx.readOnly && item.mutable !== false;
    // An idle machine is a decision, not a fault; a reader without write access only looks.
    const verb =
      ctx.readOnly || ['instance_low_use', 'cluster_unavailable'].includes(item.kind)
        ? t('overview.open')
        : t('overview.fix');
    return (
      <li
        key={item.key}
        data-attention={item.key}
        className={
          item.action === 'instance' && instance === item.subject.id ? 'item selected' : 'item'
        }
      >
        {/* The cause stays with the row, so opening it keeps it in the diagnosis. */}
        <button
          className="item-open toolbar attention-open"
          onClick={() => ctx.openAttention(item)}
        >
          <span className="grow">
            <span className="attention-title">
              <span className={`dot ${attentionTone(item, ctx.data.sources)}`} aria-hidden="true" />
              <ClockText>{() => sentence(item, ctx)}</ClockText>
            </span>
            {!item.muted && hint(item, ctx) && <small>{hint(item, ctx)}</small>}
            {item.muted && (
              <small>
                {item.muted.state === 'snoozed'
                  ? t('attention.snoozedUntil', { time: dateTime(item.muted.until) })
                  : t('attention.untilChanges')}
              </small>
            )}
          </span>
          {!item.muted && <span className="button small">{verb}</span>}
        </button>
        {can &&
          (item.muted ? (
            <button
              className="button small"
              aria-label={t('attention.unmuteNamed', { title: text })}
              disabled={busy === item.key}
              onClick={(event) => void update(item, 'clear', event.currentTarget)}
            >
              {t('attention.unmute')}
            </button>
          ) : (
            <button
              className="icon-button attention-dismiss"
              disabled={busy === item.key}
              aria-label={t('attention.dismiss', { title: text })}
              title={t('attention.dismiss', { title: text })}
              onClick={(event) => {
                // The next row moves under the pointer: the second click of a double one is not
                // meant for it.
                if (event.detail && event.timeStamp - hiddenAt.current < 600) return;
                hiddenAt.current = event.timeStamp;
                void update(item, 'acknowledge', event.currentTarget);
              }}
            >
              <X size={16} />
            </button>
          ))}
      </li>
    );
  };

  const restore = hidden.length > 0 && (
    <details className="attention-muted">
      <summary className="meta">
        {hidden.length < 3
          ? t('attention.hidden', { names: listText(hidden.map((item) => nameOf(item, ctx))) })
          : t('attention.acknowledged', { count: hidden.length })}
      </summary>
      <ul className="list">{hidden.map(row)}</ul>
    </details>
  );
  if (!active.length && !restore) return null;
  return (
    // The place in the page is one element and what takes the focus another: Tab passes over
    // everything in a grid item that has a tabindex of -1.
    <div className="needs">
      <div id="attention" tabIndex={-1}>
        {active.length > 0 ? (
          <Panel title={t('overview.needs')} className="needs-card">
            <ul className="list">{active.map(row)}</ul>
            {restore}
          </Panel>
        ) : (
          restore
        )}
      </div>
    </div>
  );
}
