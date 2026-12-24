import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { ApiError, errorText, t } from './i18n';
import { detailKeys, formKeys } from './layers/routes';
import { modalHost } from './layers/stack';
import { useConfirm } from './layers/useConfirm';
import { guardMoves } from './routes';
import { routeParams } from './useRouteParam';
import './formParts.css';

/** The field a refusal is about, by its code, where the message does not name it itself. */
const FIELDS: Record<string, string> = {
  source_exists: 'username',
  cluster_driver_mismatch: 'name',
  name_required: 'name',
  cluster_connection_required: 'ssh_alias',
  ssh_alias_required: 'ssh_alias',
  invalid_ssh_alias: 'ssh_alias',
  invalid_endpoint: 'ssh_alias',
  invalid_credential_reference: 'credential',
  credential_required: 'credential',
  namespace_required: 'username',
  invalid_namespace: 'username',
  invalid_kube_context: 'context',
  kube_context_not_found: 'context',
  node_not_found: 'node',
  route_not_applicable: 'node',
  node_mode_in_use: 'mode',
  node_exists: 'name',
  node_command_invalid: 'command',
  instance_exists: 'external_id',
  webhook_url_invalid: 'url',
  email_address_invalid: 'recipients',
  channel_kind_unknown: 'kind',
  channel_not_found: 'channels',
  event_type_unknown: 'events',
};

const detailOf = (reason: unknown) =>
  reason instanceof ApiError && typeof reason.detail === 'object' ? reason.detail : null;

/** The name of the field a refused save is about, or '' for the form as a whole. */
export function refusedField(reason: unknown): string {
  const detail = detailOf(reason);
  if (!detail) return '';
  if (typeof detail.setting === 'string') return detail.setting;
  if (typeof detail.option === 'string') return detail.option;
  if (detail.code === 'invalid_field') return String(detail.field);
  return FIELDS[detail.code] ?? '';
}

/**
 * One sentence that says how to mend a refused save. `field` is where it will be said, with
 * what that field takes: at the field, nothing needs to name it.
 */
export function refusalText(reason: unknown, field?: { format?: string; what?: string }): string {
  const format = field?.format;
  const detail = detailOf(reason);
  if (!detail)
    // A request that never got an answer throws the browser's own words.
    return reason instanceof TypeError ? t('error.service') : errorText(reason, 'error.save');
  if (field && /^(setting|option)_required$/.test(detail.code)) return missing(field.what);
  if (field && /^(setting_invalid|invalid_option)$/.test(detail.code))
    return format ?? t('field.invalid');
  // Where the service does not say which setting, its sentence would have a hole in it.
  if (/^(setting|option)_/.test(detail.code) && !(detail.setting ?? detail.option))
    return t('field.rejected');
  if (detail.code !== 'invalid_field') return errorText(reason, 'error.save');
  const problem = String(detail.problem);
  if (problem === 'missing' || problem === 'string_too_short') return missing(field?.what);
  if (problem === 'too_short') return t('field.chooseOne');
  if (problem === 'string_too_long') return t('field.tooLong', { max: Number(detail.max_length) });
  if (/pattern|value_error/.test(problem)) return format ?? t('field.format');
  if (/greater|less|int_|float_|finite/.test(problem)) return t('field.number');
  return t('field.invalid');
}

/** A field's own label, so that "this is needed" says what is. */
const labelOf = (input: HTMLInputElement) =>
  input.labels?.[0]?.firstChild?.textContent?.trim() || undefined;

const missing = (what: string | undefined) =>
  what ? t('field.requiredNamed', { what }) : t('field.required');

/** The same for a value the browser refuses before anything is sent. */
function validityText(input: HTMLInputElement) {
  const { validity, dataset, min, max } = input;
  if (validity.valueMissing)
    return input.tagName === 'SELECT'
      ? t('field.chooseNamed', { what: labelOf(input) ?? '' })
      : missing(labelOf(input));
  if (validity.patternMismatch || validity.typeMismatch) return dataset.format ?? t('field.format');
  if (min && max) return t('field.range', { min, max });
  return min ? t('field.atLeast', { min }) : t('field.number');
}

/**
 * What is wrong with a form, each said in red under its field: the browser's bubble names no
 * format, and a sentence at the foot of a form does not say which field it means.
 */
export function useFieldErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rest, setRest] = useState<string | null>(null);
  const [goTo, setGoTo] = useState<HTMLElement | null>(null);
  // After the render: a field is often disabled while its save is on the way.
  useEffect(() => goTo?.focus(), [goTo]);
  return {
    errors,
    /** A refusal that belongs to no field, for the foot of the form. */
    rest,
    clear() {
      setErrors({});
      setRest(null);
    },
    /** Says a refused save at its field and goes there. `field` overrides where it belongs. */
    refuse(reason: unknown, form: HTMLFormElement | null, field = refusedField(reason)) {
      const found = field
        ? (form?.elements.namedItem(field) ?? form?.elements.namedItem(`field:${field}`))
        : null;
      const input = (found instanceof RadioNodeList ? found[0] : found) as HTMLInputElement | null;
      // Still not saved.
      if (form) form.dataset.edited = '';
      if (!input) return setRest(refusalText(reason));
      setRest(null);
      const format = input.dataset.format;
      setErrors({ [input.name]: refusalText(reason, { format, what: labelOf(input) }) });
      setGoTo(input);
    },
    /** For the <form> itself. */
    form: {
      onInvalid(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const input = event.target as HTMLInputElement;
        setErrors((now) => ({ ...now, [input.name]: validityText(input) }));
        // Read from each control: asking for `:invalid` would raise this event again in jsdom.
        const first = [...event.currentTarget.elements].find(
          (element) => (element as HTMLInputElement).validity?.valid === false,
        );
        if (first === input) input.focus();
      },
      onInput(event: FormEvent<HTMLFormElement>) {
        const { name } = event.target as HTMLInputElement;
        setErrors((now) => (now[name] ? { ...now, [name]: '' } : now));
      },
    },
  };
}

