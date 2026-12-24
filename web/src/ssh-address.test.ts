import { describe, expect, it } from 'vitest';
import { addHostCommand, sshAddress } from './sshAddress';

describe('a login typed where a Host name belongs', () => {
  it.each([
    [
      'alice@login.lab.example.org',
      'lab',
      'alice',
      'Host lab\n  HostName login.lab.example.org\n  User alice',
    ],
    [
      'ssh -p 2222 alice@192.0.2.7',
      'cluster',
      'alice',
      'Host cluster\n  HostName 192.0.2.7\n  User alice\n  Port 2222',
    ],
    ['orion.example.org', 'orion', '', 'Host orion\n  HostName orion.example.org'],
    ['me@orion', 'orion', 'me', 'Host orion\n  HostName orion\n  User me'],
    [
      'ssh -J alice@gate.example.org:2200,inner alice@login.lab.example.org',
      'lab',
      'alice',
      'Host lab\n  HostName login.lab.example.org\n  User alice\n  ProxyJump alice@gate.example.org:2200,inner',
    ],
    [
      'ssh -AX -i ~/Downloads/lab.pem -p2222 -l alice 192.0.2.7',
      'cluster',
      'alice',
      'Host cluster\n  HostName 192.0.2.7\n  User alice\n  Port 2222\n  IdentityFile ~/Downloads/lab.pem',
    ],
    [
      '$ ssh -N -L 8888:localhost:8888 -R9000:localhost:9000 alice@login.lab.example.org',
      'lab',
      'alice',
      'Host lab\n  HostName login.lab.example.org\n  User alice',
    ],
    ['orion -J gate', 'orion', '', 'Host orion\n  HostName orion\n  ProxyJump gate'],
  ])('%s becomes the entry for %s', (text, alias, user, config) => {
    expect(sshAddress(text)).toMatchObject({ alias, user, config });
  });

  it('gives a name SSH does not know yet', () => {
    const entry = sshAddress('alice@login.lab.example.org', ['lab', 'lab-2'])!;
    expect(entry.alias).toBe('lab-3');
    expect(entry.config).toContain('Host lab-3\n');
  });

  it('writes the entry with one command', () => {
    expect(addHostCommand(sshAddress('me@orion')!)).toBe(
      "(umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/config) <<'END'\n\nHost orion\n  HostName orion\n  User me\nEND",
    );
  });

  it.each([
    '',
    'cluster-a',
    'alice@',
    '-oProxyCommand=x@host',
    'alice@host -J',
    // Each would be a line SSH stops at, for every host of the file.
    'alice@login..example.org',
    'alice@login.-example.org',
    'alice@host -J gate,',
    'alice@host -J $(gate)',
    'alice@host -i key.pem',
    'alice@host squeue',
    'a;b@host',
    'ssh -p 99999 alice@host',
    'ssh -p 0 alice@host',
    'alice@host.example.org:65536',
  ])('leaves %o alone', (text) => {
    expect(sshAddress(text)).toBeNull();
  });

  it('needs an entry only for what the login’s own fields cannot hold', () => {
    expect(sshAddress('alice@login.example.org')!.needsEntry).toBe(false);
    for (const option of ['-p 2222', '-J gate', '-i ~/.ssh/lab'])
      expect(sshAddress(`ssh ${option} alice@login.example.org`)!.needsEntry, option).toBe(true);
  });
});
