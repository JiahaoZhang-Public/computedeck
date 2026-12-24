import { useRef } from 'react';
import { api } from './api';

/** Entries this app made in the system keychain; their names say nothing to a reader. */
export const KEPT = 'keychain:computedeck/';
/** Where a secret is, rather than the secret itself. */
export const REFERENCE = /^(env|keychain|file):\S/;
/** Beside a field that holds the secret itself, for the form that saves it. */
export const PASTED = ':pasted';

/** What a field holds, by its name: a password may have spaces, a key or an address has none. */
export const kindOf = (field: string) =>
  /pass/i.test(field) ? 'password' : /url$/i.test(field) ? 'address' : 'key';

/**
 * For a form that is being saved: puts what was pasted into the system keychain, and leaves in
 * `data` only where it is. False if the form cannot be saved: `refuse` was told why and at which
 * field, or a first press is still being handled. Nothing is stored twice.
 */
export function useSecrets() {
  const kept = useRef(new Map<string, string>());
  const busy = useRef(false);
  return async (
    data: FormData,
    label: string,
    refuse: (reason: unknown, field: string) => void,
  ): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    try {
      for (const key of [...data.keys()].filter((key) => key.endsWith(PASTED))) {
        data.delete(key);
        const name = key.slice(0, -PASTED.length);
        const value = String(data.get(name) ?? '').trim();
        if (!value || REFERENCE.test(value)) continue;
        let reference = kept.current.get(value);
        if (!reference)
          try {
            const body = { name: label, value, kind: kindOf(name) };
            reference = (await api<{ reference: string }>('/credentials', body)).reference;
          } catch (reason) {
            refuse(reason, name);
            return false;
          }
        kept.current.set(value, reference);
        data.set(name, reference);
      }
      return true;
    } finally {
      busy.current = false;
    }
  };
}
