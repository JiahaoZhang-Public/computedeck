import { useCopy } from '../copy';
import { t } from '../i18n';
import type { NextStep } from '../sourceHelp';
import { Command } from './Command';
import './board.css';

/** What to do about a failure: the sentence, then the command to run or the place to go. */
export function NextStepLine({
  step,
  edit,
  leave,
}: {
  step: NextStep;
  /** Opens the failing source's form. */
  edit?: () => void;
  /** Closes the layer this is in before its link leaves the page. */
  leave?: () => void;
}) {
  const copy = useCopy();
  const { command, link } = step;
  return (
    <>
      <p>
        {step.text}
        {link === 'edit'
          ? edit && (
              <>
                {' '}
                <button type="button" className="link" onClick={edit}>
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
      {command && (
        <Command
          text={command}
          label={t('common.copyValue', { value: command })}
          copy={() => void copy?.(command, { kind: 'command' })}
        />
      )}
    </>
  );
}
