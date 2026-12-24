// The nav count and the Connections page sort connections by these two rules.
import { expect, it } from 'vitest';
import { t } from './i18n';
import { causeText } from './sourceHelp';
import { standing } from './standing';
import type { Attention, Source } from './types';

const source = (change: Partial<Source> = {}) =>
  ({
    id: 'c',
    name: 'Cluster C',
    enabled: true,
    last_success: '2026-12-23T08:00:00Z',
    error: null,
    ...change,
  }) as Source;
const item = (kind: string, muted: Attention['muted'] = null) =>
  ({ kind, muted, subject: { kind: 'source', id: 'c', name: 'Cluster C' } }) as Attention;
const ssh = { code: 'ssh_failed', detail: 'Permission denied (publickey).' };
const limit = { code: 'http_status', status: 429 };

it('asks the reader only about what the reader can bring back', () => {
  const failed = [item('source_failed')];
  expect(standing(failed, source({ error: ssh }))).toBe('broken');
  expect(standing(failed, source({ error: limit }))).toBe('retrying');
  expect(standing(failed, source({ error: { code: 'http_status', status: 503 } }))).toBe(
    'retrying',
  );
  expect(standing(failed, source({ error: { code: 'http_status', status: 401 } }))).toBe('broken');
  const muted = { state: 'acknowledged' as const, at: '2026-12-23T08:00:00Z', until: null };
  expect(standing([item('source_failed', muted)], source({ error: ssh }))).toBe('hidden');
  expect(standing(failed, source({ enabled: false, error: ssh }))).toBe('paused');
  // A cluster that is down is not a connection problem.
  expect(standing([item('cluster_unavailable')], source())).toBe('ok');
  expect(standing([], source({ last_success: null }))).toBe('new');
});

it('says why in one sentence that names the connection', () => {
  const said = (change: Partial<Source>) => causeText(source(change), 'Cluster C');
  expect(said({ error: ssh })).toBe(t('source.cause.key', { name: 'Cluster C' }));
  expect(said({ error: limit })).toBe(t('source.cause.limit', { name: 'Cluster C' }));
  expect(said({ error: { code: 'http_status', status: 502 } })).toBe(
    t('source.cause.down', { name: 'Cluster C' }),
  );
  // No cause of our own is better than an invented one.
  for (const error of [{ code: 'http_status', status: 404 }, { code: 'example_plugin_fault' }])
    expect(said({ error })).toBe(t('msg.attention_source_failed', { name: 'Cluster C' }));
  expect(
    causeText(source({ stale: true }), 'Cluster C', [], Date.parse('2026-12-23T10:00:00Z')),
  ).toBe(t('source.cause.stale', { name: 'Cluster C', age: '2 h' }));
});
