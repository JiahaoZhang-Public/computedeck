import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  eventText,
  changeFieldLabel,
  eventTone,
  OUTCOME_LABELS,
  activityEvents,
  activityJob,
  activityTime,
  eventTimeTitle,
  eventTimeText,
  periodOnly,
} from './events';
import { setLocale, t } from './i18n';
import { dateTime } from './domain';
import type { DeckEvent } from './types';

const event = (type: string, data: DeckEvent['data']): DeckEvent => ({
  id: 1,
  type,
  at: '2026-01-01T00:00:00Z',
  source_id: 'cluster-a-alice',
  data: { source_name: 'Cluster A', ...data },
});

describe('event wording', () => {
  afterEach(() => setLocale('en'));
  it('describes job and source changes', () => {
    expect(eventText(event('job.started', { job: { name: 'train', node: 'g1' } }))).toBe(
      'train started on g1',
    );
    // A row names what happened; the scheduler state with exit code is in the event's pane.
    const failed = event('job.failed', {
      job: { name: 'train', state: 'OUT_OF_MEMORY', exit_code: '0:125' },
    });
    expect(eventText(failed)).toBe(`train: ${t('status.OUT_OF_MEMORY')}`);
    expect(eventText(failed)).not.toContain('0:125');
    expect(eventText(failed, true)).toBe(
      `train failed (${t('status.OUT_OF_MEMORY')}, exit code 0:125)`,
    );
    // The collection error stays out of the row and is spelled out in the pane.
    const sourceFailed = event('source.failed', { error: { code: 'timeout' } });
    expect(eventText(sourceFailed)).toBe('Cluster A: not connected');
    expect(eventText(sourceFailed)).not.toContain(t('msg.timeout'));
    expect(eventText(sourceFailed, true)).toBe(`Cluster A: not connected. ${t('msg.timeout')}`);
    // A limit passes by itself: it is named for what it is, and is not red.
    const limited = event('source.failed', { error: { code: 'http_status', status: 429 } });
    expect(eventText(limited)).toBe('Cluster A: limiting requests');
    expect([eventTone(sourceFailed), eventTone(limited)]).toEqual(['red', 'amber']);
    expect(eventText(event('source.recovered', {}))).toBe('Cluster A: connected again');
    expect(eventText(event('source.recovered', {}), true)).toBe('Cluster A: connected again');
    setLocale('zh-CN');
    expect(eventText(sourceFailed)).toBe('Cluster A：连不上');
    expect(eventText(sourceFailed, true)).toBe('Cluster A：连不上。超时');
    expect(eventText(failed)).toBe(`train：${t('status.OUT_OF_MEMORY')}`);
    expect(eventText(event('source.recovered', {}))).toBe('Cluster A：已恢复');
  });
  it('says which cluster went down', () => {
    const down = event('cluster.down', { source_name: 'Cluster D' });
    expect(eventText(down)).toBe('Cluster D went down');
    expect(eventTone(down)).toBe('red');
    setLocale('zh-CN');
    expect(eventText(down)).toBe('Cluster D 停机了');
  });
  it('says which limit a day passed, and by how much when opened', () => {
    const over = event('cost.limit', { amount: 51.2, limit: 50, currency: 'USD' });
    expect(eventText(over)).toBe('A day’s cost passed $50.00');
    expect(eventText(over, true)).toBe(
      'About $51.20 had been spent that day, over the limit of $50.00.',
    );
    setLocale('zh-CN');
    expect(eventText(over)).toBe('一天花费超过了 US$50.00');
  });
  it('colours failures red and starts green', () => {
    expect(eventTone(event('job.failed', {}))).toBe('red');
    expect(eventTone(event('job.started', {}))).toBe('green');
    expect(eventTone(event('job.ended', {}))).toBe('gray');
  });
});

