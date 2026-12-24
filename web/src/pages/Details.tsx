import { AskSomeone } from '../AskSomeone';
import { useEffect, useState } from 'react';
import { ClockText } from '../data/ClockText';
import { useConfirm } from '../layers/useConfirm';
import { Ellipsis, Loader2 } from 'lucide-react';
import { MenuButton } from '../layers/Popover';
import type { GpuRow, Instance, Source, SSHConfig } from '../types';
import { formatMessage, locale, lowUseDuration, t } from '../i18n';
import {
  costThisRun,
  dateTime,
  instanceAllocation,
  instanceLifecycle,
  lowUseText,
  money,
  relativeTime,
  runningHours,
  runningPrice,
  runningSince,
  sourceHasData,
} from '../domain';
import { gpuModel, roughMoney } from '../format';
import { useClock } from '../ui/clock';
import { directSSHCommand, routeJump, shellWord } from '../connections';
import { statusLabel } from '../labels';
import { idleButHeld } from '../machines';
import { causeKey, machineStep, type NextStep } from '../sourceHelp';
import { sshTarget } from '../sshAddress';
import { NextStepLine } from '../ui/NextStepLine';
import { readingOff, stateName } from '../standing';
import { joined } from './JobRows';
import { TurnOn } from './machineParts';
import { api } from '../api';
import { routeHash } from '../routes';
import { saveFile } from '../saveFile';
import { Meter, Status } from '../ui';
import { Command } from '../ui/Command';
import '../ui/board.css';
import './machine.css';
import type { Ctx } from './shared';
import { InstanceRunCost, MachineNodeNote } from './shared';
import { snoozeItems } from './snooze';
import { ranFor } from './ranFor';

export function SSHConfigView({
  config,
  remote,
  serverName,
  busy,
  onInstall,
}: {
  config: SSHConfig;
  remote: boolean;
  serverName: string;
  busy: boolean;
  onInstall: () => Promise<void>;
}) {
  // Without a Host block of ComputeDeck's own there is nothing to install or download.
  const empty = !/^Host (?!\*)/m.test(config.config);
  return (
    <>
      <header className="modal-header">
        <h2 id="modal-title">{remote ? t('ssh.title.remote') : t('ssh.title')}</h2>
        {!empty && <p>{remote ? t('ssh.intro.remote', { server: serverName }) : t('ssh.intro')}</p>}
      </header>
      <div className="config-path">
        <code>{config.path}</code>
        {!remote && (
          <Status
            state={config.installed ? 'ready' : 'unconfigured'}
            label={config.installed ? t('common.installed') : t('common.notInstalled')}
          />
        )}
      </div>
      {empty ? (
        <p className="dialog-note" id="ssh-empty">
          {t('ssh.empty')}
        </p>
      ) : (
        <pre className="config-preview">{config.config}</pre>
      )}
      <footer className="modal-footer">
        <button
          className="button"
          disabled={empty}
          aria-describedby={empty ? 'ssh-empty' : undefined}
          onClick={() =>
            saveFile('computedeck.conf', new Blob([config.config], { type: 'text/plain' }))
          }
        >
          {t('common.download')}
        </button>
        {!remote && (
          <button
            className="button primary"
            disabled={busy || config.installed || empty}
            aria-describedby={empty ? 'ssh-empty' : undefined}
            onClick={() => void onInstall()}
          >
            {busy && <Loader2 size={14} className="spin" />}
            {config.installed ? t('common.installed') : t('ssh.install')}
          </button>
        )}
      </footer>
    </>
  );
}

function Metrics({ values }: { values: { label: string; value: number | null | undefined }[] }) {
  if (values.every((item) => item.value == null)) return null;
  return (
    <div className="drawer-metrics">
      {values.map((item) => (
        <div key={item.label}>
          <span>{item.label}</span>
          <Meter value={item.value ?? null} />
        </div>
      ))}
    </div>
  );
}

// The job and run panels have their own file; the machine's stays here.
export { ArrayDetail, JobDetail } from './JobPanel';

