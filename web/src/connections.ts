import type { CollectionNode, Instance, Source } from './types';

type Endpoint = Pick<Instance, 'host' | 'port' | 'username' | 'ssh_alias'> &
  Partial<Pick<Instance, 'existing_alias'>>;

/** The jump host's SSH alias when a source is reached through a jump route. */
export function routeJump(
  source: Pick<Source, 'node'> | undefined,
  nodes: Pick<CollectionNode, 'id' | 'mode' | 'ssh_alias'>[] | undefined,
): string | null {
  const node = source?.node ? nodes?.find((item) => item.id === source.node) : undefined;
  return node?.mode === 'jump' && node.ssh_alias ? node.ssh_alias : null;
}

/** A value a shell takes as it is; anything else is quoted, keeping a leading "~/" working. */
export function shellWord(value: string): string {
  if (value.startsWith('~/')) return `~/${shellWord(value.slice(2))}`;
  return /^[\w.@:/+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/** A command for this computer; `jump` adds the route's hop, as ssh -J does, `key` a key file. */
export function directSSHCommand(
  endpoint: Endpoint,
  jump?: string | null,
  key?: string | null,
): string | null {
  const ssh = jump ? `ssh -J ${shellWord(jump)}` : 'ssh';
  // The alias is defined in the user's own SSH config, on this computer.
  if (endpoint.existing_alias && endpoint.ssh_alias)
    return `${ssh} ${shellWord(endpoint.ssh_alias)}`;
  if (
    !endpoint.host ||
    !Number.isInteger(endpoint.port) ||
    !endpoint.port ||
    endpoint.port < 1 ||
    endpoint.port > 65535
  )
    return null;
  // Without a login name, SSH takes the one its configuration has.
  const login = endpoint.username ? ` -l ${shellWord(endpoint.username)}` : '';
  const identity = key ? ` -i ${shellWord(key)}` : '';
  return `${ssh}${identity} -p ${endpoint.port}${login} -- ${shellWord(endpoint.host)}`;
}

/** The same way in, for copying one file to the login's home folder. */
export function directSCPCommand(
  file: string,
  endpoint: Endpoint,
  jump?: string | null,
  key?: string | null,
): string | null {
  // The same endpoints can be reached; only the options have other names.
  if (!directSSHCommand(endpoint, jump, key)) return null;
  const scp = jump ? `scp -J ${shellWord(jump)}` : 'scp';
  if (endpoint.existing_alias && endpoint.ssh_alias)
    return `${scp} ${file} ${shellWord(`${endpoint.ssh_alias}:`)}`;
  const host = endpoint.host!.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  const login = endpoint.username ? `${endpoint.username}@` : '';
  const identity = key ? ` -i ${shellWord(key)}` : '';
  return `${scp}${identity} -P ${endpoint.port} ${file} ${shellWord(`${login}${host}:`)}`;
}

export function clientSSHConfig(endpoints: Endpoint[]): string {
  return endpoints
    .filter(
      (endpoint) =>
        endpoint.host &&
        /^[a-zA-Z0-9][a-zA-Z0-9.:-]*$/.test(endpoint.host) &&
        /^([a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.test(endpoint.username) &&
        /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(endpoint.ssh_alias) &&
        Number.isInteger(endpoint.port) &&
        endpoint.port! > 0 &&
        endpoint.port! <= 65535,
    )
    .map((endpoint) =>
      endpoint.existing_alias
        ? `# Uses existing SSH configuration: ${endpoint.ssh_alias}\n`
        : [
            `Host ${endpoint.ssh_alias}`,
            `    HostName ${endpoint.host}`,
            `    Port ${endpoint.port}`,
            ...(endpoint.username ? [`    User ${endpoint.username}`] : []),
            '    StrictHostKeyChecking yes',
            '',
          ].join('\n'),
    )
    .join('\n');
}
