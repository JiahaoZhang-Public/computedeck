// A module of its own: its words load with the pages that say them, not with the start page.
import { runDuration } from '../format';
import { t } from '../i18n';

/** "Running for 3 d 4 h"; seen running, not told when it started: at least that long. */
export function ranFor(run: { hours: number; origin: 'provider' | 'observed' }) {
  return t(run.origin === 'observed' ? 'cost.runningAtLeast' : 'cost.runningFor', {
    duration: runDuration(run.hours),
  });
}
