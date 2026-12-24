import { useRouteParam, routeParams } from './useRouteParam';
import { replaceLayer } from './layers/routes';
import { useConfirm } from './layers/useConfirm';
import { CheckList } from './ConnectionChecks';
import { FindClusters } from './FindClusters';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import type { CollectionNode, DriverField, DriverInfo, Instance, Kind, Source } from './types';
import type { Group } from './groups';
import { api } from './api';
import { errorText, localized, t } from './i18n';
import type { MessageKey } from './i18n';
import { checkFinished, checkRows, shown, useChecks } from './sourceCheck';
import { driverInfo, fieldValue, isCommonField, sortDrivers } from './drivers';
import { NEW_HOST, NewHost } from './NewHost';
import { sshAddress, typedLogin } from './sshAddress';
import type { SshAddress } from './sshAddress';
import { hasSshHost, sshHostHint, useSshHosts } from './sshHosts';
import './pages/editor.css';
import './pages/sources.css';
import { FieldError, FieldSwitch, useFieldErrors, useKeepEdits } from './formParts';
import { SecretInput } from './SecretInput';
import { PRICE, readAmount } from './amount';
import { removalMore } from './sourceHelp';
import { useSecrets } from './secrets';
import { takeFocus } from './takeFocus';

function FormFooter({
  busy,
  label,
  onCancel,
  error,
  extra,
}: {
  busy: boolean;
  label: string;
  onCancel: () => void;
  error: string | null;
  extra?: ReactNode;
}) {
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <footer className="modal-footer">
        {extra}
        <span className="grow" />
        <button type="button" className="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button className="button primary" disabled={busy}>
          {busy && <Loader2 className="spin" size={14} />}
          {busy ? t('common.saving') : label}
        </button>
      </footer>
    </>
  );
}

/** Browsers compile patterns with the `v` flag, where a class's closing hyphen needs escaping. */
const pattern = (source: string) => source.replace(/(?<!\\)-\]/g, '\\-]');

/** A placeholder is an example and says so ("e.g. cluster-a"), so an empty field never looks filled in. */
const example = (value: string) => (value ? t('common.example', { value }) : undefined);

/** What the service takes as a login name; the form says so before anything is sent. */
const LOGIN = '[a-zA-Z0-9_][a-zA-Z0-9_.@\\-]*';

/** A key is a whole path, as SSH reads it: no wildcards. */
const KEY_PATH = '(~/|/)[^*?\\[\\]]*';

/** What a driver's field takes, said when its value does not fit. */
const FORMATS: Record<string, MessageKey> = {
  username: 'format.username',
  ssh_user: 'format.username',
  ssh_alias: 'format.sshAlias',
  credential: 'format.reference',
  region: 'format.region',
  profile: 'format.profile',
  namespace: 'format.namespace',
  context: 'format.context',
  price: 'format.price',
  prices: 'format.prices',
};