// A terminal outcome is one row; a late observation is distinct from the end time.
describe('reconciled job endings', () => {
  afterEach(() => setLocale('en'));
  it.each(['en', 'zh-CN'] as const)('renders all outcomes and unknown reasons in %s', (locale) => {
    setLocale(locale);
    for (const outcome of Object.keys(OUTCOME_LABELS)) {
      const row = event('job.finished', { outcome, job: { name: 'train' } });
      expect(eventText(row)).toContain(t(OUTCOME_LABELS[outcome]));
      expect(eventTone(row)).toBe(
        outcome === 'completed'
          ? 'green'
          : ['unknown', 'cancelled'].includes(outcome)
            ? 'gray'
            : 'red',
      );
    }
    // Why the outcome is unknown is a detail: the row ends at the outcome, the pane explains.
    const unavailable = event('job.finished', {
      outcome: 'unknown',
      outcome_reason: 'outcomes_unavailable',
      job: { name: 'train' },
    });
    expect(eventText(unavailable)).toBe(
      t('event.jobFinished', { job: 'train', outcome: t('event.outcome.unknown') }),
    );
    expect(eventText(unavailable, true)).toBe(
      `${eventText(unavailable)} · ${t('event.outcomesUnavailable')}`,
    );
    const notReported = event('job.finished', { outcome: 'unknown', job: { name: 'train' } });
    expect(eventText(notReported)).not.toContain(t('event.outcomeNotReported'));
    expect(eventText(notReported, true)).toBe(
      `${eventText(notReported)} · ${t('event.outcomeNotReported')}`,
    );
    // A known outcome reads the same in the row and the pane.
    const done = event('job.finished', { outcome: 'completed', job: { name: 'train' } });
    expect(eventText(done, true)).toBe(eventText(done));
  });
  it.each(['en', 'zh-CN'] as const)(
    'labels unknown start times as observations in %s',
    (language) => {
      setLocale(language);
      expect(eventTimeTitle(event('job.started', { started_at: null }))).toContain(
        t('event.observedStartTime'),
      );
      expect(
        eventTimeTitle(event('job.started', { started_at: '2026-01-01T00:00:00Z' })),
      ).not.toContain(t('event.observedStartTime'));
    },
  );
  it('labels end times and retains pre-upgrade history for migrated sources', () => {
    const row = event('job.finished', {
      outcome: 'completed',
      ended_at: '2026-01-01T00:00:00Z',
      observed_at: '2026-01-01T00:05:00Z',
    });
    expect(eventTimeTitle(row)).toContain('seen 5 min later');
    expect(eventTimeText(row)).toContain('ended');
    expect(eventTimeTitle(event('job.finished', { outcome: 'unknown' }))).toContain(
      'when ComputeDeck noticed',
    );
    const old = { ...event('job.failed', {}), source_id: 'cluster-b' };
    expect(activityEvents([event('job.ended', {}), event('job.failed', {}), row, old])).toEqual([
      event('job.ended', {}),
      event('job.failed', {}),
      row,
      old,
    ]);
  });
});

describe('Activity dates in the app language', () => {
  afterEach(() => {
    vi.useRealTimers();
    setLocale('en');
  });
  it.each(['en', 'zh-CN'] as const)(
    'shows time today and date plus time for older endings in %s',
    (language) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 0, 2, 16, 0));
      setLocale(language);
      for (const day of [2, 1]) {
        const ended = new Date(2026, 0, day, 14, 2);
        const at = ended.toISOString();
        const row = {
          ...event('job.finished', { outcome: 'completed', ended_at: at, observed_at: at }),
          at,
        };
        const full = dateTime(at);
        expect(eventTimeText(row)).toBe(t('event.endedAt', { time: day === 2 ? '14:02' : full }));
        expect(eventTimeTitle(row)).toBe(full);
      }
    },
  );
});

it('keeps time provenance on catch-up children', () => {
  setLocale('en');
  const row = event('job.finished', {
    outcome: 'unknown',
    since: '2025-12-31T23:00:00Z',
    observed_at: '2026-01-01T00:00:00Z',
  });
  expect(eventTimeText(row)).toContain('between');
  expect(eventTimeTitle(row)).toContain('when ComputeDeck noticed');
});

