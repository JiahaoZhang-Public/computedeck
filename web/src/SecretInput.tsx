import { useId, useRef, useState } from 'react';
import type { InputHTMLAttributes, ReactNode } from 'react';
import { FieldError } from './formParts';
import { t } from './i18n';
import { KEPT, kindOf, PASTED, REFERENCE } from './secrets';

const ELSEWHERE = {
  key: 'secret.elsewhere',
  password: 'secret.elsewhere.password',
  address: 'secret.elsewhere.address',
} as const;

/**
 * Dots until Show is pressed. Where a secret is, such as env:NAME, is no secret and reads as
 * soon as it is clearly that.
 */
function Masked(props: InputHTMLAttributes<HTMLInputElement> & { defaultValue: string }) {
  const [value, setValue] = useState(props.defaultValue);
  const [plain, setPlain] = useState(false);
  const secret = !REFERENCE.test(value.trim());
  return (
    <div className="toolbar" style={{ flexWrap: 'nowrap' }}>
      <input
        {...props}
        type={secret && !plain ? 'password' : 'text'}
        onChange={(event) => setValue(event.target.value)}
        style={{ flex: 1, minWidth: 0 }}
      />
      {secret && (
        <button type="button" className="button" onClick={() => setPlain(!plain)}>
          {t(plain ? 'secret.hide' : 'secret.show')}
        </button>
      )}
    </div>
  );
}

/**
 * A key, password or secret address: pasted once and kept in the system keychain, or a reference
 * to where it already is. What was saved is never shown again.
 */
export function SecretInput({
  name,
  label,
  saved,
  suggestion = '',
  required,
  hint,
  error,
  node,
}: {
  name: string;
  label: ReactNode;
  /** The reference in use now. */
  saved: string;
  /** A usual reference, offered to those who keep the secret elsewhere. */
  suggestion?: string;
  required?: boolean;
  hint?: string;
  error?: string;
  /** The other machine that reads it: this one's keychain is no use there. */
  node?: string;
}) {
  const [mode, setMode] = useState<'saved' | 'paste' | 'reference'>(
    !saved ? 'paste' : saved.startsWith(KEPT) ? 'saved' : 'reference',
  );
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const shown = node && mode === 'paste' ? 'reference' : mode;
  const change = (next: typeof mode, words: string) => (
    <button
      type="button"
      className="link"
      onClick={() => {
        setMode(next);
        // The button pressed is gone; the field it brought is what the reader wants, without
        // what was wrong with the one before.
        requestAnimationFrame(() => {
          const input = box.current?.querySelector('input');
          input?.focus();
          input?.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }}
    >
      {words}
    </button>
  );
  const common = {
    id,
    name,
    required,
    autoComplete: 'off',
    autoCapitalize: 'none',
    spellCheck: false,
    'aria-invalid': !!error || undefined,
    // No password of the reader's belongs here: password managers are told to leave it.
    'data-1p-ignore': true,
    'data-bwignore': true,
    'data-lpignore': 'true',
    'data-form-type': 'other',
  };
  if (shown === 'saved')
    return (
      <div className="field" ref={box}>
        <span>{label}</span>
        <input type="hidden" name={name} value={saved} />
        <p>
          {t('secret.saved')} {change('paste', t('secret.replace'))}
        </p>
      </div>
    );
  return (
    <div className="field" ref={box}>
      <label htmlFor={id}>
        <span>{label}</span>
      </label>
      {shown === 'paste' ? (
        <Masked key="paste" {...common} defaultValue="" maxLength={4096} />
      ) : (
        <Masked
          key="reference"
          {...common}
          defaultValue={saved || suggestion}
          maxLength={256}
          pattern="[a-z][a-z0-9\-]*:.+"
          data-format={t('format.reference')}
        />
      )}
      {/* In a box of its own, so that the hint's grey does not take its red. */}
      {error && (
        <div>
          <FieldError text={error} />
        </div>
      )}
      {hint && <small>{hint}</small>}
      {shown === 'paste' && <input type="hidden" name={name + PASTED} value="1" />}
      <small>
        {shown === 'paste'
          ? t('secret.kept')
          : node
            ? t('secret.node', { node })
            : t('secret.where')}{' '}
        {!node &&
          (shown === 'paste'
            ? change('reference', t(ELSEWHERE[kindOf(name)]))
            : change('paste', t('secret.paste')))}
      </small>
    </div>
  );
}