/**
 * A command that works as pasted on this computer: an alias only where its SSH config has it
 * (the reader's own, or ComputeDeck's once installed), else user, host and port in full.
 * Null while there is nothing to connect to.
 */
function connectCommand(
  item: Instance,
  source: Source | undefined,
  jump: string | null,
  alias: boolean,
  key: string | null,
): string | null {
  const hop = jump ? `-J ${shellWord(jump)} ` : '';
  if (alias || (item.existing_alias && item.ssh_alias)) {
    // A machine added by its whole login is reached as that user.
    const target = source?.driver === 'ssh' ? sshTarget(source) : item.ssh_alias;
    return `ssh ${hop}${shellWord(target)}`;
  }
  const strict = directSSHCommand(item, jump, key);
  // A login name or host a shell would read differently keeps the strict form.
  if (!strict || !/^(\w[\w.-]*)?$/.test(item.username) || !/^\w[\w.:-]*$/.test(item.host!))
    return strict;
  const identity = key ? `-i ${shellWord(key)} ` : '';
  // Without a login name, SSH takes the one its configuration has.
  const login = item.username && `${item.username}@`;
  return `ssh ${hop}${identity}-p ${item.port} ${login}${item.host}`;
}

/** Whether ComputeDeck's alias for this machine is in this computer's own SSH config. */
function useInstalledAlias({ demo, remote }: Ctx, { ssh_alias, existing_alias }: Instance) {
  // A server's SSH config is not the one the command is pasted against.
  const wanted = !demo && !remote && !!ssh_alias && !existing_alias;
  const [config, setConfig] = useState<SSHConfig | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    // Without an answer the command spells out user, host and port, which always works.
    api<SSHConfig>('/ssh/config').then(
      (next) => current && setConfig(next),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [wanted, ssh_alias]);
  return wanted && !!config?.installed && config.config.split('\n').includes(`Host ${ssh_alias}`);
}

/** The failed SSH check, first in the panel: what failed, why, and where to put it right. */
function MachineProblem({
  item,
  ctx,
  source,
  step,
}: {
  item: Instance;
  ctx: Ctx;
  source?: Source;
  /** What a hand-entered machine's reader does next. */
  step: NextStep | null;
}) {
  const error = item.ssh_error;
  const known = error && typeof error !== 'string' ? causeKey(error) : undefined;
  const consoleUrl = item.console_url?.startsWith('https://') ? item.console_url : null;
  let fix = null;
  if (item.manual) fix = step && <NextStepLine step={step} />;
  else if (source?.driver !== 'ssh' && consoleUrl)
    fix = (
      <p>
        <a className="button primary" href={consoleUrl} target="_blank" rel="noreferrer">
          {t('machine.fixInConsole')}
        </a>
      </p>
    );
  else if (source)
    fix = (
      <p>
        <button type="button" className="button primary" onClick={() => ctx.diagnose(source)}>
          {t('clusters.fix')}
        </button>
      </p>
    );
  return (
    <>
      <p className="figure pane-answer red">
        {t(known ?? 'msg.attention_instance_ssh_failed', { name: item.name })}
      </p>
      {error && !known && <p>{formatMessage(error)}</p>}
      {/* The words SSH used, for whoever reads them. */}
      {known && typeof error !== 'string' && typeof error?.detail === 'string' && (
        <p className="meta mono">{error.detail}</p>
      )}
      {item.last_probe_attempt && (
        <p className="meta">
          <ClockText>
            {() => t('machine.checked', { time: relativeTime(item.last_probe_attempt) })}
          </ClockText>
        </p>
      )}
      {known === 'source.cause.key' && !item.manual && <p>{t('machine.sendKey')}</p>}
      {fix}
      <p>
        <AskSomeone
          copy={ctx.copy}
          name={item.ssh_alias ? `${item.name} (${item.ssh_alias})` : item.name}
          error={
            error &&
            ((typeof error !== 'string' && String(error.detail ?? '')) || formatMessage(error))
          }
          command={item.ssh_alias ? `ssh ${item.ssh_alias}` : undefined}
          refused={known === 'source.cause.key'}
        />
      </p>
    </>
  );
}

