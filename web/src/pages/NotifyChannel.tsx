import { useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent, FormEvent } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { api } from '../api';
import { FieldError, refusedField, useFieldErrors, useKeepEdits } from '../formParts';
import { ApiError, errorText, listText, t } from '../i18n';
import { FocusView } from '../layers/Surface';
import {
  bySlot,
  channelName,
  CHAT_SERVICES,
  mend,
  notDelivered,
  ruleName,
  serviceName,
  serviceOf,
  mailServer,
  slotRule,
  SLOTS,
  slotText,
  smtpPortFor,
} from '../notify';
import type { Channel, NotifyState, Rule, Slot } from '../notify';
import { SettingInput } from '../SettingInput';
import { readSettings } from '../settingValues';
import { REFERENCE, useSecrets } from '../secrets';
import type { SettingField } from '../types';

const BASE = '/plugins/notify';
/** Email asks for who first, which often says the rest; what has a usual value is folded away. */
const EMAIL_ORDER = ['sender', 'password', 'recipients', 'host', 'username', 'port', 'security'];
const FOLDED = ['port', 'security'];
/** As the service takes them: encrypted, or on this computer. */
const WEB_ADDRESS = /^(https:\/\/[^\s/]|http:\/\/(localhost|127\.|\[::1\]))/i;
const securityName = (choice: string) =>
  choice === 'none'
    ? t('notify.security.none')
    : choice === 'ssl'
      ? t('notify.security.ssl')
      : 'STARTTLS';

/** One thing a new channel can be used for: a standard question, or a rule already written. */
interface Use {
  key: string;
  label: string;
  rule?: Rule;
  slot?: Slot;
}

/**
 * Where messages go. A new channel asks for the service, then what that service needs and
 * what to use it for; a test goes out only when asked for.
 */
