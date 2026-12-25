import { useCopy } from './copy';
import { t } from './i18n';
import { addHostCommand } from './sshAddress';
import type { SshAddress } from './sshAddress';
import { Command } from './ui/Command';

/** The form field that holds a name offered by NewHost. */
export const NEW_HOST = 'new-host';

/**
 * For a login typed as `you@host`: the lines that make it a Host, the key it is entered with,
 * and the name to use then.
 */
export function NewHost({
  entry,
  where,
  use,
}: {
  entry: SshAddress;
  where: string;
  /** Absent once the field holds the name. */
  use?: () => void;
}) {
  const copy = useCopy();
  const line = (command: string) => (
    <Command
      text={command}
      label={t('sshAddress.copy')}
      copy={() => void copy?.(command, { kind: 'command' })}
    />
  );
  return (
    <div className="new-host">
      <p>{t('sshAddress.add', { name: entry.alias, where })}</p>
      {line(addHostCommand(entry))}
      <p>{t('sshAddress.then', { command: `ssh ${entry.alias}` })}</p>
      {line(`ssh-copy-id ${entry.alias}`)}
      <p>{t('sshAddress.noKey')}</p>
      {use ? (
        <button type="button" className="button" onClick={use}>
          {t('sshAddress.use', { name: entry.alias })}
        </button>
      ) : (
        // Told apart from a name the reader typed: this one may not be there yet.
        <input type="hidden" name={NEW_HOST} value={entry.alias} />
      )}
    </div>
  );
}
