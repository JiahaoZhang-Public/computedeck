import type { Source } from './types';

/** A login as people are given it, turned into the `Host` entry that SSH and ComputeDeck share. */
export interface SshAddress {
  alias: string;
  host: string;
  /** '' where the login names none. */
  user: string;
  port: string;
  /** It names what a login's own fields cannot hold, so it needs an entry with a name. */
  needsEntry: boolean;
  config: string;
}

const USER = /^[\w.-]+$/;
const HOST = /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/;
/** One machine to pass through, or several with commas between them. */
const JUMP = /^(?:(?:[\w.-]+@)?[a-zA-Z0-9][a-zA-Z0-9.-]*(?::\d{1,5})?(?:,(?!$)|$))+$/;
/** The whole path of a key file: SSH reads a shorter one from wherever it is started. */
const KEY_FILE = /^(?:~|\/)[\w./@+=-]*$/;
/** What the options that people are given become in the entry. */
const OPTIONS = {
  '-p': ['Port', /^\d{1,5}$/],
  '-J': ['ProxyJump', JUMP],
  '-i': ['IdentityFile', KEY_FILE],
  '-l': ['User', USER],
} as const;
/** First labels that say what the machine does, not whose it is. */
const ROLE = /^(login|ssh|hpc|head|gw|gateway|www)\d*$/i;

/** What was typed or pasted, without the prompt before it and the command's own "ssh". */
export const typedLogin = (text: string) =>
  text
    .trim()
    .replace(/^\$\s*/, '')
    .replace(/^ssh\s+/, '');

/**
 * `alice@login.lab.example.org`, `ssh -p 2222 -J alice@gateway… alice@…`, or a full host name,
 * with the options before or after it. Null for anything else, a plain alias included: that is
 * already what the field asks for. `taken` are the names SSH knows: a second Host of the same
 * name would never be read.
 */
export function sshAddress(text: string, taken: string[] = []): SshAddress | null {
  const words = typedLogin(text).split(/\s+/);
  const given: Partial<Record<(typeof OPTIONS)[keyof typeof OPTIONS][0], string>> = {};
  const names: string[] = [];
  while (words.length) {
    const word = words.shift()!;
    if (!word.startsWith('-')) {
      names.push(word);
      continue;
    }
    // Forwarding, compression and the like change nothing about how to get in.
    if (/^-[ACNTXYfqtv]+$/.test(word)) continue;
    if (/^-[LRD]/.test(word)) {
      if (word.length === 2) words.shift();
      continue;
    }
    const option = OPTIONS[word.slice(0, 2) as keyof typeof OPTIONS];
    // "-p2222" is "-p 2222".
    const value = word.slice(2) || words.shift() || '';
    if (!option || !option[1].test(value)) return null;
    given[option[0]] = value;
  }
  if (names.length !== 1) return null;
  // "alice@login.example.org:2222" and "ssh://…" are ways to write the same.
  const [, login, colonPort = ''] = /^(?:ssh:\/\/)?(.*?)(?::(\d{1,5}))?\/?$/.exec(names[0])!;
  const at = login.lastIndexOf('@');
  const user = at < 0 ? (given.User ?? '') : login.slice(0, at);
  const host = login.slice(at + 1);
  const port = given.Port ?? colonPort;
  const more = !!(given.ProxyJump || given.IdentityFile);
  if (!HOST.test(host) || (at >= 0 && !USER.test(user))) return null;
  // Every part becomes a name in a file that one bad line makes useless: "login..org", "x.-y".
  if (/\.\.|\.-/.test(host)) return null;
  if (port && !(+port >= 1 && +port <= 65535)) return null;
  // One word is a name that SSH knows, unless what is said with it shows that it does not.
  if (at < 0 && !host.includes('.') && !more && !port) return null;
  const labels = host.split('.');
  const numeric = labels.every((label) => /^\d+$/.test(label));
  const name = numeric
    ? 'cluster'
    : labels.length > 2 && ROLE.test(labels[0])
      ? labels[1]
      : labels[0];
  let alias = name;
  for (let next = 2; taken.includes(alias); next++) alias = `${name}-${next}`;
  return {
    alias,
    host,
    user,
    port,
    needsEntry: more || !!port,
    config: [
      `Host ${alias}`,
      `  HostName ${host}`,
      user && `  User ${user}`,
      port && `  Port ${port}`,
      given.IdentityFile && `  IdentityFile ${given.IdentityFile}`,
      given.ProxyJump && `  ProxyJump ${given.ProxyJump}`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/**
 * Adds the entry at the end of the SSH configuration: nothing to open, nothing to edit. SSH
 * refuses a file that others may write to, which a new one is on many Linux systems.
 */
export const addHostCommand = ({ config }: SshAddress) =>
  `(umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/config) <<'END'\n\n${config}\nEND`;

/** The kinds whose user name is the one that logs in; Kubernetes keeps a namespace there. */
const LOGS_IN = ['slurm', 'pbs', 'lsf', 'ssh'];

/**
 * What follows `ssh` for a login, as ComputeDeck itself logs in: a `Host` entry may name another
 * user or none, and one entry may serve two logins.
 */
export const sshTarget = ({
  ssh_alias,
  username,
  driver,
}: Pick<Source, 'ssh_alias' | 'username' | 'driver'>) =>
  username && ssh_alias && LOGS_IN.includes(driver) ? `${username}@${ssh_alias}` : ssh_alias;
