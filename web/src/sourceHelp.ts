import { formatMessage, hasKey, t, type Message, type MessageKey } from './i18n';
import { instanceLifecycle } from './domain';
import { duration, money } from './format';
import { sourceLabel, type Group } from './groups';
import type { ConfirmMore } from './layers/ConfirmDialog';
import { KEPT } from './secrets';
import { sshTarget } from './sshAddress';
import { sshKeyRefused } from './standing';
import type { CollectionNode, Instance, Source } from './types';

/** What to do about a failing source: one sentence, with a command to copy or a place to go. */
export type NextStep = {
  text: string;
  command?: string;
  /** Where the fix lives: this source's form, the routes on Sources, or the Toolbox. */
  link?: 'edit' | 'sources' | 'toolbox';
};
type Failed = { source: Source; error: Message; node?: CollectionNode };
type Rule = (failed: Failed) => NextStep | null;

// Values that go into a suggested command are plain words; anything else gets no command.
const WORD = /^[\w.@+-]+$/;
const PATH = /^(~\/|\/)[\w./@+-]+$/;

const say =
  (key: MessageKey, link?: NextStep['link']): Rule =>
  () => ({ text: t(key), link });

/** A source collected on another machine uses that machine's keys, tools and credentials. */
const collector = (node?: CollectionNode) => (node && node.mode !== 'jump' ? node : undefined);

/** The login the collector makes, for a terminal where a prompt can be answered. */
export function login({ source, node }: Pick<Failed, 'source' | 'node'>) {
  const target = sshTarget(source);
  if (!WORD.test(target) || (source.node && !node)) return undefined;
  if (!node) return `ssh ${target}`;
  if (!WORD.test(node.ssh_alias)) return undefined;
  return node.mode === 'jump'
    ? `ssh -J ${node.ssh_alias} ${target}`
    : `ssh -t ${node.ssh_alias} ssh ${target}`;
}
const ssh =
  (key: MessageKey): Rule =>
  (failed) => {
    const command = login(failed);
    return command ? { text: t(key), command } : null;
  };
/** The same for the route's own machine, when it is the hop that failed. */
const route =
  (key: MessageKey): Rule =>
  ({ node }) =>
    node && WORD.test(node.ssh_alias) ? { text: t(key), command: `ssh ${node.ssh_alias}` } : null;

/** What OpenSSH says when a server takes nothing but keys: `ssh-copy-id` has no way in there. */
export const KEYS_ONLY =
  /permission denied \((?!.*(?:password|keyboard-interactive))[^)]*publickey/i;
/** Shows the public key that such a server's administrator has to be sent. */
export const SHOW_KEY = 'cat ~/.ssh/*.pub';

/**
 * A refused key. One that worked before is worth one login by hand: the key may only be missing
 * from the agent. Otherwise the other side has to be given it.
 */
const refusedKey: Rule = (failed) => {
  const { source, node, error } = failed;
  if (!sshKeyRefused(error)) return ssh('help.ssh')(failed);
  const command = login(failed);
  if (source.last_success) return command ? { text: t('help.keyStopped'), command } : null;
  if (KEYS_ONLY.test(String(error.detail))) return { text: t('help.sendKey'), command: SHOW_KEY };
  if (!command) return null;
  // The same hops as the login, with the copy in place of the last one.
  const target = sshTarget(source);
  return {
    text: t('help.copyKey'),
    command: !node
      ? `ssh-copy-id ${target}`
      : node.mode === 'jump'
        ? `ssh-copy-id -o ProxyJump=${node.ssh_alias} ${target}`
        : `ssh -t ${node.ssh_alias} ssh-copy-id ${target}`,
  };
};

const edit = say('help.edit', 'edit');
/** A key that ComputeDeck stored is replaced in the settings; its entry's name says nothing. */
const replaced =
  (elsewhere: Rule): Rule =>
  (failed) =>
    failed.source.credential.startsWith(KEPT) && !collector(failed.node)
      ? { text: t('help.replaceKey'), link: 'edit' }
      : elsewhere(failed);
const keyRefused = replaced((failed) =>
  failed.source.credential
    ? { text: t('help.keyRefused', { reference: failed.source.credential }) }
    : edit(failed),
);

const credential: Rule = ({ source, error, node }) => {
  const reference = typeof error.reference === 'string' ? error.reference : source.credential;
  const colon = reference.indexOf(':');
  const [scheme, name] = [reference.slice(0, colon), reference.slice(colon + 1)];
  const remote = collector(node);
  if (remote) return { text: t('help.credential.node', { node: remote.name }) };
  if (scheme === 'env' && WORD.test(name)) return { text: t('help.credential.env', { name }) };
  if (scheme === 'keychain' && /^[\w.-]+\/[\w.@-]+$/.test(name))
    return {
      text: t('help.credential.keychain'),
      command: `keyring set ${name.replace('/', ' ')}`,
    };
  if (scheme === 'file' && PATH.test(name))
    return { text: t('help.credential.file'), command: `chmod 600 ${name}` };
  return null;
};

