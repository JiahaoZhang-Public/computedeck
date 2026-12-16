import { formatMessage, hasKey, t, type Message, type MessageKey } from './i18n';
import type { CollectionNode, Source } from './types';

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
function login({ source, node }: Failed) {
  if (!WORD.test(source.ssh_alias) || (source.node && !node)) return undefined;
  if (!node) return `ssh ${source.ssh_alias}`;
  if (!WORD.test(node.ssh_alias)) return undefined;
  return node.mode === 'jump'
    ? `ssh -J ${node.ssh_alias} ${source.ssh_alias}`
    : `ssh -t ${node.ssh_alias} ssh ${source.ssh_alias}`;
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

const edit = say('help.edit', 'edit');
const keyRefused: Rule = (failed) =>
  failed.source.credential
    ? { text: t('help.keyRefused', { reference: failed.source.credential }) }
    : edit(failed);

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
  ssh_failed: ssh('help.ssh'),
  ssh_authentication: ssh('help.ssh'),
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
  credential_unavailable: credential,
  credential_file_open: credential,
  credential_malformed: say('help.credential.clean'),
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
  request_failed: say('help.network'),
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
  const place = step?.command?.startsWith('ssh ') ? server : (collector(node)?.name ?? server);
  if (step?.command && place) step.text += ` ${t('help.onMachine', { machine: place })}`;
  return { line: formatMessage({ ...error, detail: null }), detail: error.detail ?? '', step };
}
