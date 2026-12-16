import { Copy } from 'lucide-react';
import { useCopy } from '../copy';
import { t } from '../i18n';
import type { NextStep } from '../sourceHelp';

/** One line under a failure: what to do, then the command to copy or the place to go. */
export function NextStepLine({
  step,
  className,
  edit,
  leave,
}: {
  step: NextStep;
  className?: string;
  /** Opens the failing source's form. */
  edit?: () => void;
  /** Closes the layer this line is in before its link leaves the page. */
  leave?: () => void;
}) {
  const copy = useCopy();
  const { command, link } = step;
  return (
    <p className={className}>
      {step.text}
      {command && (
        <>
          {' '}
          <span className="copyable">
            <code title={command}>{command}</code>
            <button
              className="icon-button"
              aria-label={t('common.copyValue', { value: command })}
              onClick={() => void copy?.(command, { kind: 'command' })}
            >
              <Copy size={12} />
            </button>
          </span>
        </>
      )}
      {link === 'edit'
        ? edit && (
            <>
              {' '}
              <button className="link" onClick={edit}>
                {t('common.configure')}
              </button>
            </>
          )
        : link && (
            <>
              {' '}
              <a className="link" href={`#/${link}`} onClick={leave}>
                {t(link === 'sources' ? 'nav.sources' : 'nav.toolbox')}
              </a>
            </>
          )}
    </p>
  );
}