export function ChannelDialog({
  state,
  channel,
  want,
  limit,
  failing,
  away,
  close,
  changed,
}: {
  state: NotifyState;
  /** The channel being corrected; none when adding one. */
  channel?: Channel;
  /** The question whose switch asked where to send. */
  want?: Slot['id'];
  /** Whether a day has a cost limit, without which its question cannot be asked. */
  limit: boolean;
  /** Why its last message did not arrive. */
  failing?: string;
  away: boolean;
  close: () => void;
  changed: () => Promise<unknown>;
}) {
  const id = useId();
  const [service, setService] = useState(channel ? serviceOf(channel) : '');
  const [saved, setSaved] = useState<{ channel: Channel; uses: string[] } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Back in the form to correct the channel just added, after its test did not arrive.
  const [fixing, setFixing] = useState(false);
  const target = fixing ? saved?.channel : channel;
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState(true);
  const form = useRef<HTMLFormElement>(null);
  const portTouched = useRef(false);
  const { errors, rest, refuse, clear, form: checked } = useFieldErrors();
  const discard = useKeepEdits(form, close);
  const keepSecrets = useSecrets();
  // Choosing a service takes its button away: the focus goes to what it asks for.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input:not([type="hidden"])')?.focus();
  }, [service, fixing]);
  useEffect(() => {
    window.addEventListener('hashchange', close);
    return () => window.removeEventListener('hashchange', close);
  }, [close]);

  const webhook = state.kinds.find((item) => item.kind === 'webhook');
  const formats = webhook?.fields.find((field) => field.key === 'format')?.choices ?? [];
  const has = (kind: string) => state.kinds.some((item) => item.kind === kind);
  const services = [
    ...CHAT_SERVICES.filter((item) => formats.includes(item)),
    ...state.kinds
      .map((item) => item.kind)
      .filter((kind) => kind !== 'webhook' && kind !== 'desktop'),
    ...(has('desktop') && !state.channels.some((item) => item.kind === 'desktop')
      ? ['desktop']
      : []),
    ...(formats.includes('json') ? ['json'] : []),
  ];
  const chat = formats.includes(service);
  const kind = chat ? 'webhook' : service;
  const spec = state.kinds.find((item) => item.kind === kind);
  const title = service ? serviceName(service, state.kinds, away) : '';

  const { slots, others } = bySlot(state.rules);
  const uses: Use[] = [
    ...slots
      .filter(({ slot }) => slot.id !== 'cost' || limit || want === 'cost')
      .map(({ slot, rule }) => ({ key: slot.id, label: slotText(slot), rule, slot })),
    ...others.map((rule) => ({ key: rule.id, label: ruleName(rule.name), rule })),
  ];
  // The first name not taken: two Slack channels are told apart from the start.
  const fresh = (name: string, n = 1): string => {
    const next = n === 1 ? name : `${name} ${n}`;
    return state.channels.some((item) => item.name === next) ? fresh(name, n + 1) : next;
  };

  /** The fields of the service; the format of a chat webhook is the service itself. */
  const fields: SettingField[] = (spec?.fields ?? [])
    .filter((field) => !(kind === 'webhook' && field.key === 'format'))
    .sort((a, b) => EMAIL_ORDER.indexOf(a.key) - EMAIL_ORDER.indexOf(b.key));
  const input = (field: SettingField) => (
    <SettingInput
      key={field.key}
      field={field}
      value={target?.config[field.key] ?? field.default ?? null}
      error={errors[field.key]}
      choiceLabel={field.key === 'security' ? securityName : undefined}
    />
  );

  function typed(event: FormEvent<HTMLFormElement>) {
    checked.onInput(event);
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    if (kind !== 'email') return;
    if (target.name === 'port') portTouched.current = true;
    if (target.name !== 'security') return;
    const port = event.currentTarget.elements.namedItem('port');
    if (!(port instanceof HTMLInputElement)) return;
    const next = smtpPortFor(target.value, port.value, portTouched.current);
    if (next != null) port.value = next;
  }

  /** An address of a service that many use says which server sends for it: one search less. */
  function fillIn({ target, relatedTarget }: FocusEvent<HTMLFormElement>) {
    const { form: node, name, value } = target as unknown as HTMLInputElement;
    if (kind !== 'email' || name !== 'sender' || !value.includes('@')) return;
    const at = (key: string) => node!.elements.namedItem(key) as HTMLInputElement;
    const server = mailServer(value);
    if (server && !at('host').value)
      for (const [key, said] of Object.entries(server)) at(key).value = said;
    // Never into the field being entered: what is typed there would be added to it.
    if (server && relatedTarget !== at('username')) at('username').value ||= value.trim();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!spec || busy) return;
    const node = event.currentTarget;
    const data = new FormData(node);
    const name = String(data.get('name') ?? '').trim();
    clear();
    // Checked before it goes to the keychain, where nothing can tell an address from a word.
    const address = String(data.get('url') ?? '').trim();
    if (kind === 'webhook' && !REFERENCE.test(address) && !WEB_ADDRESS.test(address))
      return refuse(new Error(t('msg.webhook_url_invalid')), node, 'url');
    setBusy(true);
    if (!(await keepSecrets(data, name, (reason, field) => refuse(reason, node, field))))
      return setBusy(false);
    const body = { name, kind, config: readSettings(spec.fields, data) };
    const picked = data.getAll('use').map(String);
    let made: Channel;
    try {
      made = await api<Channel>(
        target ? `${BASE}/channels/${encodeURIComponent(target.id)}` : `${BASE}/channels`,
        body,
        target ? 'PUT' : 'POST',
      );
    } catch (reason) {
      setBusy(false);
      // A refused port or encryption is shown where it can be seen.
      if (FOLDED.includes(refusedField(reason))) setFolded(false);
      refuse(reason, node);
      return;
    }
    if (target) {
      await changed();
      setBusy(false);
      if (!fixing) return close();
      setSaved({ ...saved!, channel: made });
      return setFixing(false);
    }
    const used: string[] = [];
    try {
      for (const use of uses.filter((item) => picked.includes(item.key))) {
        if (use.rule) {
          const { id: rule, ...kept } = use.rule;
          const channels = [...kept.channels, made.id];
          await api(
            `${BASE}/rules/${encodeURIComponent(rule)}`,
            { ...kept, enabled: true, channels },
            'PUT',
          );
        } else await api(`${BASE}/rules`, slotRule(use.slot!, [made.id]), 'POST');
        used.push(use.label);
      }
    } catch (reason) {
      setResult({ ok: false, text: errorText(reason, 'error.save') });
    }
    await changed();
    setBusy(false);
    setSaved({ channel: made, uses: used });
  }

  async function test(sent: Channel) {
    if (busy) return;
    setBusy(true);
    setResult(null);
    const name = channelName(sent.id, sent.name, away);
    try {
      await api(`${BASE}/channels/${encodeURIComponent(sent.id)}/test`, {});
      setResult({ ok: true, text: t('notify.testSent', { name }) });
    } catch (reason) {
      const code =
        reason instanceof ApiError && typeof reason.detail === 'object' ? reason.detail?.code : '';
      const why = errorText(reason, 'error.save');
      setResult({
        ok: false,
        text: notDelivered(why, mend(sent.kind, code)),
      });
    }
    await changed();
    setBusy(false);
  }

  return (
    <FocusView labelledBy={id} close={close} initial="[data-first]" className="channel-dialog">
      {discard}
      <button
        type="button"
        className="icon-button modal-close"
        aria-label={t('common.close')}
        onClick={close}
      >
        <X size={16} />
      </button>
      {saved && !fixing ? (
        <>
          <header className="modal-header">
            <h2 id={id}>{t('notify.saved', { name: saved.channel.name })}</h2>
            <p>
              {saved.uses.length
                ? t('notify.saved.uses', { events: listText(saved.uses) })
                : t('notify.saved.unused')}
            </p>
          </header>
          <div className="channel-result" role="status">
            <p className={result?.ok === false ? 'red-text' : 'meta'}>
              {result?.text ?? t('notify.saved.nothingSent')}
            </p>
          </div>
          <footer className="modal-footer">
            {result && !result.ok && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  setResult(null);
                  setFixing(true);
                }}
              >
                {t('connections.fix')}
              </button>
            )}
            <span className="grow" />
            <button
              type="button"
              className={result?.ok ? 'button primary' : 'button'}
              // The focus is here: a second Enter closes this, and never sends a message.
              data-first
              autoFocus
              onClick={close}
            >
              {t('common.done')}
            </button>
            <button
              type="button"
              className={result?.ok ? 'button' : 'button primary'}
              aria-disabled={busy || undefined}
              onClick={() => void test(saved.channel)}
            >
              {t('notify.test')}
            </button>
          </footer>
        </>
      ) : !service ? (
        <>
          <header className="modal-header">
            <h2 id={id}>{t('notify.where')}</h2>
            {want && (
              <p>
                {t('notify.where.for', {
                  event: slotText(SLOTS.find((item) => item.id === want)!),
                })}
              </p>
            )}
          </header>
          <div className="choices">
            <ul>
              {services.map((item, index) => (
                <li key={item}>
                  <button
                    type="button"
                    className="choice"
                    data-first={index === 0 || undefined}
                    autoFocus={index === 0}
                    onClick={() => setService(item)}
                  >
                    <strong>{serviceName(item, state.kinds, away)}</strong>
                    <span>{hint(item)}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : (
        <form
          ref={form}
          {...checked}
          onInput={typed}
          onBlur={fillIn}
          onSubmit={(event) => void save(event)}
          key={service}
        >
          <header className="modal-header">
            <h2 id={id}>
              {target
                ? t('notify.editNamed', { name: channelName(target.id, target.name, away) })
                : title}
            </h2>
            <p>{how(service)}</p>
          </header>
          <div className="form-grid one">
            {failing && <p className="red-text">{failing}</p>}
            {kind === 'webhook' && <input type="hidden" name="format" value={service} />}
            {fields.filter((field) => !FOLDED.includes(field.key)).map(input)}
            {fields.some((field) => FOLDED.includes(field.key)) && (
              <details open={!folded} onToggle={(event) => setFolded(!event.currentTarget.open)}>
                <summary>{t('notify.portAndEncryption')}</summary>
                <div className="form-grid one">
                  {fields.filter((field) => FOLDED.includes(field.key)).map(input)}
                </div>
              </details>
            )}
            <label>
              {t('notify.channel.name')}
              <input
                name="name"
                defaultValue={target?.name ?? fresh(title)}
                required
                maxLength={80}
                data-first={!fields.length || undefined}
                aria-invalid={!!errors.name || undefined}
              />
              <FieldError text={errors.name} />
            </label>
            {!target && (
              <fieldset className="choice-group">
                <legend>{t('notify.useFor')}</legend>
                {uses.map((use) => (
                  <label key={use.key} className="checkbox">
                    <input
                      type="checkbox"
                      name="use"
                      value={use.key}
                      defaultChecked={use.key === (want ?? 'failed')}
                    />
                    <span>{use.label}</span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
          {rest && (
            <p className="form-error" role="alert">
              {rest}
            </p>
          )}
          <footer className="modal-footer">
            {!target && (
              <button
                type="button"
                className="button"
                data-leaves
                onClick={() => {
                  clear();
                  setService('');
                }}
              >
                {t('common.back')}
              </button>
            )}
            <span className="grow" />
            <button type="button" className="button" onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="button primary" aria-disabled={busy || undefined}>
              {t('common.save')}
            </button>
          </footer>
        </form>
      )}
    </FocusView>
  );
}

/** One line under each choice: where a message ends up. */
function hint(service: string) {
  if (service === 'email') return t('notify.service.email.hint');
  if (service === 'desktop') return t('notify.service.desktop.hint');
  if (service === 'json') return t('notify.service.json.hint');
  if (service === 'slack' || service === 'discord') return t('notify.service.channel.hint');
  if (CHAT_SERVICES.includes(service)) return t('notify.service.group.hint');
  return '';
}
/** What to have ready before filling the form in. */
function how(service: string) {
  switch (service) {
    case 'slack':
      return t('notify.how.slack');
    case 'feishu':
    case 'wecom':
      return t('notify.how.group');
    case 'dingtalk':
      return t('notify.how.dingtalk');
    case 'discord':
      return t('notify.how.discord');
    case 'json':
      return t('notify.how.json');
    case 'email':
      return t('notify.how.email');
    case 'desktop':
      return t('notify.how.desktop');
    default:
      return '';
  }
}
