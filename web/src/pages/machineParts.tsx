/** What the pages that show machines share: what is free on them, and reading them by itself. */
import type { ReactNode } from 'react';
import { t } from '../i18n';
import { counted, freeOnMachines, type Machine } from '../machines';
import { readingOff } from '../standing';
import type { Dashboard, Instance } from '../types';
import { Answer } from '../ui/board';
import { joined } from './JobRows';
import type { Ctx } from './shared';

/** What a list of machines is opened for: what is free on them now, or why that cannot be told. */
export function MachinesAnswer({
  data,
  machines,
  more = [],
}: {
  data: Dashboard;
  machines: Machine[];
  /** What else the page says beside the count. */
  more?: ReactNode[];
}) {
  const { free, gpus, known, why } = freeOnMachines(data, machines);
  const count = counted(machines);
  return (
    <div>
      {free > 0 ? (
        <Answer value={free}>{t('overview.free.answer', { count: free, value: '{value}' })}</Answer>
      ) : (
        // Without a GPU among them, how many there are is all there is to say.
        <p className="figure">
          {gpus ? t(known ? 'overview.free.none' : 'overview.free.unknown') : count}
        </p>
      )}
      <p className="muted">{joined([gpus && count, ...more])}</p>
      {!free && why && <p className="meta">{t(why)}</p>}
    </div>
  );
}

/** Turns automatic reading on for those of the machines that have it off. */
export function TurnOn({
  ctx,
  items,
  primary,
  several,
}: {
  ctx: Ctx;
  items: Instance[];
  primary?: boolean;
  /** Only where there is more than one: a single machine has the button in its own panel. */
  several?: boolean;
}) {
  const off = items.filter(readingOff);
  if (!off.length || (several && off.length === 1) || ctx.readOnly) return null;
  return (
    <button
      type="button"
      className={primary ? 'button primary' : 'button'}
      disabled={ctx.busy || ctx.demo}
      onClick={() => void ctx.readAutomatically(off)}
    >
      {t(off.length > 1 ? 'machine.turnOn.several' : 'machine.turnOn', { count: off.length })}
    </button>
  );
}
