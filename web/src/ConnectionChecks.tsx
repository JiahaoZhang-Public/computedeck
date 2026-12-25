import { CheckCircle2, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { shown, useChecks, type CheckRow } from './sourceCheck';
import { useCopy } from './copy';
import { listText, t } from './i18n';
import { Command } from './ui/Command';
import { NextStepLine } from './ui/NextStepLine';
import type { Localized } from './types';

export interface Diagnostic {
  id: string;
  state: 'ok' | 'failed' | 'missing' | 'checking';
  command?: string;
  label: Localized;
  detail: Localized;
}

export function DiagnosticRows({ rows, edit }: { rows: CheckRow[]; edit?: () => void }) {
  const copy = useCopy();
  return (
    <ol className="checklist" aria-label={t('sources.checkSteps')}>
      {rows.map((row) => (
        <li key={row.id} className={row.state}>
          {row.state === 'checking' ? (
            <Loader2 size={16} className="spin" />
          ) : row.state === 'ok' ? (
            <CheckCircle2 size={16} />
          ) : row.state === 'failed' ? (
            <XCircle size={16} />
          ) : (
            <MinusCircle size={16} />
          )}
          <div>
            <strong>
              {row.label}{' '}
              <small className="check-state">{t(`sources.checkState.${row.state}`)}</small>
            </strong>
            {row.detail && <small>{row.detail}</small>}
            {row.raw && <small className="meta raw-error">{row.raw}</small>}
            {row.command && (
              <Command
                text={row.command}
                label={t('common.copyValue', { value: row.command })}
                copy={() => void copy?.(row.command!, { kind: 'command' })}
              />
            )}
            {row.step && <NextStepLine step={row.step} edit={edit} />}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function CheckList({
  rows,
  done,
  error,
  edit,
}: {
  rows: CheckRow[] | null;
  done: boolean;
  error: string | null;
  edit?: () => void;
}) {
  const failed = (rows ?? []).filter((row) => row.state === 'failed');
  return (
    <>
      {/* Says the result to a screen reader, which would not hear the rows change. */}
      <p className="sr-only" role="status">
        {error
          ? null
          : !done
            ? t('sources.checking')
            : failed.length
              ? t('sources.checkedFailed', { steps: listText(failed.map((row) => row.label)) })
              : t('sources.checkedOk')}
      </p>
      {rows && <DiagnosticRows rows={rows} edit={edit} />}
      {error ? (
        <p className="red-text" role="alert">
          {error}
        </p>
      ) : (
        !rows && (
          <p aria-hidden="true">
            <Loader2 size={16} className="spin" /> {t('sources.checking')}
          </p>
        )
      )}
    </>
  );
}

export function ConnectionChecks({
  sourceId,
  told = false,
}: {
  sourceId: string;
  /** The page already gives a command for this failure: the steps add no second one. */
  told?: boolean;
}) {
  const { rows, done, error } = useChecks(sourceId);
  const said = rows?.map(shown).map((row) => (told ? { ...row, command: undefined } : row));
  return <CheckList rows={said ?? null} done={done} error={error} />;
}
