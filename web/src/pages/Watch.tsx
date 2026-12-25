import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from 'react';
import { BellPlus, BellRing } from 'lucide-react';
import { api } from '../api';
import { errorText, listText, t } from '../i18n';
import { useMedia } from '../layers/stack';
import { useConfirm } from '../layers/useConfirm';
import { failingIn } from '../notify';
import type { Watches } from '../notify';
import { routeHash } from '../routes';
import type { Ctx } from './shared';
import './watch.css';

const PATH = '/plugins/notify/watches';
// Loaded with the first page that shows one, like the other menus.
const Popover = lazy(async () => ({ default: (await import('../layers/Popover')).Popover }));

/** "Tell me when it ends": one message about one job, or about a whole array; a job that still
 * waits also gets one when it starts. */
export function WatchButton({
  sourceId,
  job,
  name,
  array,
  waits,
  primary,
  ctx,
}: {
  sourceId: string;
  /** The job's id, or the array's with its cluster in front. */
  job: string;
  name: string;
  array?: boolean;
  waits?: boolean;
  /** The one thing to do in the panel it stands in. */
  primary?: boolean;
  ctx: Ctx;
}) {
  const [confirm, confirmation] = useConfirm();
  const [state, setState] = useState<Watches | null>(null);
  const [busy, setBusy] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const whereId = useId();
  // Following and stopping can swap the control that was used for another one.
  const box = useRef<HTMLSpanElement>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    const done = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!done) return;
    if (document.activeElement === document.body)
      box.current?.querySelector<HTMLElement>('button, a')?.focus();
  });
  const tool = ctx.tools.find((item) => item.id === 'notify');
  const enabled = !!tool?.enabled && !ctx.demo && !ctx.readOnly;
  // Example data lists the watches the Notifications page shows, from the same place.
  const path = ctx.demo ? '/plugins/notify?demo=true' : PATH;
  const listed = enabled || (ctx.demo && !ctx.readOnly);
  const load = useCallback(
    () =>
      api<Watches>(path).then((next) => {
        setState(next);
        return next;
      }),
    [path],
  );
  useEffect(() => {
    // Without the list the button still works; the service says what is wrong.
    if (listed) load().catch(() => setState(null));
  }, [listed, load]);
  // A phone, like a browser on another machine, never sees this computer's pop-ups.
  const away = useMedia('(max-width: 37.49em)') || !!ctx.remote;

  const label = t(array ? 'watch.array' : waits ? 'watch.queued' : 'watch.job');
  // Not knowing the tools is not Notifications being absent: say so, and offer to read them.
  if (ctx.toolsPending === 'failed' && !ctx.readOnly)
    return (
      <button
        type="button"
        className="button"
        onClick={() =>
          ctx.notify(t('error.service'), 'error', {
            label: t('common.retry'),
            run: () => void ctx.reload(),
          })
        }
      >
        <BellPlus size={14} />
        {label}
      </button>
    );
  if (!tool || ctx.readOnly) return null;
  const watch = state?.watches.find((item) => item.job === job);
  // A notification shows where the service runs, so it is no use to a browser elsewhere.
  const desktop = !ctx.remote && (state?.desktop ?? true);
  const channels = state?.channels.filter((item) => item.kind !== 'desktop' || desktop) ?? [];
  const computer = t(away ? 'watch.server' : 'watch.thisComputer');
  const isDesktop = (id: string) =>
    state?.channels.find((item) => item.id === id)?.kind === 'desktop';
  const channelName = (id: string) =>
    isDesktop(id) ? computer : (state?.channels.find((item) => item.id === id)?.name ?? id);
  const choices = [
    ...channels.map((item) => ({ id: item.id, name: channelName(item.id), channels: [item.id] })),
    ...(desktop && !channels.some((item) => item.kind === 'desktop')
      ? [{ id: '', name: computer, channels: [] as string[] }]
      : []),
  ];

  const named = (ids: string[]) => listText(ids.length ? ids.map(channelName) : [computer]);
  // A place whose last message did not arrive says so before it is chosen.
  const failing = state?.failing ?? failingIn(state?.log ?? []);
  // Say where a message would not reach: it goes only to the computer the reader is not at.
  const unseen =
    away &&
    (watch
      ? watch.channels.every(isDesktop)
      : !state?.channels.some((item) => item.kind !== 'desktop'));
  const refuse = () =>
    ctx.notify(t('toast.demoReadOnly'), 'info', {
      label: t('banner.demoOff'),
      run: ctx.toggleDemo,
    });

  async function run(action: () => Promise<void>) {
    // Not `disabled`, which would drop the focus: a second press is ignored here.
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
    }
    setBusy(false);
  }
  const add = (choice: (typeof choices)[number]) =>
    run(async () => {
      if (ctx.demo) return refuse();
      if (!enabled) {
        if (!(await confirm(t('watch.turnOn', { name }), t('toolbox.turnOn'), t('watch.notNow'))))
          return;
        await ctx.updateTool('notify', { enabled: true });
      }
      // Channels that were not known when the button was pressed are a choice to make first.
      if (!state && (await load()).channels.some((item) => item.kind !== 'desktop'))
        return ctx.notify(t('watch.choose'));
      await api(PATH, { source_id: sourceId, job, channels: choice.channels });
      await load();
      ctx.notify(t(waits ? 'watch.addedQueued' : 'watch.added', { name, channel: choice.name }));
    });
  const stop = (id: string) =>
    run(async () => {
      if (ctx.demo) return refuse();
      await api(`${PATH}/${encodeURIComponent(id)}`, {}, 'DELETE');
      await load();
    });

  const style = primary ? 'button primary' : 'button';
  const button = (
    <button
      type="button"
      className={style}
      aria-disabled={busy || undefined}
      onClick={() => void add(choices[0])}
    >
      <BellPlus size={14} />
      {label}
    </button>
  );
  const will = array ? 'watch.will.array' : waits ? 'watch.will.queued' : 'watch.will';
  // Once asked for, the button becomes a sentence: who will tell, and the way back.
  const told = watch && (
    <span className="watch-on">
      <BellRing size={14} aria-hidden="true" />
      <span>{unseen ? t('watch.only') : t(will, { channel: named(watch.channels) })}</span>
      <button
        type="button"
        className="button"
        aria-disabled={busy || undefined}
        onClick={() => void stop(watch.id)}
      >
        {t('notify.turnOff')}
      </button>
    </span>
  );
  const addPhone = (
    <a className="link" href={routeHash('notify')}>
      {t('watch.addPhone')}
    </a>
  );
  return (
    <span ref={box} style={{ display: 'contents' }}>
      {confirmation}
      {unseen && !watch && (
        <p className="meta job-second">
          {t('watch.only')} {addPhone}
        </p>
      )}
      {told ? (
        told
      ) : choices.length === 1 || ctx.demo ? (
        // In the example the first press says that it is read-only, not a choice after it.
        button
      ) : !choices.length ? (
        <a className={style} href={routeHash('notify')}>
          <BellPlus size={14} />
          {label}
        </a>
      ) : (
        <>
          <button
            type="button"
            className={style}
            aria-haspopup="dialog"
            aria-expanded={!!anchor}
            aria-disabled={busy || undefined}
            onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
          >
            <BellPlus size={14} />
            {label}
          </button>
          {anchor && (
            <Suspense>
              <Popover anchor={anchor} close={() => setAnchor(null)} labelledBy={whereId}>
                <div className="watch-where">
                  <strong id={whereId}>{t('watch.where')}</strong>
                  {choices.map((choice) => (
                    <button
                      key={choice.id || 'desktop'}
                      type="button"
                      onClick={() => {
                        setAnchor(null);
                        void add(choice);
                      }}
                    >
                      {choice.name}
                      {failing.includes(choice.id) && (
                        <span className="meta red-text">{t('watch.failing')}</span>
                      )}
                    </button>
                  ))}
                </div>
              </Popover>
            </Suspense>
          )}
        </>
      )}
      {unseen && watch && <p className="meta job-second">{addPhone}</p>}
    </span>
  );
}
