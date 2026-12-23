import { useCallback, useEffect, useRef, useState } from 'react';
import { BellPlus, BellRing } from 'lucide-react';
import { api } from '../api';
import { errorText, t } from '../i18n';
import { useConfirm } from '../layers/useConfirm';
import type { Watches } from '../notify';
import { routeHash } from '../routes';
import { LazyMenuButton } from './LazyMenu';
import type { Ctx } from './shared';

const PATH = '/plugins/notify/watches';

/** "Tell me when it ends": one message about one job, or about a whole array. */
export function WatchButton({
  sourceId,
  job,
  name,
  array,
  ctx,
}: {
  sourceId: string;
  /** The job's id, or the array's with its cluster in front. */
  job: string;
  name: string;
  array?: boolean;
  ctx: Ctx;
}) {
  const [confirm, confirmation] = useConfirm();
  const [state, setState] = useState<Watches | null>(null);
  const [busy, setBusy] = useState(false);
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
  const load = useCallback(
    () =>
      api<Watches>(PATH).then((next) => {
        setState(next);
        return next;
      }),
    [],
  );
  useEffect(() => {
    // Without the list the button still works; the service says what is wrong.
    if (enabled) load().catch(() => setState(null));
  }, [enabled, load]);

  const label = t(array ? 'watch.array' : 'watch.job');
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
  const choices = [
    ...channels.map((item) => ({ id: item.id, name: item.name, channels: [item.id] })),
    ...(desktop && !channels.some((item) => item.kind === 'desktop')
      ? [{ id: '', name: t('watch.thisComputer'), channels: [] as string[] }]
      : []),
  ];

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
      if (ctx.demo) {
        setState({ desktop: true, channels: [], watches: [{ id: job, name, job, channels: [] }] });
        return ctx.notify(t('watch.example'));
      }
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
      // The first one on this computer comes with a test, which the system may have hidden.
      ctx.notify(t(choice.id ? 'watch.added' : 'watch.tested', { name, channel: choice.name }));
    });
  const stop = (id: string) =>
    run(async () => {
      if (ctx.demo) return setState(null);
      await api(`${PATH}/${encodeURIComponent(id)}`, {}, 'DELETE');
      await load();
    });

  const button = (
    <button
      type="button"
      className="button"
      aria-pressed={watch ? true : undefined}
      aria-disabled={busy || undefined}
      title={watch && t('watch.stop')}
      onClick={() => void (watch ? stop(watch.id) : add(choices[0]))}
    >
      {watch ? <BellRing size={14} /> : <BellPlus size={14} />}
      {watch ? t('watch.on') : label}
    </button>
  );
  // One shape in every state, so React keeps the button, and with it the focus.
  return (
    <span ref={box} style={{ display: 'contents' }}>
      {confirmation}
      {watch || choices.length === 1 ? (
        button
      ) : !choices.length ? (
        <a className="button" href={routeHash('notify')}>
          <BellPlus size={14} />
          {label}
        </a>
      ) : (
        <LazyMenuButton
          label={label}
          items={choices.map((choice) => ({
            id: choice.id || 'desktop',
            label: choice.name,
            action: () => void add(choice),
          }))}
        />
      )}
    </span>
  );
}
