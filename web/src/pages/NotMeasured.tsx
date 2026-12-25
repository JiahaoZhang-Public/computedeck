import { notMeasured } from '../domain';
import { listText, t } from '../i18n';
import type { Instance } from '../types';
import { Named } from '../ui/board';

/** The running machines nobody measures, by name: an idle one among them would not be noticed. */
export function NotMeasured({ instances }: { instances: Instance[] }) {
  const names = notMeasured(instances).map((item) => item.name);
  if (!names.length) return null;
  const said =
    names.length > 3
      ? [...names.slice(0, 2), t('partial.others', { count: names.length - 2 })]
      : names;
  return (
    <p className="meta">
      <Named>{t('usage.notMeasured', { names: listText(said) })}</Named>
    </p>
  );
}