describe('catch-up time precedence and group outcomes', () => {
  afterEach(() => setLocale('en'));
  const since = '2026-01-01T08:10:00Z';
  const observed = '2026-01-01T11:20:00Z';
  const first = '2026-01-01T09:00:00Z';
  const last = '2026-01-01T10:00:00Z';
  function child(kind: string, at: string, known: boolean): DeckEvent {
    return {
      ...event(kind, {
        since,
        observed_at: observed,
        ended_at: kind === 'job.finished' && known ? at : null,
        started_at: kind === 'job.started' && known ? at : null,
      }),
      at,
    };
  }
  function group(children: DeckEvent[]): DeckEvent {
    return {
      ...children[0],
      group: {
        count: children.length,
        ids: children.map((row) => row.id),
        first_at: children[0].at,
        last_at: children.at(-1)!.at,
        names: [{ name: 'train-sweep', count: children.length }],
        events: children,
        outcomes: { completed: 48, failed: 2 },
      },
    };
  }
  it.each(['en', 'zh-CN'] as const)(
    'uses own times before the observation window in %s',
    (language) => {
      setLocale(language);
      const known = child('job.finished', first, true);
      expect(eventTimeText(known)).toBe(t('event.endedAt', { time: dateTime(first) }));
      expect(eventTimeText(child('job.started', first, true))).toBeNull();
      const regular = child('job.started', first, true);
      delete regular.data.since;
      expect(eventTimeText(regular)).toBeNull();
      for (const kind of ['job.started', 'job.finished']) {
        expect(eventTimeText(child(kind, observed, false))).toBe(
          t('event.between', {
            start: dateTime(since),
            end: dateTime(observed),
          }),
        );
        expect(eventTimeText(group([child(kind, first, true), child(kind, last, true)]))).toBe(
          t('event.between', { start: dateTime(first), end: dateTime(last) }),
        );
        expect(eventTimeText(group([child(kind, first, true), child(kind, observed, false)]))).toBe(
          `${t('event.between', { start: dateTime(since), end: dateTime(observed) })} · ${t(kind === 'job.started' ? 'event.observedStartTime' : 'event.observedTime')}`,
        );
        expect(eventTimeText(group([child(kind, first, true), child(kind, first, true)]))).toBe(
          dateTime(first),
        );
        const unknown = child(kind, observed, false);
        unknown.data.since = observed;
        expect(eventTimeText(group([unknown, unknown]))).toBe(
          `${dateTime(observed)} · ${t(kind === 'job.started' ? 'event.observedStartTime' : 'event.observedTime')}`,
        );
      }
    },
  );
  it.each(['en', 'zh-CN'] as const)(
    'labels unknown and mixed groups without a gap in %s',
    (language) => {
      setLocale(language);
      for (const kind of ['job.finished', 'job.started']) {
        for (const mixed of [false, true]) {
          const children = [
            child(kind, mixed ? first : observed, mixed),
            child(kind, observed, false),
            child(kind, observed, false),
          ];
          for (const row of children) {
            delete row.data.since;
            if (kind === 'job.finished')
              row.data.outcome = row.data.ended_at ? 'failed' : 'unknown';
          }
          const row = group(children);
          const stamp = mixed
            ? t('event.between', { start: dateTime(first), end: dateTime(observed) })
            : dateTime(observed);
          const label = t(
            kind === 'job.started' ? 'event.observedStartTime' : 'event.observedTime',
          );
          expect(eventTimeText(row)).toBe(`${stamp} · ${label}`);
          expect(eventTimeTitle(row)).toBe(`${stamp} · ${label}`);
        }
      }
    },
  );
  it.each(['en', 'zh-CN'] as const)('omits empty names for source groups in %s', (language) => {
    setLocale(language);
    const row = group([child('source.failed', first, true)]);
    row.group!.names = [];
    row.group!.outcomes = {};
    expect(eventText(row)).toBe(
      t('event.group', { count: 1, type: t('notify.event.sourceFailed') }),
    );
  });
  it.each(['en', 'zh-CN'] as const)(
    'names outcome counts with failures first in %s',
    (language) => {
      setLocale(language);
      const row = group([child('job.finished', first, true), child('job.finished', last, true)]);
      expect(eventText(row)).toContain(
        `2 ${t('event.outcome.failed')} · 48 ${t('event.outcome.completed')}`,
      );
    },
  );
});

