import { useRouteParam, routeParams } from './useRouteParam';
import { replaceLayer } from './layers/routes';
import { useConfirm } from './layers/useConfirm';
import { ConnectionChecks } from './ConnectionChecks';
import { FindClusters } from './FindClusters';
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { CheckCircle2, Loader2, MinusCircle, XCircle } from 'lucide-react';
import type { CollectionNode, DriverField, DriverInfo, Instance, Kind, Source } from './types';
import type { Group } from './groups';
import { errorText, localized, t } from './i18n';
import type { MessageKey } from './i18n';
import { checkFinished, checklist } from './sourceCheck';
import { driverInfo, fieldValue, isCommonField, sortDrivers } from './drivers';
import { sshHostHint, useSshHosts } from './sshHosts';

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

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'JPY', 'AED', 'SGD', 'CAD', 'AUD'];

/** A placeholder is an example and says so ("e.g. cluster-a"), so an empty field never looks filled in. */
const example = (value: string) => (value ? t('common.example', { value }) : undefined);

export function InstanceForm({
  item,
  platforms,
  where,
  busy,
  onSubmit,
  onCancel,
}: {
  item?: Instance;
  /** Platform names already in use, offered as suggestions. */
  platforms: string[];
  where: string;
  busy: boolean;
  onSubmit: (body: unknown) => Promise<void>;
  onCancel: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const [existingAlias, setExistingAlias] = useState(item?.existing_alias ?? false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const body = {
      platform: item?.platform ?? String(values.platform ?? '').trim(),
      name: values.name,
      external_id: item?.external_id ?? values.external_id,
      host: values.host,
      port: existingAlias ? 22 : Number(values.port),
      username: existingAlias ? (item?.username ?? 'root') : values.username,
      identity_file: existingAlias ? null : values.identity_file || null,
      existing_alias: existingAlias,
      monitoring: values.monitoring === 'on',
      gpu_count: values.gpu_count ? Number(values.gpu_count) : null,
      gpu_type: values.gpu_type || null,
      hourly_cost: values.hourly_cost ? Number(values.hourly_cost) : null,
      currency: values.currency,
    };
    try {
      setFormError(null);
      await onSubmit(body);
    } catch (reason) {
      setFormError(errorText(reason, 'error.save'));
    }
  }
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title">
          {item ? t('instance.form.edit', { name: item.name }) : t('instance.form.add')}
        </h2>
        <p>{t('instance.form.intro')}</p>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <div className="form-grid">
          <label>
            {t('instance.form.platform')}
            <input
              name="platform"
              list="instance-platforms"
              defaultValue={item?.platform ?? ''}
              placeholder={t('instance.form.platformPlaceholder')}
              disabled={!!item}
              required
              maxLength={60}
            />
            <datalist id="instance-platforms">
              {platforms.map((platform) => (
                <option key={platform} value={platform} />
              ))}
            </datalist>
          </label>
          <label>
            {t('instance.form.name')}
            <input
              name="name"
              defaultValue={item?.name}
              placeholder={example('gpu-box-01')}
              required
              maxLength={100}
              autoFocus
            />
          </label>
          <label className="span-two">
            {t('instance.form.externalId')}
            <input
              name="external_id"
              defaultValue={item?.external_id ?? ''}
              readOnly={!!item}
              placeholder={t('instance.form.externalIdPlaceholder')}
              pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]*"
              required
            />
            <small>{t('instance.form.externalIdHint')}</small>
          </label>
          <label className="checkbox span-two">
            <input
              type="checkbox"
              checked={existingAlias}
              onChange={(event) => setExistingAlias(event.target.checked)}
            />
            <span>{t('instance.form.existingAlias', { where })}</span>
          </label>
          <label className={existingAlias ? 'span-two' : ''}>
            {existingAlias ? t('instance.form.alias') : t('instance.form.host')}
            <input
              name="host"
              defaultValue={item?.host ?? ''}
              placeholder={example(existingAlias ? 'gpu-box' : '192.0.2.10')}
              required
            />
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
                />
              </label>
              <label>
                {t('instance.username')}
                <input name="username" defaultValue={item?.username ?? 'root'} required />
              </label>
              <label>
                <span>
                  {t('instance.form.key', { where })} <small>{t('common.optional')}</small>
                </span>
                <input
                  name="identity_file"
                  defaultValue={item?.identity_file ?? ''}
                  placeholder={example('~/.ssh/id_ed25519')}
                />
              </label>
            </>
          )}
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
            />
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
          <label>
            <span>
              {t('instance.form.price')} <small>{t('common.optional')}</small>
            </span>
            <input
              name="hourly_cost"
              defaultValue={item?.hourly_cost ?? ''}
              type="number"
              min="0"
              step="0.001"
            />
          </label>
          <label>
            {t('instance.form.currency')}
            <select name="currency" defaultValue={item?.currency ?? 'USD'}>
              {[...new Set([...CURRENCIES, item?.currency ?? 'USD'])].map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox span-two">
            <input name="monitoring" type="checkbox" defaultChecked={item?.monitoring ?? false} />
            <span>{t('instance.form.monitoring', { where })}</span>
          </label>
        </div>
        <FormFooter
          busy={busy}
          error={formError}
          onCancel={onCancel}
          label={item ? t('common.save') : t('common.add')}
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
export type SourcePreset = { driver?: string; clusterName?: string; kind?: Kind };

function TypeCard({
  title,
  hint,
  beta = false,
  onChoose,
}: {
  title: string;
  /** What the source reads: printed under the name, so touch and keyboard users see it too. */
  hint: string;
  beta?: boolean;
  onChoose: () => void;
}) {
  return (
    <button className="type-card" onClick={onChoose}>
      <strong>
        {title}
        {beta && <span className="tag beta">{t('source.type.beta')}</span>}
      </strong>
      {hint && <span className="type-hint clamp">{hint}</span>}
    </button>
  );
}

function FieldInput({
  field,
  value,
  where,
  half,
  list,
}: {
  field: DriverField;
  value: string;
  where: string;
  half: boolean;
  /** A datalist of suggestions for this input. */
  list?: string;
}) {
  const name = `field:${field.key}`;
  return (
    <label className={half ? '' : 'span-two'}>
      <span>
        {localized(field.label)}
        {!field.required && <small className="optional"> {t('common.optional')}</small>}
      </span>
      {field.choices ? (
        <select name={name} defaultValue={value} required={field.required}>
          {!field.required && <option value="">—</option>}
          {field.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : (
        <input
          name={name}
          list={list}
          defaultValue={value}
          placeholder={example(field.placeholder)}
          pattern={field.pattern ?? undefined}
          required={field.required}
          maxLength={field.key === 'credential' ? 256 : 512}
        />
      )}
      {Object.keys(field.hint).length > 0 && <small>{localized(field.hint, { where })}</small>}
    </label>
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
  onDelete: (source: Source) => Promise<void>;
  onManual: () => void;
  onCancel: () => void;
}) {
  const [confirm, confirmation] = useConfirm();
  const [startedWithDriver] = useState(!!preset.driver);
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
    setLocalStep(next);
    if (addressed)
      replaceLayer({
        step: next === 'type' ? '1' : next === 'details' ? '2' : '3',
        ...(next === 'type' ? { add: 'source' } : driver ? { add: driver } : {}),
      });
  };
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
  const [checkStarted, setCheckStarted] = useState(!!resumed);
  const [previousAttempt, setPreviousAttempt] = useState(resumed?.previousAttempt ?? null);
  const [formError, setFormError] = useState<string | null>(null);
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
  const checking =
    step === 'check' && (!saved || saved.last_attempt === previousAttempt || !checkFinished(saved));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const enabled = form.get('enabled') === 'on';
    // After a failed check the new source exists; further saves update it.
    const target = saved ?? source;
    const values: Record<string, string> = {};
    const options: Record<string, string> = { ...(target?.options ?? {}) };
    for (const field of info.fields) {
      if (target && field.identity) continue;
      const value = String(form.get(`field:${field.key}`) ?? '').trim();
      if (isCommonField(field.key)) values[field.key] = value;
      // An emptied option is sent as '' and removed by the service.
      else options[field.key] = value;
    }
    const { username, ...connection } = values;
    let body: Record<string, unknown> = {
      enabled,
      interval_minutes: Number(form.get('interval_minutes')),
      ...connection,
      options,
      ...(form.has('node') ? { node: String(form.get('node') ?? '') } : {}),
    };
    if (!target) {
      const name = String(form.get('name') ?? '').trim();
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
      setFormError(null);
      const attempt = sources.find((item) => item.id === target?.id)?.last_attempt ?? null;
      setPreviousAttempt(attempt);
      const result = await onSubmit(body, target?.id);
      if (enabled) {
        setJustSaved(true);
        setCheckStarted(true);
        setSavedId(result.id);
        setStep('check');
        // Only a new source remounts.
        if (addressed && !source) saving.set(result.id, attempt);
        if (addressed) replaceLayer({ add: null, edit: result.id, step: '3' });
      } else onCancel();
    } catch (reason) {
      setFormError(errorText(reason, 'error.save'));
    }
  }

  if (step === 'type') {
    const choices = sortDrivers(drivers).filter(
      (driver) => !preset.kind || driver.kind === preset.kind,
    );
    const sections: { kind: Kind; title: MessageKey }[] = [
      { kind: 'cluster', title: 'source.type.clusters' },
      { kind: 'cloud', title: 'source.type.machines' },
    ];
    const shown = sections.filter((section) => !preset.kind || section.kind === preset.kind);
    return (
      <>
        <header className="modal-header">
          <h2 id="modal-title">{t('source.add')}</h2>
        </header>
        {hosts.length > 0 && preset.kind !== 'cloud' && (
          <div className="type-cards find-card">
            <TypeCard
              title={t('find.title')}
              hint={t('find.cardHint')}
              onChoose={() => {
                setSelected('find');
                setStep('details', 'find');
              }}
            />
          </div>
        )}
        {shown.map((section) => (
          <section key={section.kind} className="type-section">
            {shown.length > 1 && <h3>{t(section.title)}</h3>}
            <div className="type-cards">
              {choices
                .filter((driver) => driver.kind === section.kind)
                .map((driver) => (
                  <TypeCard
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
              {section.kind === 'cloud' && (
                <TypeCard
                  title={t('source.type.manual')}
                  hint={t('source.type.manualHint')}
                  onChoose={onManual}
                />
              )}
            </div>
          </section>
        ))}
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

  if (step === 'check')
    return (
      <>
        <header className="modal-header">
          <h2 id="modal-title">{t('source.check.title', { name: saved?.name ?? '' })}</h2>
          <p>
            {!checkStarted
              ? t('source.check.ready')
              : !justSaved
                ? null
                : checking
                  ? t('source.check.running')
                  : saved?.status === 'error'
                    ? t('source.check.failed')
                    : t('source.check.done')}
          </p>
        </header>
        {/* A new source has nothing that was broken. */}
        {justSaved && !resumed && <p className="dialog-note">{t('source.check.savedPending')}</p>}
        {savedId &&
          (checkStarted ? (
            <ConnectionChecks key={savedId} sourceId={savedId} />
          ) : (
            <p>
              <button className="button" onClick={() => setCheckStarted(true)}>
                {t('source.check.run')}
              </button>
            </p>
          ))}
        {justSaved && (
          <ul className="checklist">
            {checklist(checking ? undefined : saved, info).map((row) => (
              <li key={row.label} className={row.state}>
                {row.state === 'ok' ? (
                  <CheckCircle2 size={16} />
                ) : row.state === 'failed' ? (
                  <XCircle size={16} />
                ) : row.state === 'pending' ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <MinusCircle size={16} />
                )}
                <span>
                  <strong>{row.label}</strong>
                  {row.detail && <small>{row.detail}</small>}
                  {row.raw && <small className="muted raw-error">{row.raw}</small>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <footer className="modal-footer">
          <span className="grow" />
          {saved?.status === 'error' && (
            <button className="button" onClick={() => setStep('details')}>
              {t('source.check.back')}
            </button>
          )}
          <button className="button primary" onClick={onCancel}>
            {t('common.done')}
          </button>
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
  const identity = info.fields.find((field) => field.identity);
  const shown = info.fields.filter((field) => !(editing && field.identity));
  return (
    <>
      {confirmation}
      <header className="modal-header">
        <h2 id="modal-title">{editing ? editing.name : localized(info.label)}</h2>
        <details className="form-about">
          <summary>{t('source.form.about')}</summary>
          <p>{localized(info.details, { where })}</p>
        </details>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <div className="form-grid">
          {editing ? (
            <div className="source-identity span-two">
              <div>
                <strong>{editing.name}</strong>
                <span>{(identity && fieldValue(editing, identity.key)) || editing.driver}</span>
              </div>
            </div>
          ) : (
            <label className={cluster && identity ? '' : 'span-two'}>
              {cluster ? t('source.form.cluster') : t('source.form.name')}
              <input
                name="name"
                list={cluster ? 'source-clusters' : undefined}
                defaultValue={preset.clusterName ?? info.default_name}
                placeholder={example(info.name_placeholder || info.default_name)}
                maxLength={80}
                required
                autoFocus
              />
              {cluster && (
                <datalist id="source-clusters">
                  {clusters.map((group) => (
                    <option key={group.key} value={group.label} />
                  ))}
                </datalist>
              )}
            </label>
          )}
          {shown.map((field) => (
            <FieldInput
              key={field.key}
              field={field}
              where={where}
              half={cluster && field.identity}
              value={editing ? fieldValue(editing, field.key) : field.default}
              // A collection machine resolves the alias with its own SSH configuration.
              list={field.key === 'ssh_alias' && routeKind !== 'collect' ? 'ssh-hosts' : undefined}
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
              <select name="node" value={route} onChange={(event) => setRoute(event.target.value)}>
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
          <label className="checkbox span-two">
            <input name="enabled" type="checkbox" defaultChecked={editing?.enabled ?? true} />
            <span>{t('source.form.enabled')}</span>
          </label>
        </div>
        <FormFooter
          busy={busy}
          error={formError}
          onCancel={onCancel}
          label={editing ? t('common.save') : t('source.form.saveAndCheck')}
          extra={
            source ? (
              <button
                type="button"
                className="button danger-text"
                disabled={busy}
                onClick={async () => {
                  if (
                    await confirm(
                      t('source.deleteConfirm', { name: source.name }),
                      t('layer.removeSource'),
                    )
                  )
                    void onDelete(source).catch((reason) =>
                      setFormError(errorText(reason, 'error.save')),
                    );
                }}
              >
                {t('common.remove')}
              </button>
            ) : !source && step === 'details' && !startedWithDriver ? (
              <button type="button" className="button" onClick={() => setStep('type')}>
                {t('common.back')}
              </button>
            ) : undefined
          }
        />
      </form>
    </>
  );
}