export function InstanceForm({
  item,
  platforms,
  where,
  busy,
  onSubmit,
  onCancel,
  onBack,
}: {
  item?: Instance;
  /** Platform names already in use, offered as suggestions. */
  platforms: string[];
  where: string;
  busy: boolean;
  onSubmit: (body: unknown) => Promise<void>;
  onCancel: () => void;
  /** To the other kinds of connection, where this one was chosen among them. */
  onBack?: () => void;
}) {
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const [existingAlias, setExistingAlias] = useState(item?.existing_alias ?? false);
  const fields = useRef<HTMLFormElement>(null);
  const kept = useKeepEdits(fields, onCancel);
  const invalid = (name: string) => !!errors[name] || undefined;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const values = Object.fromEntries(new FormData(target));
    const price = readAmount(String(values.hourly_cost), 'USD');
    const body = {
      platform: item?.platform ?? (String(values.platform ?? '').trim() || t('instance.form.mine')),
      name: values.name,
      external_id: item?.external_id ?? values.external_id,
      host: values.host,
      port: existingAlias ? 22 : Number(values.port),
      username: existingAlias ? (item?.username ?? '') : values.username,
      identity_file: existingAlias ? null : values.identity_file || null,
      existing_alias: existingAlias,
      monitoring: values.monitoring === 'on',
      gpu_count: values.gpu_count ? Number(values.gpu_count) : null,
      gpu_type: values.gpu_type || null,
      hourly_cost: price?.amount ?? null,
      currency: price?.currency ?? item?.currency ?? 'USD',
    };
    try {
      clear();
      await onSubmit(body);
    } catch (reason) {
      // A platform with no letter or digit is what the service cannot name here.
      const code = reason instanceof Error ? reason.message : '';
      refuse(reason, target, code === 'name_required' ? 'platform' : undefined);
    }
  }
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title">
          {item ? t('instance.form.edit', { name: item.name }) : t('source.type.manual')}
        </h2>
      </header>
      {kept}
      <form ref={fields} {...form} onSubmit={(event) => void submit(event)}>
        <div className="form-grid one">
          <label>
            {t('instance.form.name')}
            <input
              name="name"
              defaultValue={item?.name}
              placeholder={example('gpu-box-01')}
              required
              maxLength={100}
              autoFocus
              data-start=""
              aria-invalid={invalid('name')}
            />
            <FieldError text={errors.name} />
          </label>
          {/* A machine that has an alias is added as one read over SSH. */}
          {item?.existing_alias && (
            <FieldSwitch
              checked={existingAlias}
              onChange={setExistingAlias}
              label={t('instance.form.existingAlias', { where })}
            />
          )}
          <label className={existingAlias ? 'span-two' : ''}>
            {existingAlias ? t('instance.form.alias') : t('instance.form.host')}
            <input
              name="host"
              defaultValue={item?.host ?? ''}
              placeholder={example(existingAlias ? 'gpu-box' : '192.0.2.10')}
              pattern={pattern('[a-zA-Z0-9][a-zA-Z0-9.:_-]*')}
              data-format={t('format.host')}
              required
              aria-invalid={invalid('host')}
            />
            <FieldError text={errors.host} />
          </label>
          {!existingAlias && (
            <>
              <label>
                {t('instance.form.port')}
                <input
                  name="port"
                  type="number"
                  defaultValue={item?.port ?? 22}
                  min="1"
                  max="65535"
                  required
                  aria-invalid={invalid('port')}
                />
                <FieldError text={errors.port} />
              </label>
              <label>
                <span>
                  {t('instance.username')} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="username"
                  defaultValue={item?.username ?? ''}
                  pattern={pattern('[a-zA-Z_][a-zA-Z0-9_.-]*')}
                  data-format={t('format.username')}
                  aria-invalid={invalid('username')}
                />
                <FieldError text={errors.username} />
                <small>{t('instance.form.usernameHint')}</small>
              </label>
              <label>
                <span>
                  {t('instance.form.key', { where })} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="identity_file"
                  defaultValue={item?.identity_file ?? ''}
                  placeholder={example('~/.ssh/id_ed25519')}
                  pattern={KEY_PATH}
                  data-format={t('format.keyPath')}
                  aria-invalid={invalid('identity_file')}
                />
                <FieldError text={errors.identity_file} />
              </label>
            </>
          )}
          <label>
            <span>
              {t('instance.form.price')} <small>{t('common.optional')}</small>
            </span>
            <input
              name="hourly_cost"
              defaultValue={item?.hourly_cost != null ? `${item.hourly_cost} ${item.currency}` : ''}
              placeholder={example('0.40 EUR')}
              pattern={PRICE}
              data-format={t('format.price')}
              aria-invalid={invalid('hourly_cost')}
            />
            <FieldError text={errors.hourly_cost} />
            <small>{t('instance.form.priceHint')}</small>
          </label>
          {/* On for a new machine: whoever adds one expects it to be read. */}
          <FieldSwitch
            name="monitoring"
            defaultChecked={item ? !!item.monitoring : true}
            label={t('source.form.enabled')}
          />
          <details className="more-fields" open={!!(item?.gpu_count || item?.gpu_type)}>
            <summary>{t('instance.form.more')}</summary>
            <div>
              <label>
                {t('instance.form.platform')}
                <input
                  name="platform"
                  list="instance-platforms"
                  defaultValue={item?.platform ?? t('instance.form.mine')}
                  placeholder={t('instance.form.platformPlaceholder')}
                  disabled={!!item}
                  maxLength={60}
                  aria-invalid={invalid('platform')}
                />
                <FieldError text={errors.platform} />
                <datalist id="instance-platforms">
                  {platforms.map((platform) => (
                    <option key={platform} value={platform} />
                  ))}
                </datalist>
              </label>
              <label className="span-two">
                <span>
                  {t('instance.form.externalId')} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="external_id"
                  defaultValue={item?.external_id ?? ''}
                  readOnly={!!item}
                  placeholder={t('instance.form.externalIdPlaceholder')}
                  pattern={pattern('[a-zA-Z0-9][a-zA-Z0-9_.-]*')}
                  data-format={t('format.machineId')}
                  aria-invalid={invalid('external_id')}
                />
                <FieldError text={errors.external_id} />
                <small>{t('instance.form.externalIdHint')}</small>
              </label>
              <label>
                <span>
                  {t('instance.form.gpuCount')} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="gpu_count"
                  defaultValue={item?.gpu_count ?? ''}
                  type="number"
                  min="0"
                  max="1024"
                  aria-invalid={invalid('gpu_count')}
                />
                <FieldError text={errors.gpu_count} />
              </label>
              <label>
                <span>
                  {t('instance.form.gpuType')} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="gpu_type"
                  defaultValue={item?.gpu_type ?? ''}
                  placeholder={example('RTX 4090')}
                />
              </label>
            </div>
          </details>
        </div>
        <FormFooter
          busy={busy}
          error={rest}
          onCancel={onCancel}
          label={item ? t('common.save') : t('common.add')}
          extra={
            onBack && (
              <button type="button" className="button" data-leaves onClick={onBack}>
                {t('common.back')}
              </button>
            )
          }
        />
      </form>
    </>
  );
}