describe('short Activity ranges', () => {
  afterEach(() => {
    vi.useRealTimers();
    setLocale('en');
  });
  it.each(['en', 'zh-CN'] as const)('formats each endpoint independently in %s', (language) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 21, 18, 0));
    setLocale(language);
    const today = new Date(2026, 9, 21, 17, 53).toISOString();
    const later = new Date(2026, 9, 21, 17, 56).toISOString();
    const yesterday = new Date(2026, 9, 20, 17, 53).toISOString();
    for (const [first, last, expected] of [
      [today, later, t('event.between', { start: '17:53', end: '17:56' })],
      [yesterday, later, t('event.between', { start: dateTime(yesterday), end: '17:56' })],
      [today, today, '17:53'],
    ]) {
      const child = event('job.finished', { since: first, observed_at: last });
      expect(eventTimeText(child)).toBe(expected);
      const group: DeckEvent = {
        ...child,
        group: {
          count: 3,
          ids: [1, 2, 3],
          first_at: first,
          last_at: last,
          names: [],
          events: [{ ...child, data: { ended_at: first } }],
        },
      };
      expect(eventTimeText(group)).toBe(expected);
      const absolute =
        first === last
          ? dateTime(first)
          : t('event.between', { start: dateTime(first), end: dateTime(last) });
      expect(eventTimeTitle(group)).toBe(absolute);
      group.group!.events = [child]; // unknown child uses the observation window
      expect(eventTimeText(group)).toBe(`${expected} · ${t('event.observedTime')}`);
      expect(eventTimeTitle(group)).toBe(`${absolute} · ${t('event.observedTime')}`);
    }
  });
});

it.each(['en', 'zh-CN'] as const)(
  'keeps omitted failures and observation windows visible in %s',
  (language) => {
    setLocale(language);
    const since = '2026-01-01T08:00:00Z';
    const observed = '2026-01-01T12:00:00Z';
    const row: DeckEvent = {
      ...event('job.finished', { observed_at: observed, ended_at: observed }),
      group: {
        count: 60,
        ids: Array.from({ length: 60 }, (_, i) => i + 1),
        first_at: '2026-01-01T09:00:00Z',
        last_at: observed,
        names: [],
        outcomes: { completed: 59, failed: 1 },
        observed_time: true,
        since,
        events: [event('job.finished', { outcome: 'completed', ended_at: observed })],
      },
    };
    expect(eventTone(row)).toBe('red');
    const expected = `${t('event.between', { start: dateTime(since), end: dateTime(observed) })} · ${t('event.observedTime')}`;
    expect(eventTimeText(row)).toBe(expected);
    expect(eventTimeTitle(row)).toBe(expected);
    row.group!.outcomes = { completed: 60 };
    expect(eventTone(row)).toBe('green');
  },
);

it.each(['en', 'zh-CN'] as const)('identifies array elements in %s', (language) => {
  setLocale(language);
  for (const [id, array, index, label] of [
    ['cluster-a:48200_3', '48200', '3', '48200_3'],
    ['cluster-a:123[4]', '123[]', '4', '123[4]'],
    [undefined, '48200', '3', '3'],
  ]) {
    const row = event('job.finished', {
      outcome: 'failed',
      job: {
        id,
        name: 'train-sweep',
        array_id: array,
        array_index: index,
      },
    });
    expect(eventText(row)).toBe(
      t('event.jobFinished', {
        job: `train-sweep [${label}]`,
        outcome: t('event.outcome.failed'),
      }),
    );
  }
  setLocale('en');
});

