import { dateTime } from './format';
import { t } from './i18n';

/**
 * Copies a message to whoever can mend it: from the reader's side, so that it needs neither this
 * page nor the words on it, which speak to the reader.
 */
export function AskSomeone({
  name,
  down,
  error,
  read,
  command,
  refused,
  copy,
}: {
  /** What cannot be read, as its administrator knows it: "Cluster C · alice (cluster-c)". */
  name: string;
  /** It answers, and none of its nodes takes jobs. */
  down?: boolean;
  /** The words of the error. */
  error?: string | null;
  /** When it last worked; null for never, undefined where it is not known. */
  read?: string | null;
  /** Shows the same error in a terminal. */
  command?: string;
  /** The reader's key was refused. */
  refused?: boolean;
  copy?: (text: string) => unknown;
}) {
  const lines = [
    t(down ? 'ask.down' : 'ask.unread', { name }),
    error && t('ask.error', { error }),
    read !== undefined && (read ? t('ask.read', { time: dateTime(read) }) : t('ask.never')),
    command && t('ask.command', { command }),
    refused && t('ask.key'),
  ];
  return (
    <button
      type="button"
      className="link"
      onClick={() => void copy?.(lines.filter(Boolean).join('\n'))}
    >
      {t('connection.askSomeone')}
    </button>
  );
}
