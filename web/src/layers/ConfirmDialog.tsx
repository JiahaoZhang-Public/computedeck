import { useEffect, useId, useState } from 'react';
import { t } from '../i18n';
import { FocusView } from './Surface';

export interface ConfirmMore {
  /** What happens, where the question alone does not say. */
  detail?: string;
  /** Saying yes throws something away: so it is wherever the way out is "Keep". */
  danger?: boolean;
  /** A further thing saying yes may do, off until ticked. */
  option?: {
    label: string;
    /** What happens with it ticked, in place of `detail`. */
    detail: string;
    change: (ticked: boolean) => void;
  };
}

export function ConfirmDialog({
  title,
  outcome,
  keep,
  detail,
  danger = !keep,
  option,
  close,
  confirm,
}: ConfirmMore & {
  title: string;
  outcome: string;
  /** The way out, when "Keep" does not describe it. */
  keep?: string;
  close: () => void;
  confirm: () => void;
}) {
  const id = useId();
  const about = useId();
  const [ticked, setTicked] = useState(false);
  const says = ticked && option ? option.detail : detail;
  useEffect(() => {
    window.addEventListener('popstate', close);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('hashchange', close);
    };
  }, [close]);
  return (
    <FocusView labelledBy={id} close={close} initial="[data-safe]" className="confirm-dialog">
      <h2 id={id}>{title}</h2>
      {says && <p id={about}>{says}</p>}
      {option && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={ticked}
            onChange={(event) => {
              setTicked(event.target.checked);
              option.change(event.target.checked);
            }}
          />
          {option.label}
        </label>
      )}
      <footer className="modal-footer">
        <button type="button" className="button" data-safe onClick={close}>
          {keep ?? t('layer.keep')}
        </button>
        <button
          type="button"
          className={danger ? 'button danger' : 'button'}
          aria-describedby={says ? about : undefined}
          onClick={confirm}
        >
          {outcome}
        </button>
      </footer>
    </FocusView>
  );
}
