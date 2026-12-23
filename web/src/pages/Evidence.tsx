import { useCallback } from 'react';
import { Loader2 } from 'lucide-react';
import { useCopy } from '../copy';
import type { useEvidence } from '../evidence';
import { t } from '../i18n';
import type { MessageKey } from '../i18n';

/** The button, what stopped it, and the last lines. Output is rendered as text only. */
export function JobOutput({
  evidence: { data, busy, error, read },
  withMemory,
}: {
  evidence: ReturnType<typeof useEvidence>;
  withMemory: boolean;
}) {
  const copy = useCopy()!;
  const toEnd = useCallback((node: HTMLPreElement | null) => {
    if (!node) return;
    // The last lines say how it ended: the box shows them, and the panel shows the box.
    node.scrollTop = node.scrollHeight;
    node.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const log = data?.log;
  const reasons = [...new Set([data?.log_reason, withMemory ? data?.memory_reason : null])];
  return (
    <section className="drawer-section">
      <div>
        {/* Not disabled while reading: the focus stays on it. */}
        <button
          type="button"
          className={data ? 'button' : 'button primary'}
          aria-disabled={busy || undefined}
          onClick={() => void read()}
        >
          {busy && <Loader2 size={14} className="spin" />}
          {data ? t('evidence.again') : t('evidence.show')}
        </button>
      </div>
      <div role="status">
        {busy ? (
          <p>{t('evidence.loading')}</p>
        ) : error ? (
          <p>{error}</p>
        ) : (
          reasons.map(
            (reason) =>
              reason && <p key={reason}>{t(`evidence.reason.${reason}` as MessageKey)}</p>,
          )
        )}
        {!busy && log && <span className="sr-only">{t('evidence.shown')}</span>}
      </div>
      {log && (
        <>
          <div className="drawer-title">
            <code className="drawer-id">{log.path}</code>
            <button
              type="button"
              className="link"
              aria-label={t('evidence.copy')}
              onClick={() => void copy(log.text)}
            >
              {t('common.copy')}
            </button>
          </div>
          <pre
            key={data.observed_at}
            ref={toEnd}
            className="config-preview"
            role="region"
            aria-label={t('evidence.output')}
            tabIndex={0}
          >
            {log.text}
          </pre>
          {log.truncated && <p className="panel-note">{t('evidence.truncated')}</p>}
        </>
      )}
    </section>
  );
}