/** ComputeDeck only watches: how a rented machine that costs money is stopped. */
function MachineStop({
  item,
  source,
  editable,
}: {
  item: Instance;
  source?: Source;
  editable: boolean;
}) {
  const provider = !item.manual && !!source && source.driver !== 'ssh';
  const consoleUrl = item.console_url?.startsWith('https://') ? item.console_url : null;
  // The fix above may already lead to the console.
  const linked = item.ssh_status === 'error' && !item.manual && source?.driver !== 'ssh';
  // Chinese sentences follow one another without a space.
  const space = locale() === 'en' && ' ';
  return (
    <p className="machine-stop">
      {t('machine.cannotStop')}
      {space}
      {consoleUrl ? (
        linked ? (
          t('machine.stopThere')
        ) : (
          <a className="link" href={consoleUrl} target="_blank" rel="noreferrer">
            {t('lowUse.console')}
          </a>
        )
      ) : provider ? (
        t('machine.stopAt', { platform: item.platform })
      ) : (
        <>
          {t('machine.stopByHand')}
          {/* A price typed for the reader's own machine is taken back the same way. */}
          {editable && space}
          {editable && t('machine.notRented')}
        </>
      )}
    </p>
  );
}

export function InstanceDetail({
  item,
  ctx,
  onProbe,
  onEdit,
  onDelete,
}: {
  item: Instance;
  ctx: Ctx;
  onProbe: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}) {
  const [confirm, confirmation] = useConfirm();
  const { demo, remote, busy } = ctx;
  const life = instanceLifecycle(item.state);
  // Busy GPUs, as the last SSH check counted them.
  const counted = item.manual || item.metrics_scope === 'host_visible';
  const inUse = instanceAllocation(item);
  const since = runningSince(item);
  const source = ctx.data.sources.find((entry) => entry.id === item.source_id);
  const provider = !item.manual && !!source && source.driver !== 'ssh';
  // Where no price is reported, the connection may take the reader's own.
  const priceField =
    life === 'held' &&
    item.hourly_cost == null &&
    ctx.drivers
      ?.find((driver) => driver.name === source?.driver)
      ?.fields.find((field) => field.key === 'prices' || field.key === 'price')?.key;
  // Money goes on until whoever rents the machine out is told to stop.
  const rented = (provider || !!item.hourly_cost) && life !== 'not_held';
  const installed = useInstalledAlias(ctx, item);
  const command =
    life === 'not_held'
      ? null
      : connectCommand(
          item,
          source,
          routeJump(source, ctx.nodes),
          installed,
          remote ? null : item.identity_file,
        );
  const unchecked = demo
    ? 'instance.offInDemo'
    : ctx.readOnly
      ? 'instance.probeReadOnly'
      : !item.host
        ? 'instance.probeNoHost'
        : null;
  const failed = item.ssh_status === 'error';
  const step = item.manual && failed ? machineStep(item, command) : null;
  const off = readingOff(item);
  // These providers never say how busy a GPU is, so nobody can be told that one stands idle.
  const silent =
    !item.manual &&
    item.gpu_count !== 0 &&
    ['runpod', 'lambda', 'aws-ec2', 'gpuhub'].includes(source?.driver ?? '') &&
    ['no_reading', 'coverage', 'stale'].includes(item.low_use?.reason ?? 'no_reading') &&
    item.low_use?.state !== 'low' &&
    item.low_use?.state !== 'busy';
  const snooze = snoozeItems(ctx, item.id);
  const unknown = <span className="muted">{t('status.unknown')}</span>;
  return (
    <>
      <div className="drawer-body pane machine-panel">
        {confirmation}
        <div className="pane-head">
          <MachineState item={item} source={source} />
          {/* A failed check is the news; the cost of this run then follows it in small. */}
          {failed && <MachineProblem item={item} ctx={ctx} source={source} step={step} />}
          <MachineAnswer item={item} source={source} />
          {off && !ctx.readOnly && (
            <p>
              <TurnOn ctx={ctx} items={[item]} primary={!failed} />
            </p>
          )}
          {priceField && !ctx.readOnly && (
            <p>
              <button
                type="button"
                className={provider ? 'button' : 'link'}
                disabled={demo}
                onClick={() =>
                  ctx.configure(source, {
                    field: priceField,
                    note: item.instance_type
                      ? t('usage.priceFor', { name: item.name, type: item.instance_type })
                      : undefined,
                  })
                }
              >
                {t('usage.addPrice')}
              </button>
              {demo && <span className="meta"> {t('instance.offInDemo')}</span>}
            </p>
          )}
        </div>
        {item.low_use?.state === 'low' && (
          <div>
            <p>{lowUseText(item, ctx.data.low_use_settings)}</p>
            <p>
              <a className="link" href={routeHash('notify')}>
                {t('lowUse.alerts')}
              </a>
            </p>
          </div>
        )}
        {silent && <p>{t('lowUse.providerMissing', { platform: source!.name })}</p>}
        {rented && (
          <MachineStop item={item} source={source} editable={!!item.manual && !ctx.readOnly} />
        )}
        <MachineNodeNote item={item} />
        <dl className="kv">
          <div>
            <dt>GPU</dt>
            <dd>
              {item.gpu_count == null
                ? unknown
                : `${item.gpu_count} × ${gpuModel(item.gpu_type) || 'GPU'}`}
            </dd>
          </div>
          {/* How many are taken, or that the check tried and could not tell. */}
          {counted && (inUse != null || !!item.probe_warnings?.length) && (
            <div>
              <dt>{t('instance.gpusBusy')}</dt>
              <dd>{inUse ?? unknown}</dd>
            </div>
          )}
          {since && (
            <div>
              <dt>{t('cost.since')}</dt>
              <dd>
                {since.origin === 'provider'
                  ? dateTime(since.at)
                  : t('cost.since.observed', { time: dateTime(since.at) })}
              </dd>
            </div>
          )}
          {/* A failed check has its own block at the top; a test never asked for has nothing. */}
          {item.ssh_status !== 'error' && !(off && item.ssh_status === 'unverified') && (
            <div>
              <dt>{t('instance.sshState')}</dt>
              <dd>
                <Status state={item.ssh_status} />
                {item.last_probe_attempt && (
                  <span className="muted">
                    {' · '}
                    <ClockText>
                      {() => t('instance.checked', { time: relativeTime(item.last_probe_attempt) })}
                    </ClockText>
                  </span>
                )}
              </dd>
            </div>
          )}
        </dl>
        {counted && inUse == null && !!item.probe_warnings?.length && (
          <p className="panel-note">{formatMessage(item.probe_warnings[0])}</p>
        )}
        <GpuDetails item={item} />
        <Metrics
          values={[
            // Each GPU has its own bar above, where the check read them one by one.
            ...(item.gpus?.length ? [] : [{ label: 'GPU', value: item.gpu_utilization }]),
            { label: 'CPU', value: item.cpu_utilization },
            { label: t('common.memory'), value: item.memory_utilization },
          ]}
        />
        {!step?.command && (
          <section className="drawer-section">
            <h3>{t('drawer.connect')}</h3>
            {command ? (
              <Command
                text={command}
                label={t('instance.copyCommand')}
                copy={() => void ctx.copy(command, { kind: 'command' })}
              />
            ) : (
              <p className="meta">
                {t(
                  life === 'not_held'
                    ? 'instance.noCommand.stopped'
                    : item.manual
                      ? 'instance.noCommand.own'
                      : 'instance.noCommand.provider',
                )}
              </p>
            )}
          </section>
        )}
        <details className="machine-details">
          <summary>{t('drawer.details')}</summary>
          <dl className="kv">
            <div>
              <dt>{t('cost.price')}</dt>
              <dd>
                {item.hourly_cost == null ? (
                  <span className="muted">{t('usage.noPrice')}</span>
                ) : runningPrice(item) == null ? (
                  t('cloud.priceWhenRunning', { price: money(item.hourly_cost, item.currency) })
                ) : (
                  t('cost.perInstance', { price: money(item.hourly_cost, item.currency) })
                )}
                {item.price_origin === 'user' && (
                  <span className="sub">{t('usage.yourPrice')}</span>
                )}
                {!!item.hourly_cost && (item.gpu_count ?? 0) > 1 && (
                  <span className="sub">
                    {t('cost.perGpu', {
                      price: money(item.hourly_cost / item.gpu_count!, item.currency),
                    })}
                  </span>
                )}
              </dd>
            </div>
            {runningPrice(item) != null && since && (
              <div>
                <dt>{t('cost.thisRun')}</dt>
                <dd>
                  <InstanceRunCost item={item} source={source} />
                </dd>
              </div>
            )}
            <div>
              <dt>{t('usage.col.platform')}</dt>
              <dd>{item.platform}</dd>
            </div>
            <div>
              <dt>{item.existing_alias ? t('instance.existingAlias') : t('instance.hostPort')}</dt>
              <dd className="mono">
                {!item.host
                  ? unknown
                  : item.existing_alias
                    ? item.host
                    : `${item.host}:${item.port ?? '?'}`}
              </dd>
            </div>
            {/* An alias of the reader's own decides the login itself. */}
            {item.username && !(item.manual && item.existing_alias) && (
              <div>
                <dt>{t('instance.username')}</dt>
                <dd className="mono">{item.username}</dd>
              </div>
            )}
            {/* A machine reached by its own alias already shows it above. */}
            {item.ssh_alias && !(item.existing_alias && item.ssh_alias === item.host) && (
              <div>
                <dt>{t('cloud.col.alias')}</dt>
                <dd className="mono">{item.ssh_alias}</dd>
              </div>
            )}
            <div>
              <dt>
                {remote ? t('instance.keyRemote', { server: ctx.serverName }) : t('instance.key')}
              </dt>
              <dd className="mono">{item.identity_file || t('instance.defaultKey')}</dd>
            </div>
            <div>
              <dt>{t('instance.id')}</dt>
              <dd className="mono">{item.id}</dd>
            </div>
            <div>
              <dt>{t('instance.updated')}</dt>
              <dd>
                <ClockText>{() => relativeTime(item.observed_at)}</ClockText>
              </dd>
            </div>
          </dl>
          {item.gpu_count !== 0 && item.low_use?.state !== 'low' && (
            <p className="panel-note">
              {item.low_use?.state === 'busy' ? (
                t('lowUse.busy', { threshold: ctx.data.low_use_settings?.threshold ?? 10 })
              ) : (
                <>
                  {t('lowUse.unknown')}
                  {' · '}
                  {t(`lowUse.${item.low_use?.reason ?? 'no_reading'}`, {
                    minutes: ctx.data.low_use_settings?.window_minutes ?? 60,
                  })}
                </>
              )}
            </p>
          )}
          {item.low_use?.origin === 'provider' && item.low_use.state !== 'low' && (
            <p className="panel-note">{t('lowUse.provider')}</p>
          )}
          {command && (
            <p className="panel-note">
              {remote
                ? t('instance.note.remote', { server: ctx.serverName })
                : t('instance.note.local')}
            </p>
          )}
          <p className="panel-note">{t('instance.note.scope')}</p>
          {/* Above, a rented machine that runs has its console already. */}
          {!rented && item.console_url?.startsWith('https://') && (
            <a className="link" href={item.console_url} target="_blank" rel="noreferrer">
              {t('lowUse.console')}
            </a>
          )}
        </details>
      </div>
      {/* The check, then edit, remove and snooze in "⋯". */}
      <div className="drawer-actions">
        <button
          // The next step where there was never a check, or a hand-entered machine failed one.
          className={
            ((item.ssh_status === 'unverified' && !off) || (failed && item.manual)) && !unchecked
              ? 'button primary'
              : 'button'
          }
          disabled={busy || !!unchecked}
          onClick={() => void onProbe()}
        >
          {remote ? t('instance.probeRemote', { server: ctx.serverName }) : t('instance.probe')}
        </button>
        {/* As on a connection: a wrong address or key is put right in the form. */}
        {item.manual && !ctx.readOnly && (
          <button className="button" disabled={demo} onClick={onEdit}>
            {t('common.edit')}
          </button>
        )}
        {unchecked && <span className="meta">{t(unchecked)}</span>}
        {!ctx.readOnly && (item.manual || snooze.length > 0) && (
          <MenuButton
            className="icon-button"
            aria-label={t('drawer.more')}
            items={[
              ...(item.manual
                ? [
                    {
                      id: 'remove',
                      label: t('instance.remove'),
                      disabled: demo || busy,
                      action: async () => {
                        const price =
                          !!item.hourly_cost &&
                          t('machine.anHour', {
                            price: money(item.hourly_cost, item.currency),
                          });
                        if (
                          await confirm(
                            t('instance.deleteConfirm', { name: item.name }),
                            t('instance.remove'),
                            undefined,
                            {
                              detail: price
                                ? // Only of one that was seen to run is it said that it runs on.
                                  t(
                                    life === 'held'
                                      ? 'instance.removePaid'
                                      : 'instance.removeMayRun',
                                    { price },
                                  )
                                : t('instance.removeFree'),
                              danger: true,
                            },
                          )
                        )
                          void onDelete();
                      },
                    },
                  ]
                : []),
              ...snooze,
            ]}
          >
            <Ellipsis size={16} />
          </MenuButton>
        )}
      </div>
    </>
  );
}