/**
 * The decision for every failure the service can report on a source. `null` is a decision too:
 * the message says all there is, or only Test connection can tell what to change. A code that
 * is not listed (a plugin's own) gets no next step.
 */
export const NEXT_STEPS: Record<string, Rule | null> = {
  // SSH: repeat the login by hand. The collector never answers a prompt.
  ssh_failed: refusedKey,
  ssh_authentication: refusedKey,
  ssh_host_key: ssh('help.ssh'),
  ssh_refused: ssh('help.ssh'),
  ssh_closed: ssh('help.ssh'),
  ssh_timeout: ssh('help.sshNetwork'),
  ssh_network: ssh('help.sshNetwork'),
  // Routes: the hop itself, then what runs on it.
  route_unreachable: route('help.ssh'),
  node_unreachable: route('help.ssh'),
  node_timeout: route('help.sshNetwork'),
  node_command_missing: say('help.route', 'sources'),
  node_command_invalid: say('help.route', 'sources'),
  node_protocol: say('help.upgrade'),
  node_not_found: edit,
  node_bad_response: null,
  node_bad_request: null,
  // Credentials: the reference says where the key belongs.
  credential_unavailable: replaced(credential),
  credential_file_open: credential,
  credential_malformed: replaced(say('help.credential.clean')),
  credential_rejected: keyRefused,
  credential_required: edit,
  invalid_credential_reference: edit,
  keychain_unavailable: say('help.keychainOff', 'edit'),
  credential_scheme_off: say('help.toolbox', 'toolbox'),
  // Provider APIs.
  http_status: (failed) => {
    const status = Number(failed.error.status);
    if (status === 401 || status === 403) return keyRefused(failed);
    if (status === 429) return { text: t('help.rateLimited') };
    return status >= 500 ? { text: t('help.providerDown') } : null;
  },
  request_failed: say('help.noAnswer'),
  provider_refused: null,
  listing_truncated: null,
  // Command-line tools the collector runs.
  aws_cli_unavailable: say('help.install'),
  aws_cli_failed: ({ source }) => {
    const { profile = '', region = '' } = source.options ?? {};
    if ((profile && !WORD.test(profile)) || !WORD.test(region)) return null;
    return {
      text: t('help.aws'),
      command: `aws sts get-caller-identity --region ${region}${profile && ` --profile ${profile}`}`,
    };
  },
  kubectl_not_found: say('help.install'),
  kubectl_unauthorized: say('help.kubeLogin'),
  kubectl_forbidden: say('help.kubeAccess'),
  kubectl_unreachable: say('help.network'),
  kubectl_timeout: say('help.network'),
  kubectl_failed: null,
  // Settings of the source itself.
  cluster_connection_required: edit,
  ssh_alias_required: edit,
  invalid_ssh_alias: edit,
  invalid_endpoint: edit,
  option_required: edit,
  invalid_option: edit,
  namespace_required: edit,
  invalid_namespace: edit,
  invalid_kube_context: edit,
  kube_context_not_found: edit,
  unknown_driver: say('help.toolbox', 'toolbox'),
  // The message is the whole story: it is retried, or the previous data was kept.
  collection_failed: null,
  collection_interrupted: null,
  timeout: null,
  unexpected_output: null,
  // Reported as warnings beside the data that was collected, never as the source's failure.
  history_unavailable: null,
  node_version: null,
};

/**
 * A source's failure for display: the translated line, the remote text behind it and the next
 * step. `line` is empty for a code without a translation, which is shown as the service sent it.
 * `server` names the service's machine when the page is open on another one.
 */
export function sourceFailure(
  source: Source,
  nodes: CollectionNode[] = [],
  server?: string,
): { line: string; detail: string; step: NextStep | null } | null {
  const error = source.error;
  if (!error) return null;
  if (typeof error === 'string' || !hasKey(`msg.${error.code}`))
    return { line: '', detail: formatMessage(error), step: null };
  const node = nodes.find((item) => item.id === source.node);
  const rule = Object.hasOwn(NEXT_STEPS, error.code) ? NEXT_STEPS[error.code] : null;
  const step = rule?.({ source, error, node }) ?? null;
  // A command is run where the collector runs it: never assume that is the reader's machine.
  const place = /^ssh[ -]/.test(step?.command ?? '') ? server : (collector(node)?.name ?? server);
  if (step?.command && place) step.text += ` ${t('help.onMachine', { machine: place })}`;
  // The name of an entry that ComputeDeck made in the keychain says nothing to a reader.
  const lost = error.code === 'credential_unavailable' && String(error.reference).startsWith(KEPT);
  const line = lost ? t('msg.secret_lost') : formatMessage({ ...error, detail: null });
  const detail = String(error.detail ?? '');
  return {
    line,
    // Left out where the message leaves it out.
    detail: detail && formatMessage(error) !== line ? detail : '',
    step,
  };
}

