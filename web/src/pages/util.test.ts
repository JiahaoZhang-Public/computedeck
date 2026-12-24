import { afterEach, expect, it, vi } from 'vitest';
import { serverDemo } from '../test-server';
import { findWord, recentlyReachable, RECENT_MS } from './util';

afterEach(() => vi.useRealTimers());

it('uses the SSH check time rather than fresh provider listings', () => {
  vi.useFakeTimers();
  const now = Date.now();
  const item = {
    ...serverDemo().instances[0],
    ssh_status: 'reachable',
    observed_at: new Date(now).toISOString(),
  };
  for (const last_probe_attempt of [
    undefined,
    null,
    'invalid',
    new Date(now - RECENT_MS).toISOString(),
    new Date(now + RECENT_MS + 1000).toISOString(),
  ]) {
    expect(recentlyReachable({ ...item, last_probe_attempt })).toBe(false);
  }
  for (const offset of [1000, RECENT_MS - 1, RECENT_MS]) {
    expect(
      recentlyReachable({ ...item, last_probe_attempt: new Date(now + offset).toISOString() }),
    ).toBe(true);
  }
  const last_probe_attempt = new Date(now - RECENT_MS + 1).toISOString();
  expect(recentlyReachable({ ...item, last_probe_attempt })).toBe(true);
  expect(recentlyReachable({ ...item, last_probe_attempt, ssh_status: 'error' })).toBe(false);
  expect(recentlyReachable({ ...item, last_probe_attempt, observed_at: null })).toBe(true);
});

it('finds a number from its start, past leading zeros, and no digit inside a name', () => {
  const at = (text: string, word: string) => findWord(text, word);
  expect(at('stage 10', '1')).toBe(6);
  expect(at('job 48211', '482')).toBe(4);
  expect(at('job 48211', '8211')).toBe(-1);
  // h100 and v2 are names; gpu-07 and 第2阶段 hold numbers.
  expect(at('4 h100', '100')).toBe(-1);
  expect(at('v2', '2')).toBe(-1);
  expect(at('a-gpu-07', '7')).toBe(7);
  expect(at('第2阶段', '2')).toBe(1);
  // Letters are found anywhere, as before.
  expect(at('h100', '10')).toBe(-1);
  expect(at('a100', 'a10')).toBe(0);
});