/** "Running for 3 d 4 h · RunPod", with the age of what is no longer collected. */
function MachineState({ item, source }: { item: Instance; source?: Source }) {
  useClock();
  const run = runningHours(item, source);
  const running = instanceLifecycle(item.state) === 'held';
  const stale = !!source && !sourceHasData(source, 'instances');
  return (
    <p className="meta">
      {running && `${run ? ranFor(run) : t('status.running')} · `}
      {item.platform}
      {/* Where the machine is not known to run, the figure below says it. */}
      {readingOff(item) && (running || item.ssh_status === 'error') && ` · ${stateName('off')}`}
      {stale && <span className="amber-text"> · {relativeTime(item.observed_at)}</span>}
    </p>
  );
}

/**
 * What the panel is opened for: money going to nothing, then what this run has cost, then how
 * busy the reader's own machine is.
 */
function MachineAnswer({ item, source }: { item: Instance; source?: Source }) {
  useClock();
  const life = instanceLifecycle(item.state);
  // Nothing an hour is no money to watch: such a machine leads with what it does.
  const price = runningPrice(item) || null;
  const cost = costThisRun(item, source) || null;
  const provider = !item.manual && !!source && source.driver !== 'ssh';
  const hourly = (value: number) => t('machine.anHour', { price: money(value, item.currency) });
  const still = price != null && t('machine.stillPerHour', { price: money(price, item.currency) });
  const soFar =
    cost != null &&
    t('machine.soFar', { cost: t('money.about', { amount: roughMoney(cost, item.currency) }) });
  const whenStopped =
    !!item.hourly_cost &&
    t('cloud.priceWhenRunning', { price: money(item.hourly_cost, item.currency) });
  let figure: string;
  let rest: (string | false | null)[] = [];
  let tone = '';
  if (life === 'not_held') [figure, rest] = [statusLabel(item.state), [whenStopped]];
  else if (life !== 'held') {
    figure = readingOff(item)
      ? stateName('off')
      : item.last_probe_attempt
        ? t('machine.stateUnknown')
        : stateName('unread');
    rest = [whenStopped];
  } else if (item.low_use?.state === 'low') {
    figure = t('cloud.idleFor', { duration: lowUseDuration(item.low_use.covered_minutes) });
    tone = price != null || provider ? ' pane-answer amber' : '';
    rest = [still];
  } else if (soFar) {
    figure = soFar;
    rest = [hourly(price!), t('machine.notABill')];
  } else if (price != null) figure = hourly(price);
  else if (provider) figure = t('usage.noPrice');
  else if (item.gpu_utilization != null)
    figure = t('cloud.busy', { value: Math.round(item.gpu_utilization) });
  else if (instanceAllocation(item) != null && item.gpu_count)
    figure = t('cloud.gpusInUse', { used: instanceAllocation(item)!, count: item.gpu_count });
  else figure = t('machine.useUnknown');
  const more = [...rest, item.price_origin === 'user' && t('usage.yourPrice')].filter(Boolean);
  if (item.ssh_status === 'error') {
    // The failed check is the news; money that goes on meanwhile follows it. What is not known,
    // the check has already said.
    const meanwhile = still
      ? [still, soFar, soFar && t('machine.notABill')].filter(Boolean)
      : item.low_use?.state === 'low' || (provider && life === 'held')
        ? [figure]
        : // Whether it runs is not known; its price is.
          whenStopped
          ? [whenStopped]
          : [];
    return meanwhile.length ? <p className="machine-answer">{joined(meanwhile)}</p> : null;
  }
  return (
    <>
      <p className={`figure machine-answer${tone}`}>{figure}</p>
      {more.length > 0 && <p>{joined(more)}</p>}
      {idleButHeld(item) && <p>{t('machine.held.check')}</p>}
    </>
  );
}

