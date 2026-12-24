import type { Instance } from '../types';
import { t } from '../i18n';

export const RECENT_MS = 12 * 60 * 1000;

export function recentlyReachable(item: Instance) {
  if (item.ssh_status !== 'reachable' || !item.last_probe_attempt) return false;
  const age = Date.now() - new Date(item.last_probe_attempt).getTime();
  return age >= -RECENT_MS && Math.max(0, age) < RECENT_MS;
}

/**
 * Where a typed word stands in a text, both lower case; -1 where it does not. A word that begins
 * with a digit begins a number there: not inside a longer one (48211), and not after a lone
 * letter, which makes one name with it (H100, v2). Leading zeros are passed over (gpu-07).
 */
export function findWord(text: string, word: string, from = 0) {
  if (!/^\d/.test(word)) return text.indexOf(word, from);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const number = new RegExp(`(?<!\\d|(?<![a-z])[a-z])0*(${escaped})`, 'g');
  number.lastIndex = from;
  const found = number.exec(text);
  return found ? found.index + found[0].length - word.length : -1;
}

/** Every word that was typed is somewhere in the fields. */
export function matches(query: string, ...fields: (string | null | undefined | false)[]) {
  const text = fields.filter(Boolean).join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** "this computer" or the remote server's name, for sentences about where things run. */
export function where(ctx: { remote: boolean; serverName: string }) {
  return ctx.remote ? ctx.serverName : t('where.local');
}