type Step = 'type' | 'details' | 'check';

// The URL changes from "add" to "edit" when a source is saved, which remounts the form.
// Saved source id -> its last attempt before saving.
const saving = new Map<string, string | null>();

/** What an "add source" button already knows: a driver, a cluster to join, or a kind. */
export type SourcePreset = {
  driver?: string;
  clusterName?: string;
  /** What is offered first. */
  kind?: Kind;
  /** The words of the button that was pressed. */
  title?: MessageKey;
  /** The field of an existing connection that was asked for: it takes the focus. */
  field?: string;
  /** What to know while filling it in. */
  note?: string;
};

function Choice({
  title,
  hint,
  beta = false,
  onChoose,
}: {
  title: string;
  /** What the source reads, so touch and keyboard users see it too. */
  hint: string;
  beta?: boolean;
  onChoose: () => void;
}) {
  return (
    <li>
      <button type="button" className="choice" onClick={onChoose}>
        <strong>
          {title}
          {beta && <span className="tag beta">{t('source.type.beta')}</span>}
        </strong>
        <span>{hint}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </li>
  );
}

/** Sets a field as typing does: React and the form both hear of it. */
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function FieldInput({
  field,
  format,
  value,
  where,
  list,
  taken,
  whole = false,
  error,
  note,
  node,
  autoFocus,
}: {
  field: DriverField;
  /** What the field takes, for when a value does not fit. */
  format?: MessageKey;
  value: string;
  where: string;
  /** A datalist of suggestions for this input. */
  list?: string;
  /** The names SSH knows already. */
  taken?: string[];
  /** The form has a field for the user: a login typed whole fills it, and needs no name. */
  whole?: boolean;
  /** What is wrong with its value. */
  error?: string;
  /** Said under it besides the driver's own hint. */
  note?: string;
  /** The other machine that reads this connection, if one does. */
  node?: string;
  autoFocus?: boolean;
}) {
  const name = `field:${field.key}`;
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(value);
  // The login as typed: its lines stay while the field holds it or the name made from it.
  const [entry, setEntry] = useState<SshAddress | null>(null);
  const filled = useRef('');
  // Asked for by name: the whole field is shown, with what is said under it.
  useEffect(() => {
    if (autoFocus) input.current?.closest('label')?.scrollIntoView?.({ block: 'center' });
  }, [autoFocus]);
  /** Sets the user of a login typed whole, unless the reader named another. */
  const fillUser = (from: HTMLInputElement, name: string) => {
    const user = from.form?.elements.namedItem('field:username');
    if (!name || !(user instanceof HTMLInputElement)) return;
    if (user.value && user.value !== filled.current) return;
    filled.current = name;
    type(user, name);
  };
  const needsName = (address: SshAddress | null) =>
    address && (!whole || address.needsEntry) ? address : null;
  // A route's own machine has another SSH configuration; its hosts are not suggested either.
  const help = field.key === 'ssh_alias' && !!list;
  const allowed = field.pattern ?? (field.key === 'username' ? LOGIN : undefined);
  const label = (
    <>
      {localized(field.label)}
      {!field.required && <small className="optional"> {t('common.optional')}</small>}
    </>
  );
  if (field.key === 'credential')
    return (
      <SecretInput
        name={name}
        label={label}
        saved={value}
        suggestion={field.default}
        required={field.required}
        hint={localized(field.hint, { where })}
        error={error}
        node={node}
      />
    );
  const box = (
    <label>
      <span>{label}</span>
      {field.choices ? (
        <select
          name={name}
          defaultValue={value}
          required={field.required}
          aria-invalid={!!error || undefined}
        >
          {!field.required && <option value="">—</option>}
          {field.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : (
        <input
          ref={input}
          name={name}
          autoFocus={autoFocus}
          data-start={autoFocus ? '' : undefined}
          list={list}
          defaultValue={value}
          onChange={
            help
              ? (event) => {
                  const text = event.target.value;
                  const address = sshAddress(text, taken);
                  setTyped(text);
                  setEntry((now) => needsName(address) ?? (text === now?.alias ? now : null));
                  if (whole && address) fillUser(event.target, address.user);
                }
              : undefined
          }
          placeholder={example(field.placeholder)}
          pattern={
            allowed
              ? pattern(help && whole ? `(\\$\\s*)?(ssh\\s+)?([\\w.-]+@)?${allowed}` : allowed)
              : undefined
          }
          data-format={
            help && needsName(sshAddress(typed))
              ? t('sshAddress.error')
              : help && /(^|\s)-/.test(typed)
                ? t('sshAddress.options')
                : help && /\S\s+\S/.test(typedLogin(typed))
                  ? t('format.noSpace')
                  : format && t(format)
          }
          required={field.required}
          maxLength={512}
          aria-invalid={!!error || undefined}
        />
      )}
      <FieldError text={error} />
      {Object.keys(field.hint).length > 0 && <small>{localized(field.hint, { where })}</small>}
      {note && <small>{note}</small>}
    </label>
  );
  if (!help) return box;
  return (
    <>
      {box}
      {entry && (
        <NewHost
          entry={entry}
          where={where}
          use={
            typed === entry.alias
              ? undefined
              : () => {
                  const box = input.current!;
                  // Said to the form as if typed, so that what was wrong with the field goes.
                  type(box, entry.alias);
                  fillUser(box, entry.user);
                  box.focus();
                }
          }
        />
      )}
    </>
  );
}

export function SourceForm({
  source,
  preset = {},
  drivers,
  nodes = [],
  demo = false,
  sources,
  groups,
  where,
  busy,
  onSubmit,
  onDelete,
  onManual,
  onCancel,
}: {
  source?: Source;
  preset?: SourcePreset;
  /** Descriptions of the installed drivers, from `/api/drivers`. */
  drivers: DriverInfo[];
  /** Machines the source can be reached through: jump hosts and collection machines. */
  nodes?: CollectionNode[];
  demo?: boolean;
  /** Current sources, used to follow the first collection of a new source. */
  sources: Source[];
  groups: Group[];
  where: string;
  busy: boolean;
  /** Creates a source, or updates `id` when given. */
  onSubmit: (body: unknown, id?: string) => Promise<Source>;
  onDelete: (source: Source, deleteKey: boolean) => Promise<void>;
  onManual: () => void;
  onCancel: () => void;
}) {
  const [confirm, confirmation] = useConfirm();
  const [startedWithDriver] = useState(!!preset.driver);
  const [everyKind, setEveryKind] = useState(false);
  const [localStep, setLocalStep] = useState<Step>(source || preset.driver ? 'details' : 'type');
  const [routeStep] = useRouteParam('step');
  const addressed = routeParams().has('add') || routeParams().has('edit');
  const step: Step =
    addressed && routeStep === '3'
      ? 'check'
      : addressed && routeStep === '2'
        ? 'details'
        : localStep;
  const setStep = (next: Step, driver?: string) => {
    // What was wrong with one kind of connection says nothing about the next.
    clear();
    setLocalStep(next);
    if (addressed)
      replaceLayer({
        step: next === 'type' ? '1' : next === 'details' ? '2' : '3',
        ...(next === 'type' ? { add: 'source' } : driver ? { add: driver } : {}),
      });
  };
  // A step starts at its top, however far the one before it was scrolled.
  useLayoutEffect(() => {
    const dialog = document.getElementById('modal-title')?.closest('dialog');
    if (dialog) dialog.scrollTop = 0;
  }, [step]);
  const [selected, setSelected] = useState(source?.driver ?? preset.driver ?? '');
  const [savedId, setSavedId] = useState<string | null>(
    routeStep === '3' ? (source?.id ?? null) : null,
  );
  // Set when this form is the one that just saved: the check runs without another click.
  const [resumed] = useState(() =>
    source && saving.has(source.id) ? { previousAttempt: saving.get(source.id)! } : null,
  );
  useEffect(() => {
    saving.clear();
  }, []);
  const [justSaved, setJustSaved] = useState(!!resumed);
  const [round, setRound] = useState(1);
  const [previousAttempt, setPreviousAttempt] = useState(resumed?.previousAttempt ?? null);
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const [removeError, setRemoveError] = useState<string | null>(null);
  const fields = useRef<HTMLFormElement>(null);
  const kept = useKeepEdits(fields, onCancel);
  const keepSecrets = useSecrets();
  const [route, setRoute] = useState(source?.node ?? '');
  const hosts = useSshHosts(demo);
  const info = driverInfo(drivers, selected);
  const cluster = info.kind === 'cluster';
  const usesSsh = info.fields.some((field) => field.key === 'ssh_alias');
  const routeNode = nodes.find((node) => node.id === route);
  const routeKind = !routeNode ? 'direct' : routeNode.mode === 'jump' ? 'jump' : 'collect';
  // A cluster joins an existing group only when the driver matches.
  const clusters = groups.filter(
    (group) => group.kind === 'cluster' && group.sources.some((item) => item.driver === selected),
  );
  const saved = sources.find((item) => item.id === savedId);
  const reading = !saved || saved.last_attempt === previousAttempt || !checkFinished(saved);
  // The check steps through the connection beside the reading, also where the page was reloaded.
  const found = useChecks(step === 'check' && !demo ? savedId : null, round);
  const checking = step === 'check' && (reading || !found.done);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    clear();
    const refused = (reason: unknown, field: string) => refuse(reason, fields.current, field);
    const added = data.get(NEW_HOST);
    if (added && routeKind !== 'collect' && (await hasSshHost(String(added))) === false)
      return refused(new Error(t('sshAddress.missing', { name: String(added) })), 'ssh_alias');
    if (!(await keepSecrets(data, selected, refused))) return;
    const enabled = data.get('enabled') === 'on';
    // After a failed check the new source exists; further saves update it.
    const target = saved ?? source;
    const values: Record<string, string> = {};
    const options: Record<string, string> = { ...(target?.options ?? {}) };
    for (const field of info.fields) {
      const value = String(data.get(`field:${field.key}`) ?? '').trim();
      if (isCommonField(field.key)) values[field.key] = value;
      // An emptied option is sent as '' and removed by the service.
      else options[field.key] = value;
    }
    // The command's own "ssh", typed along with a name or a login, is part of neither.
    values.ssh_alias &&= typedLogin(values.ssh_alias);
    // A login typed whole: its host is the address, and the user has a field of its own.
    const address = 'username' in values && sshAddress(values.ssh_alias ?? '');
    if (address && !address.needsEntry) {
      values.ssh_alias = address.host;
      values.username ||= address.user;
    }
    const { username, ...connection } = values;
    let body: Record<string, unknown> = {
      enabled,
      interval_minutes: Number(data.get('interval_minutes')),
      ...connection,
      options,
      ...(data.has('node') ? { node: String(data.get('node') ?? '') } : {}),
    };
    const name = String(data.get('name') ?? '').trim();
    // Emptied, where it may be, SSH picks the user again.
    if (target) body = { ...body, name, ...('username' in values ? { username } : {}) };
    else {
      const existing = clusters.find((group) => group.label === name);
      body = {
        ...body,
        name,
        driver: selected,
        username: username || null,
        ...(existing ? { cluster_id: existing.key } : {}),
      };
    }
    try {
      setRemoveError(null);
      const attempt = sources.find((item) => item.id === target?.id)?.last_attempt ?? null;
      setPreviousAttempt(attempt);
      const result = await onSubmit(body, target?.id);
      if (enabled) {
        setJustSaved(true);
        setRound((last) => last + 1);
        setSavedId(result.id);
        setStep('check');
        // Only a new source remounts.
        if (addressed && !source) saving.set(result.id, attempt);
        if (addressed) replaceLayer({ add: null, edit: result.id, step: '3' });
      } else onCancel();
    } catch (reason) {
      // A duplicate login is said at the login, or at the name where there is none to change.
      refuse(reason, fields.current);
    }
  }

  if (step === 'type') {
    const choices = sortDrivers(drivers);
    // A machine reached over SSH is its own kind here, beside the providers' accounts.
    const sections: { id: string; title: MessageKey; drivers: DriverInfo[] }[] = [
      {
        id: 'cluster',
        title: 'source.type.clusters',
        drivers: choices.filter((driver) => driver.kind === 'cluster'),
      },
      {
        id: 'cloud',
        title: 'source.type.accounts',
        drivers: choices.filter((driver) => driver.kind === 'cloud' && driver.name !== 'ssh'),
      },
      {
        id: 'machine',
        title: 'source.type.machines',
        drivers: choices.filter((driver) => driver.name === 'ssh'),
      },
    ];
    // "Add cloud account" offers cloud accounts; the other kinds are one press away.
    const named = preset.title && !everyKind ? preset.kind : undefined;
    const [first, ...others] = sections;
    const ordered = named
      ? sections.filter((section) => section.id === named)
      : preset.kind === 'cloud'
        ? [...others, first]
        : sections;
    return (
      <>
        <header className="modal-header">
          <h2 id="modal-title">{t((named && preset.title) || 'source.add')}</h2>
        </header>
        <div className="choices">
          {ordered.map((section) => (
            <section key={section.id}>
              {!named && <h3 className="meta">{t(section.title)}</h3>}
              {section.id === 'cluster' && (
                <>
                  <button
                    type="button"
                    className={`button${preset.kind === 'cloud' ? '' : ' primary'}`}
                    autoFocus={preset.kind !== 'cloud'}
                    data-start={preset.kind === 'cloud' ? undefined : ''}
                    onClick={() => {
                      setSelected('find');
                      setStep('details', 'find');
                    }}
                  >
                    {t('find.title')}
                  </button>
                  <p className="meta">{t('find.cardHint')}</p>
                </>
              )}
              <ul>
                {section.drivers.map((driver) => (
                  <Choice
                    key={driver.name}
                    title={localized(driver.label)}
                    hint={localized(driver.description)}
                    beta={driver.beta}
                    onChoose={() => {
                      setSelected(driver.name);
                      setStep('details', driver.name);
                    }}
                  />
                ))}
                {section.id === 'machine' && (
                  <Choice
                    title={t('source.type.manual')}
                    hint={t('source.type.manualHint')}
                    onChoose={onManual}
                  />
                )}
              </ul>
            </section>
          ))}
          {named && (
            <button type="button" className="link" onClick={() => setEveryKind(true)}>
              {t('source.type.all')}
            </button>
          )}
          {!demo && !preset.kind && (
            // Routes are managed on Connections; this is where one is first asked for.
            <button
              type="button"
              className="link"
              onClick={() => window.location.replace('#/sources?route=new')}
            >
              {t('routes.add')}
            </button>
          )}
        </div>
      </>
    );
  }

  if (step === 'check' && !savedId && !source)
    return (
      <>
        <header className="modal-header">
          <h2 id="modal-title">{t('source.add')}</h2>
          <p>{t('layer.unavailable')}</p>
        </header>
        <footer className="modal-footer">
          <button className="button" onClick={onCancel}>
            {t('common.close')}
          </button>
        </footer>
      </>
    );

  const failed = !checking && saved?.status === 'error';
  const again = () => {
    setPreviousAttempt(saved?.last_attempt ?? null);
    setRound(round + 1);
    void api('/refresh', { source_id: saved!.id }).catch(() => {});
  };
  if (step === 'check')
    return (
      <>
        <header className="modal-header">
          {/* The button that asks again is gone at once: each round begins at its heading. */}
          <h2 key={round} id="modal-title" tabIndex={-1} ref={takeFocus}>
            {checking ? t('source.check.title', { name: saved?.name ?? '' }) : saved?.name}
          </h2>
          <p role="status">
            {t(
              checking
                ? 'source.check.running'
                : saved?.status === 'error'
                  ? 'source.check.failed'
                  : 'source.check.done',
            )}
          </p>
        </header>
        {/* Until the answer is in: after it, the line above says how it went. */}
        {justSaved && !resumed && checking && (
          <p className="dialog-note">{t('source.check.savedPending')}</p>
        )}
        {savedId && (
          <CheckList
            rows={
              found.done
                ? checkRows(found.rows ?? [], reading ? undefined : saved, info, nodes)
                : (found.rows?.map(shown) ?? null)
            }
            done={!checking}
            error={found.error}
            edit={() => setStep('details')}
          />
        )}
        <footer className="modal-footer">
          <span className="grow" />
          {saved?.status === 'error' && (
            <button className="button" onClick={() => setStep('details')}>
              {t('common.edit')}
            </button>
          )}
          {/* Nothing is done while something still runs. */}
          <button className={checking || failed ? 'button' : 'button primary'} onClick={onCancel}>
            {t(checking || failed ? 'common.close' : 'common.done')}
          </button>
          {/* Something was to be put right: the next step is to see whether it is. */}
          {failed && (
            <button className="button primary" onClick={again}>
              {t('find.again')}
            </button>
          )}
        </footer>
      </>
    );

  if (selected === 'find')
    return (
      <FindClusters
        demo={demo}
        where={where}
        sources={sources}
        onBack={startedWithDriver ? undefined : () => setStep('type')}
        onClose={onCancel}
      />
    );

  const editing = saved ?? source;
  // The other logins of a cluster are named with it: renaming one renames them all.
  const shared =
    !!editing && sources.filter((item) => item.cluster_id === editing.cluster_id).length > 1;
  return (
    <>
      {confirmation}
      {kept}
      <header className="modal-header">
        <h2 id="modal-title">
          {editing
            ? editing.name
            : // "Add a GPU machine" opens here directly and keeps what it said.
              startedWithDriver && selected === 'ssh'
              ? t('setup.machine')
              : localized(info.label)}
        </h2>
        <details className="form-about">
          <summary>{t('source.form.about')}</summary>
          <p>{localized(info.details, { where })}</p>
        </details>
      </header>
      <form ref={fields} {...form} onSubmit={(event) => void submit(event)}>
        <div className="form-grid one">
          {editing && <p className="meta">{localized(info.label)}</p>}
          <label>
            {cluster ? t('source.form.cluster') : t('source.form.name')}
            <input
              name="name"
              list={cluster && !editing ? 'source-clusters' : undefined}
              defaultValue={editing?.name ?? preset.clusterName ?? info.default_name}
              placeholder={example(info.name_placeholder || info.default_name)}
              maxLength={80}
              required
              autoFocus={!editing}
              data-start={editing ? undefined : ''}
              aria-invalid={!!errors.name || undefined}
            />
            <FieldError text={errors.name} />
            {cluster && shared && <small>{t('source.form.clusterRenames')}</small>}
            {cluster && (
              <datalist id="source-clusters">
                {clusters.map((group) => (
                  <option key={group.key} value={group.label} />
                ))}
              </datalist>
            )}
          </label>
          {info.fields.map((field) => (
            <FieldInput
              key={field.key}
              field={field}
              where={where}
              // History is a record: what has already happened keeps the login it happened to.
              note={
                editing && field.identity
                  ? t('source.form.loginChange')
                  : preset.field === field.key
                    ? preset.note
                    : undefined
              }
              autoFocus={preset.field === field.key}
              whole={info.fields.some((item) => item.key === 'username')}
              value={
                editing
                  ? fieldValue(editing, field.key)
                  : field.key === 'credential'
                    ? ''
                    : field.default
              }
              node={routeKind === 'collect' ? routeNode?.name : undefined}
              error={errors[`field:${field.key}`]}
              format={
                // A Kubernetes login is the namespace it reads.
                selected === 'kubernetes' && field.key === 'username'
                  ? FORMATS.namespace
                  : FORMATS[field.key]
              }
              // A collection machine resolves the alias with its own SSH configuration.
              list={field.key === 'ssh_alias' && routeKind !== 'collect' ? 'ssh-hosts' : undefined}
              taken={hosts.map((host) => host.alias)}
            />
          ))}
          <datalist id="ssh-hosts">
            {hosts.map((host) => (
              <option key={host.alias} value={host.alias}>
                {sshHostHint(host)}
              </option>
            ))}
          </datalist>
          {(nodes.length > 0 || route) && (
            <label className="span-two">
              {t('source.form.route')}
              <select
                name="node"
                value={route}
                aria-invalid={!!errors.node || undefined}
                onChange={(event) => setRoute(event.target.value)}
              >
                <option value="">{t('source.form.routeDirect', { where })}</option>
                {nodes.map((node) => (
                  <option
                    key={node.id}
                    value={node.id}
                    // A jump host only forwards SSH; a cloud API is not called through it.
                    disabled={node.mode === 'jump' && !usesSsh && node.id !== route}
                  >
                    {t(`source.form.routeVia.${node.mode === 'jump' ? 'jump' : 'collect'}`, {
                      name: node.name,
                    })}
                  </option>
                ))}
              </select>
              <FieldError text={errors.node} />
            </label>
          )}
          <label className="span-two">
            {t('source.form.interval')}
            <select name="interval_minutes" defaultValue={editing?.interval_minutes ?? 10}>
              {[...new Set([5, 10, 30, 60, editing?.interval_minutes ?? 10])]
                .sort((a, b) => a - b)
                .map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {t('common.minutes', { count: minutes })}
                  </option>
                ))}
            </select>
          </label>
          <FieldSwitch
            name="enabled"
            defaultChecked={editing?.enabled ?? true}
            label={t('source.form.enabled')}
          />
        </div>
        <FormFooter
          busy={busy}
          error={removeError ?? rest}
          onCancel={onCancel}
          label={editing ? t('common.save') : t('source.form.saveAndCheck')}
          extra={
            source ? (
              <button
                type="button"
                className="button danger-text"
                disabled={busy}
                onClick={async () => {
                  let deleteKey = false;
                  if (
                    await confirm(
                      t('source.deleteConfirm', { name: source.name }),
                      t('layer.removeSource'),
                      undefined,
                      removalMore(source, sources, nodes, (ticked) => (deleteKey = ticked)),
                    )
                  )
                    void onDelete(source, deleteKey).catch((reason) =>
                      setRemoveError(errorText(reason, 'error.save')),
                    );
                }}
              >
                {t('common.remove')}
              </button>
            ) : !source && step === 'details' && !startedWithDriver ? (
              <button type="button" className="button" data-leaves onClick={() => setStep('type')}>
                {t('common.back')}
              </button>
            ) : undefined
          }
        />
      </form>
    </>
  );
}