describe('observation gaps', () => {
  afterEach(() => setLocale('en'));
  it.each(['en', 'zh-CN'] as const)('explains the missing failure window in %s', (language) => {
    setLocale(language);
    const from = '2026-01-01T18:10:00Z';
    const to = '2026-01-03T09:20:00Z';
    const checked = '2026-01-02T09:20:00Z';
    const gap = event('source.gap', {
      unobserved_from: from,
      unobserved_to: to,
      failures_checked_from: checked,
    });
    // The row says what happened; the period and the unchecked window are in the pane.
    const short = language === 'en' ? 'Cluster A: no data' : 'Cluster A：没有数据';
    expect(eventText(gap)).toBe(short);
    expect(eventText(gap, true)).toBe(
      language === 'en'
        ? `No data from Cluster A between ${dateTime(from)} and ${dateTime(to)}. Failures before ${dateTime(checked)} could not be checked.`
        : `${dateTime(from)}\u00a0至 ${dateTime(to)}，没有 Cluster A 的数据。无法检查 ${dateTime(checked)}\u00a0之前的失败记录。`,
    );
    expect(eventTone(gap)).toBe('gray');
    // Unknown history, or a warning shortly before the history window is exceeded.
    for (const bound of [null, from, '2026-01-01T09:20:00Z']) {
      const row = { ...gap, data: { ...gap.data, failures_checked_from: bound } };
      expect(eventText(row)).toBe(short);
      expect(eventText(row, true)).toBe(
        language === 'en'
          ? `No data from Cluster A between ${dateTime(from)} and ${dateTime(to)}.`
          : `${dateTime(from)}\u00a0至 ${dateTime(to)}，没有 Cluster A 的数据。`,
      );
    }
    const service = event('service.gap', { from, to });
    expect(eventText(service)).toBe(
      language === 'en' ? 'ComputeDeck was not running' : 'ComputeDeck 没有运行',
    );
    expect(eventText(service, true)).toBe(
      language === 'en'
        ? `ComputeDeck was not running or the computer was asleep from ${dateTime(from)} to ${dateTime(to)}.`
        : `${dateTime(from)}\u00a0至 ${dateTime(to)}，ComputeDeck 没有运行，或电脑在休眠。`,
    );
    expect(eventTone(service)).toBe('gray');
  });
});

describe('user changes', () => {
  afterEach(() => setLocale('en'));
  it.each(['en', 'zh-CN'] as const)('renders every change action in %s', (language) => {
    setLocale(language);
    const actions: Record<string, string[]> = {
      source: ['added', 'edited', 'enabled', 'disabled', 'removed'],
      node: ['added', 'edited', 'removed'],
      instance: ['added', 'edited', 'removed'],
      tool: ['on', 'off', 'settings'],
    };
    for (const [subject, values] of Object.entries(actions)) {
      for (const action of values) {
        const row = event(`change.${subject}`, { name: 'Example', action, fields: ['credential'] });
        expect(eventText(row)).toContain('Example');
        expect(eventText(row)).toMatch(language === 'en' ? /^You / : /^你/);
        expect(eventText(row)).not.toContain('credential');
        expect(eventTone(row)).toBe('gray');
      }
    }
    const paused = event('change.source', { name: 'Cluster A', action: 'disabled' });
    expect(eventText(paused)).toBe(
      language === 'en' ? 'You paused Cluster A' : '你暂停了“Cluster A”',
    );
    const imported = event('change.import', {
      action: 'imported',
      counts: { sources: 3, nodes: 1, instances: 2 },
    });
    expect(eventText(imported)).toContain(language === 'en' ? 'connections: 3' : '连接：3');
    expect(eventText(imported)).toContain(language === 'en' ? 'routes: 1' : '连接路径：1');
    expect(eventText(imported)).toContain(language === 'en' ? 'machines: 2' : '机器：2');
    expect(eventTone(imported)).toBe('gray');
    for (const type of ['change.source', 'change.future']) {
      expect(eventText(event(type, { name: 'Example', action: 'future' }))).toBe(
        t('event.change.unknown', { name: 'Example' }),
      );
    }
  });
});