function gpuMemory(value: number | null) {
  return value == null ? t('status.unknown') : `${Math.round((value / 1024) * 10) / 10} GiB`;
}

function gpuOwners(gpu: GpuRow) {
  const owners = new Map<string | null, { count: number; memory: number | null }>();
  for (const process of gpu.processes ?? []) {
    const owner = owners.get(process.user) ?? { count: 0, memory: 0 };
    owner.count += 1;
    owner.memory =
      owner.memory == null || process.memory_mb == null ? null : owner.memory + process.memory_mb;
    owners.set(process.user, owner);
  }
  const labels = [...owners]
    .sort(([, a], [, b]) => (b.memory ?? -1) - (a.memory ?? -1) || b.count - a.count)
    .slice(0, 2)
    .map(([user, owner]) =>
      t('gpu.owner', {
        user: user ?? t('gpu.unknownUser'),
        count: owner.count,
        memory: gpuMemory(owner.memory),
      }),
    );
  if (owners.size > 2) labels.push(t('gpu.moreOwners', { count: owners.size - 2 }));
  if (gpu.processes_omitted) labels.push(t('gpu.omitted', { count: gpu.processes_omitted }));
  return labels.join(' · ');
}

function GpuDetails({ item }: { item: Instance }) {
  if (!item.gpus?.length) return null;
  return (
    <section className="drawer-section gpu-details">
      <h3>{t('gpu.title')}</h3>
      <p className="panel-note" title={dateTime(item.gpus_observed_at)}>
        <ClockText>
          {() =>
            item.gpus_observed_at
              ? t('gpu.sampled', { time: relativeTime(item.gpus_observed_at) })
              : t('gpu.sampleUnknown')
          }
        </ClockText>
      </p>
      <ul className="gpu-list">
        {item.gpus.map((gpu, index) => {
          const owners = gpuOwners(gpu);
          const used = gpu.memory_used_mb;
          const total = gpu.memory_total_mb;
          return (
            <li key={index}>
              <p>
                <strong>
                  {gpu.index ?? '?'} · {gpu.name ?? t('status.unknown')}
                </strong>{' '}
                <span className="tag">
                  {t(
                    gpu.in_use == null
                      ? 'status.unknown'
                      : !gpu.in_use
                        ? 'gpu.free'
                        : gpu.processes?.length === 0
                          ? 'gpu.busyHidden'
                          : 'gpu.busy',
                  )}
                </span>
              </p>
              <dl className="drawer-metrics gpu-bars">
                <div>
                  <dt>{t('gpu.utilization')}</dt>
                  <dd>
                    <Meter value={gpu.utilization} />
                  </dd>
                </div>
                <div>
                  <dt>{t('gpu.memoryLabel')}</dt>
                  <dd>
                    <Meter
                      value={used != null && total ? (used / total) * 100 : null}
                      text={t('gpu.memory', { used: gpuMemory(used), total: gpuMemory(total) })}
                    />
                  </dd>
                </div>
              </dl>
              {owners && <span className="sub">{owners}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
