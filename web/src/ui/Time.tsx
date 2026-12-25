import { useId, useState } from 'react';
import { absoluteTime, calendarDate, clockTime, dateTime, relativeTime } from '../format';
import { t } from '../i18n';
import { useClock } from './clock';
import './display.css';

/** The time, or the date for another day; pressing it gives both and how long ago. */
export function Time({ value }: { value: string | null }) {
  const now = useClock();
  const disclosureId = useId();
  const [expanded, setExpanded] = useState(false);
  if (!value || !Number.isFinite(Date.parse(value))) return <span>{t('time.unknown')}</span>;
  const label =
    calendarDate(new Date(value)) === calendarDate(new Date(now))
      ? clockTime(Date.parse(value))
      : dateTime(value);
  return (
    <span className="display-time">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={disclosureId}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && expanded) {
            event.stopPropagation();
            setExpanded(false);
          }
        }}
      >
        <time dateTime={value}>{label}</time>
      </button>
      <span className="time-disclosure" id={disclosureId} hidden={!expanded}>
        {absoluteTime(value)} · {relativeTime(value, now)}
      </span>
    </span>
  );
}