it.each(['en', 'zh-CN'] as const)(
  'visibly labels individual observation times in %s',
  (language) => {
    setLocale(language);
    for (const type of ['job.started', 'job.finished']) {
      const row = event(type, {});
      expect(eventTimeText(row)).toBe(t('event.observedShort', { time: dateTime(row.at) }));
    }
    const outside = event('job.finished', {
      outcome: 'unknown',
      outcome_reason: 'outside_lookback',
    });
    expect(eventText(outside)).not.toContain(t('event.outsideLookback'));
    expect(eventText(outside, true)).toContain(t('event.outsideLookback'));
    setLocale('en');
  },
);

it('uses a neutral tone for mixed unknown and completed groups', () => {
  const row: DeckEvent = {
    ...event('job.finished', {}),
    group: {
      count: 60,
      ids: [],
      first_at: '',
      last_at: '',
      names: [],
      events: [],
      outcomes: { unknown: 59, completed: 1 },
    },
  };
  expect(eventTone(row)).toBe('gray');
  row.group!.outcomes = { completed: 60 };
  expect(eventTone(row)).toBe('green');
});

it.each(['en', 'zh-CN'] as const)(
  'translates known changed fields and retains unknown ones in %s',
  (language) => {
    setLocale(language);
    expect(changeFieldLabel('interval_minutes')).toBe(t('event.field.interval'));
    expect(changeFieldLabel('options')).toBe(t('event.change.options'));
    expect(changeFieldLabel('custom_setting')).toBe('custom_setting');
    setLocale('en');
  },
);

describe.each(['en', 'zh-CN'] as const)('activity columns in %s', (language) => {
  afterEach(() => {
    vi.useRealTimers();
    setLocale('en');
  });

  it('labels readings but uses the same clock for actual starts and ends', () => {
    setLocale(language);
    vi.useFakeTimers();
    const instant = new Date(2026, 0, 15, 14, 2);
    vi.setSystemTime(instant);
    const at = instant.toISOString();
    const reading = event('job.finished', { observed_at: at });
    expect(activityTime(event('job.finished', { ended_at: at }))).toBe('14:02');
    expect(activityTime(event('job.started', { started_at: at }))).toBe('14:02');
    expect(activityTime(reading)).toBe(t('event.observedShort', { time: '14:02' }));
    expect(eventTimeTitle(reading)).toContain(t('event.observedTime'));
  });

  it('represents every outcome without assigning the first node to the batch', () => {
    setLocale(language);
    const first = event('job.finished', {
      job: { name: 'sweep', node: 'gpu-a' },
      outcome: 'completed',
    });
    const group = {
      count: 3,
      ids: [1, 2, 3],
      first_at: first.at,
      last_at: first.at,
      events: [first],
      names: [
        { name: 'sweep', count: 2 },
        { name: 'baseline', count: 1 },
      ],
      outcomes: { completed: 2, failed: 1 },
      observed_time: true,
    };
    const batch = { ...first, group };
    const row = activityJob(batch)!;
    expect(row.name).toBe(t('activity.jobBatch', { name: 'sweep', count: 3 }));
    expect(row.node).toBeNull();
    expect(row.state).toBe(`1 ${t('event.outcome.failed')} · 2 ${t('event.outcome.completed')}`);
    expect(activityTime(batch)).toBe(t('event.observedShort', { time: dateTime(first.at) }));
    expect(eventTimeTitle(batch)).toContain(t('event.observedTime'));
    expect(activityJob(first)?.node).toBe('gpu-a');
  });
});

it('speaks of a period only for a batch with a time nobody saw', () => {
  const at = '2026-01-01T12:00:00Z';
  const since = '2026-01-01T11:00:00Z';
  const batch = (child: DeckEvent): DeckEvent => ({
    ...child,
    group: { count: 3, ids: [1, 2, 3], first_at: at, last_at: at, names: [], events: [child] },
  });
  // Every end is known: the batch stands at its latest, although it was seen between two reads.
  expect(periodOnly(batch(event('job.finished', { ended_at: at, since })))).toBe(false);
  expect(periodOnly(batch(event('job.finished', { since, observed_at: at })))).toBe(true);
  expect(periodOnly(event('job.finished', { since, observed_at: at }))).toBe(false);
});