/** The sentence under a field; `aria-invalid` on the field draws it red. */
export function FieldError({ text }: { text?: string }) {
  return text ? (
    <small className="field-error" role="alert">
      {text}
    </small>
  ) : null;
}

/** An on/off setting of a form: the switch used everywhere, read with the form when it is saved. */
export function FieldSwitch({
  label,
  name,
  checked,
  defaultChecked,
  disabled,
  onChange,
}: {
  label: ReactNode;
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  /** Say why in the label. */
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}) {
  return (
    <label className={`switch field-switch span-two${disabled ? ' disabled' : ''}`}>
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        name={name}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        onChange={onChange && ((event) => onChange(event.target.checked))}
      />
      <i aria-hidden="true" />
    </label>
  );
}

/** What a form on the page stands on: a pane or dialog opened over the page moves none of it. */
function under(url: string) {
  const { hash } = new URL(url);
  const params = routeParams(hash);
  for (const key of [...detailKeys, ...formKeys(params)]) params.delete(key);
  return `${hash.split('?')[0]}?${params}`;
}

/**
 * No way out of a form but Cancel may throw away what was typed: once something was, Escape, the
 * browser's Back, the dialog's ✕ and a button marked `data-leaves` ask first. Escape also closes
 * a form that stands on the page, at once if nothing was typed. Returns the question, to render
 * beside the form.
 */
export function useKeepEdits(form: RefObject<HTMLFormElement | null>, discard: () => void) {
  const [confirm, confirmation] = useConfirm();
  const latest = useRef(discard);
  useEffect(() => {
    latest.current = discard;
  });
  useEffect(() => {
    const place = () => ({ state: window.history.state, url: window.location.href });
    let here = place();
    const edited = () => form.current?.dataset.edited !== undefined;
    const typed = (event: Event) => {
      const node = form.current;
      if (!node?.contains(event.target as Node)) return;
      node.dataset.edited = '';
      here = place();
    };
    // On its way to be saved; a refusal marks it again.
    const sent = (event: Event) => {
      if (event.target === form.current) delete form.current!.dataset.edited;
    };
    const ask = async (leave: () => void) => {
      const options = { danger: true };
      if (!(await confirm(t('form.discard'), t('form.discardYes'), t('form.keep'), options)))
        return;
      delete form.current?.dataset.edited;
      leave();
    };
    const escape = (event: KeyboardEvent) => {
      // While an input method is composing, Escape takes back what is being composed.
      if (event.key !== 'Escape' || event.isComposing || !form.current) return;
      const target = event.target as Element;
      const dialog = form.current.closest('dialog');
      if (dialog) {
        // Only over this form's own dialog: a question asked over it keeps its Escape. A button
        // that is gone leaves the focus on the page, still under the dialog.
        if (!edited() || (target.closest?.('dialog') ?? modalHost()) !== dialog) return;
        // A page form's question may stand inside it: that Escape is the question's.
      } else if (!form.current.contains(target) || target.closest('dialog')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (edited()) void ask(() => latest.current());
      else latest.current();
    };
    const press = (event: Event) => {
      const button = (event.target as Element).closest<HTMLElement>('.modal-close, [data-leaves]');
      if (!button || !edited() || button.closest('dialog') !== form.current!.closest('dialog'))
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void ask(() => button.click());
    };
    // Back, or a link: the address has moved already, so it is put back before the question.
    const back = (event: Event) => {
      event.stopImmediatePropagation();
      window.history.pushState(here.state, '', here.url);
      void ask(() => window.history.back());
    };
    // A form in a dialog goes with its address; one on the page stays while the page does.
    const stays = () =>
      !form.current!.closest('dialog') && under(window.location.href) === under(here.url);
    const release = guardMoves((event) => {
      const moved = 'newURL' in event && event.newURL && event.newURL !== window.location.href;
      if (edited() && event.type === 'popstate' && !stays()) back(event);
      // The second notice of a move that was put back is no news to anyone.
      else if (edited() && moved) event.stopImmediatePropagation();
      else here = place();
    });
    // Closing or reloading the page: the browser asks, in its own words.
    const unload = (event: BeforeUnloadEvent) => {
      if (edited()) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    // Before the dialog's own handling, which would close it.
    document.addEventListener('input', typed, true);
    document.addEventListener('submit', sent, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('click', press, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('input', typed, true);
      document.removeEventListener('submit', sent, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('click', press, true);
      release();
    };
  }, [form, confirm]);
  return confirmation;
}