/** The SSH and provider failures that have their own words. */
const CAUSES: Record<string, MessageKey> = {
  ssh_host_key: 'source.cause.hostKey',
  ssh_refused: 'source.cause.refused',
  ssh_closed: 'source.cause.closed',
  ssh_timeout: 'source.cause.timeout',
  ssh_network: 'source.cause.network',
  ssh_failed: 'source.cause.ssh',
  credential_unavailable: 'source.cause.noKey',
  credential_malformed: 'source.cause.badKey',
  credential_rejected: 'source.cause.apiKey',
  request_failed: 'source.cause.noAnswer',
};

export function causeKey(error: Message): MessageKey | undefined {
  if (sshKeyRefused(error)) return 'source.cause.key';
  if (error.code === 'http_status') {
    const status = Number(error.status);
    if (status === 401 || status === 403) return 'source.cause.apiKey';
    if (status === 429) return 'source.cause.limit';
    return status >= 500 ? 'source.cause.down' : undefined;
  }
  return CAUSES[error.code];
}

/** The reader's own API key is what is wrong: nobody else is asked about it. */
export const ownKey = (error: Message) =>
  error.code.startsWith('credential_') || causeKey(error) === 'source.cause.apiKey';

/** Why SSH does not get into a machine: "sd-inference refused your key". */
export function shutText(name: string, error: Instance['ssh_error']) {
  const key = error && typeof error !== 'string' ? causeKey(error) : undefined;
  return t(key ?? 'source.cause.ssh', { name });
}

/**
 * What to do about a hand-entered machine that SSH cannot get into: a connection's next steps,
 * with the command that reaches this machine.
 */
export function machineStep(
  { ssh_error: error, observed_at }: Instance,
  command: string | null,
): NextStep | null {
  if (!command || !error || typeof error === 'string' || !error.code.startsWith('ssh_'))
    return null;
  const key = causeKey(error);
  if (key === 'source.cause.key') {
    if (observed_at) return { text: t('help.keyStopped'), command };
    if (KEYS_ONLY.test(String(error.detail))) return { text: t('help.sendKey'), command: SHOW_KEY };
    // Options that end in "--" are not ssh-copy-id's.
    if (!command.includes(' -- '))
      return { text: t('help.copyKey'), command: command.replace(/^ssh /, 'ssh-copy-id ') };
  }
  const silent = key === 'source.cause.timeout' || key === 'source.cause.network';
  return { text: t(silent ? 'help.sshNetwork' : 'help.ssh'), command };
}

/** What a machine nobody gets into goes on costing. */
export function stillCosts({ hourly_cost: cost, currency, state }: Instance) {
  return cost && currency && instanceLifecycle(state) === 'held'
    ? t('overview.need.costs', { price: money(cost, currency) })
    : null;
}

/**
 * What removing a connection does, under the question. Where ComputeDeck stored its key on this
 * service and no other connection uses it, the key may go too; a key that stays is named.
 */
export function removalMore(
  source: Source,
  sources: Source[],
  nodes: CollectionNode[],
  change: (deleteKey: boolean) => void,
): ConfirmMore {
  const { id, kind, driver, credential, node } = source;
  if (kind === 'cluster') return { detail: t('source.deleteDetail') };
  if (driver === 'ssh') return { detail: t('source.deleteDetail.machine') };
  if (!credential.startsWith('keychain:')) return { detail: t('source.deleteDetail.account') };
  const [service, account] = credential.slice('keychain:'.length).split('/');
  const detail = t('source.deleteDetail.key', { service, account });
  // A collection machine keeps its own keychain.
  const own =
    credential.startsWith(KEPT) &&
    (!node || nodes.find((item) => item.id === node)?.mode === 'jump') &&
    sources.every((other) => other.id === id || other.credential !== credential);
  if (!own) return { detail };
  const label = t('source.deleteKey');
  return { detail, option: { label, detail: t('source.deleteDetail.keyToo'), change } };
}

/** "Cluster C", with the login only where a cluster has several; a cloud account by its name. */
export function connectionName(source: Source, groups: Group[]): string {
  const group = groups.find((item) => item.key === source.cluster_id);
  if (!group || group.kind !== 'cluster') return source.name;
  return group.sources.length > 1 ? sourceLabel(groups, source) : group.label;
}

/** Why a connection needs a look, as one sentence that names it: "Cluster C refused your key". */
export function causeText(
  source: Source,
  name: string,
  nodes: CollectionNode[] = [],
  now = Date.now(),
): string {
  const { error } = source;
  if (!error) {
    if (source.stale && source.last_success)
      return t('source.cause.stale', {
        name,
        age: duration((now - Date.parse(source.last_success)) / 1000),
      });
    return source.status === 'error'
      ? t('msg.attention_source_failed', { name })
      : t('msg.attention_partial_data', { name });
  }
  if (typeof error !== 'string') {
    const route = nodes.find((node) => node.id === source.node);
    if (route && /^(route|node)_/.test(error.code))
      return t('source.cause.route', { name, route: route.name });
    const key = causeKey(error);
    // "Cluster D · carol refused your key" would read as if carol did.
    if (key === 'source.cause.key' && source.username && name !== source.name)
      return t('source.cause.keyOf', { name: source.name, user: source.username });
    if (key) return t(key, { name });
  }
  return t('msg.attention_source_failed', { name });
}
