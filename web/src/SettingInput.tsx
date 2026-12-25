import type { SettingField } from './types';
import type { Values } from './settingValues';
import { FieldError, FieldSwitch } from './formParts';
import { localized, t } from './i18n';
import { SecretInput } from './SecretInput';

/** One input for a setting a plugin or channel declares, with what was refused about it. */
export function SettingInput({
  field,
  value,
  error,
  choiceLabel,
}: {
  field: SettingField;
  value: Values[string];
  error?: string;
  /** A select's choices by the names people know, where the values are not them. */
  choiceLabel?: (choice: string) => string;
}) {
  const common = {
    name: field.key,
    required: field.required,
    'aria-invalid': !!error || undefined,
  };
  if (field.kind === 'boolean')
    return (
      <FieldSwitch
        name={field.key}
        defaultChecked={value === true}
        label={localized(field.label)}
      />
    );
  const label = (
    <>
      {localized(field.label)}
      {!field.required && <small className="optional"> {t('common.optional')}</small>}
    </>
  );
  if (field.kind === 'credential')
    return (
      <SecretInput
        name={field.key}
        label={label}
        saved={String(value ?? '')}
        suggestion={field.placeholder}
        required={field.required}
        hint={localized(field.hint)}
        error={error}
      />
    );
  return (
    <label className="span-two">
      <span>{label}</span>
      {field.kind === 'select' ? (
        <select {...common} defaultValue={String(value ?? '')}>
          {!field.required && <option value="">—</option>}
          {(field.choices ?? []).map((choice) => (
            <option key={choice} value={choice}>
              {choiceLabel?.(choice) ?? choice}
            </option>
          ))}
        </select>
      ) : field.kind === 'textarea' ? (
        <textarea {...common} rows={4} defaultValue={String(value ?? '')} />
      ) : (
        <input
          {...common}
          type={field.kind === 'number' ? 'number' : 'text'}
          defaultValue={value == null ? '' : String(value)}
          placeholder={field.placeholder}
        />
      )}
      <FieldError text={error} />
      {Object.keys(field.hint).length > 0 && <small>{localized(field.hint)}</small>}
    </label>
  );
}
