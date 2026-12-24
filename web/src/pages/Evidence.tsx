import { useCallback, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { useCopy } from '../copy';
import type { useEvidence } from '../evidence';
import { logCommand } from '../jobCommands';
import { t } from '../i18n';
import type { MessageKey } from '../i18n';
import { Command } from '../ui/Command';

/**
 * A job's last log lines, the line that says why it stopped marked and in view. Output is
 * rendered as text only.
 */
export function JobOutput({
  evidence: { data, busy, error, read },
  cluster,
  mark,
  title,
  login,
  following,
}: {
  evidence: ReturnType<typeof useEvidence>;
  cluster: string;
  /** The index of the line to mark. */
  mark?: number;
  /** Whose log, where the panel is about more than one job. */
  title?: string;
  /** How the cluster is reached from a terminal, for the lines not shown here. */
  login: string | null;
  /** The job still writes it. */
  following?: boolean;
}) {
  const copy = useCopy()!;
  // A log that was asked for is brought into view; one that loaded by itself is not, so that
  // the answer above it stays where the reader is looking.
  const asked = useRef(false);
  const show = useCallback((node: HTMLPreElement | null) => {
    if (!node) return;
    const line = node.querySelector('mark');
    node.scrollTop = line ? Math.max(0, line.offsetTop - node.clientHeight / 2) : node.scrollHeight;
    if (asked.current) node.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const log = data?.log;
  const reason = data?.log_reason;
  const rest = log?.truncated ? logCommand(login, log.path, !!following) : null;
  return (
    <section className="job-log">
      <div className="job-log-head">
        <h3>{title ?? t('evidence.title')}</h3>
        {log && (
          <button
            type="button"
            className="button"
            aria-label={t('evidence.copy')}
            onClick={() => void copy(log.text)}
          >
            {t('common.copy')}
          </button>
        )}
        {/* Not disabled while reading: the focus stays on it. */}
        <button
          type="button"
          className="button"
          aria-disabled={busy || undefined}
          onClick={() => {
            asked.current = true;
            read();
          }}
        >
          {busy && <Loader2 size={14} className="spin" />}
          {busy || data || error ? t('evidence.again') : t('evidence.show')}
        </button>
      </div>
      <div role="status">
        {busy ? (
          <p className="meta">{t('evidence.loading', { cluster })}</p>
        ) : error ? (
          <p>{error === t('evidence.error') ? error : t('evidence.failed', { reason: error })}</p>
        ) : (
          reason && <p className="meta">{t(`evidence.reason.${reason}` as MessageKey)}</p>
        )}
        {!busy && log && <span className="sr-only">{t('evidence.shown')}</span>}
      </div>
      {log && (
        <>
          <pre
            key={`${data.observed_at} ${mark ?? ''}`}
            ref={show}
            className="config-preview"
            role="region"
            aria-label={t('evidence.output')}
            tabIndex={0}
          >
            {log.text
              .replace(/\n$/, '')
              .split('\n')
              .map((line, index) => (
                <Line key={index} text={line} marked={index === mark} />
              ))}
          </pre>
          {log.truncated && (
            <p className="meta">
              {rest
                ? t('evidence.truncatedRest', { keys: following ? t('evidence.keys') : 'q' })
                : t('evidence.truncated')}
            </p>
          )}
          {rest && (
            <Command
              text={rest}
              label={t('job.command.copy', {
                what: t(following ? 'job.command.log' : 'job.command.logEnded'),
              })}
              copy={() => void copy(rest, { kind: 'command' })}
            />
          )}
        </>
      )}
    </section>
  );
}

/** A line is a block of its own, so that one that wraps is told from the next by its indent. */
function Line({ text, marked }: { text: string; marked: boolean }) {
  // A browser breaks a line after any hyphen, also inside "3e-5" and "--grid".
  const line = text
    .split(/(\S*-\S*)/)
    .map((part, index) => (index % 2 ? <i key={index}>{part}</i> : part));
  return marked ? (
    <mark>
      {line}
      {'\n'}
    </mark>
  ) : (
    <span>
      {line}
      {'\n'}
    </span>
  );
}
