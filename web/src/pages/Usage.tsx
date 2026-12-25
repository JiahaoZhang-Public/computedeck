import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api';
import { Bars } from '../chart/Bars';
import type { Bar } from '../chart/Bars';
import { Chart } from '../chart/Chart';
import { compactRange, roundTop } from '../chart/labels';
import type { ChartData } from '../chart/types';
import {
  instanceLifecycle,
  runningHours,
  runningPrice,
  runningSince,
  sourceHasData,
} from '../domain';
import {
  clockTime,
  formatDate,
  midSentence,
  money,
  number,
  relativeTime,
  runDuration,
  unbroken,
} from '../format';
import { findGroup, instanceGroupKey, sourceLabel } from '../groups';
import { errorText, listText, locale, lowUseDuration, t } from '../i18n';
import type { MessageKey } from '../i18n';
import { statusKind } from '../labels';
import { idleButHeld } from '../machines';
import { lowUseInstances } from '../plan';
import { useRefresh } from '../refresh';
import { shutText, stillCosts } from '../sourceHelp';
import { machineState, stateName } from '../standing';
import type { Instance, UsageBreakdowns, UsageRollups } from '../types';
import { Chips, Empty, Panel, RankedBars } from '../ui';
import '../ui/board.css';
import { useClock } from '../ui/clock';
import { setRouteParams, useRouteParam } from '../useRouteParam';
import {
  DAYS,
  daysTotal,
  earlierStart,
  hoursSince,
  isOver,
  mergeUnrecordedDays,
  missingDays,
  partsOf,
  periodSlots,
  rangeEnd,
  RANGES,
  rangeStart,
  readRange,
  shares,
  tenths,
  tenthsWithin,
  usageTotal,
} from '../usage';
import type { Range, UsageTotal } from '../usage';
import { gpuText, joined } from './JobRows';
import { notCounted } from '../notCounted';
import { Named } from '../ui/board';
import { NotMeasured } from './NotMeasured';
import type { Ctx } from './shared';
import { NotConnected } from './SetupGuide';
import { PartialNote } from './PartialNote';
import { costCsv } from '../costCsv';
import { saveFile } from '../saveFile';
import './usage.css';

const HOUR = 3600000;
type HistoryResponse = { chart?: ChartData; rollups: UsageRollups; breakdowns?: UsageBreakdowns };
type Slot = ReturnType<typeof periodSlots>[number];

export function UsagePage({ ctx }: { ctx: Ctx }) {
  // With nothing connected every figure would be empty: say what will be here instead.
  if (!ctx.data.sources.length && !ctx.data.instances.length)
    return (
      <NotConnected
        ctx={ctx}
        need="any"
        title={t('health.noSourcesConnected')}
        text={t('setup.none.cost')}
      />
    );
  return <UsageLive key={String(ctx.demo)} ctx={ctx} />;
}

const RANGE_LABELS: Record<Range, MessageKey> = {
  '24h': 'chart.range.day',
  '7d': 'chart.range.week',
  '30d': 'usage.month',
  week: 'usage.thisWeek',
  lastweek: 'usage.lastWeek',
  month: 'usage.thisMonth',
  lastmonth: 'usage.lastMonth',
};

/** The history of the chosen period, around the current figures the dashboard already has. */
function UsageLive({ ctx }: { ctx: Ctx }) {
  const [param] = useRouteParam('range', '7d');
  const range = readRange(param);
  const clock = useClock();
  // A month is as long as it has got, so it asks for one hour more each hour.
  // A day of 25 hours begins more than 24 hours before its last one.
  const reach = hoursSince(rangeStart(range, clock), clock);
  const hours = range in DAYS ? Math.max(DAYS[range as keyof typeof DAYS] * 24, reach) : reach;
  // The chart of a period that is over ends with it, not now.
  const over = isOver(range);
  const until = over ? rangeEnd(range, clock) : 0;
  const [end, setEnd] = useRouteParam('end');
  const latest = ctx.data.history.at(-1)?.at;
  const request = `/history?hours=${hours}&rollup=1&breakdown=1${over ? '' : '&chart=1'}&demo=${ctx.demo}${end && !over ? `&end=${encodeURIComponent(end)}` : ''}`;
  const chartRequest =
    until &&
    `/history?hours=${Math.round((until - rangeStart(range, clock)) / HOUR)}&chart=1&demo=${ctx.demo}&end=${encodeURIComponent(new Date(until).toISOString())}`;
  const [result, setResult] = useState<(HistoryResponse & { range: Range }) | null>(null);
  const [failed, setFailed] = useState<{ at: string; reason: unknown } | null>(null);
  const [settled, setSettled] = useState('');
  const [retry, setRetry] = useState(0);
  const requestId = useRef(0);
  const loading = useRef(false);
  const invalidateRequests = useCallback(() => {
    requestId.current++;
  }, []);
  const refreshChart = useCallback(async () => {
    if (loading.current) return;
    const id = ++requestId.current;
    loading.current = true;
    try {
      const value = await api<Pick<HistoryResponse, 'chart'>>(
        `/history?hours=${hours}&chart=1&demo=${ctx.demo}`,
      );
      if (id === requestId.current) {
        setResult((previous) => (previous ? { ...previous, chart: value.chart } : previous));
        setFailed(null);
      }
    } catch (reason) {
      if (id === requestId.current) setFailed({ at: new Date().toISOString(), reason });
    } finally {
      if (id === requestId.current) loading.current = false;
    }
  }, [hours, ctx.demo]);
  const readHistory = useCallback(() => {
    const id = ++requestId.current;
    loading.current = true;
    return Promise.all([
      api<HistoryResponse>(request),
      chartRequest ? api<Pick<HistoryResponse, 'chart'>>(chartRequest) : undefined,
    ])
      .then(([value, own]) => {
        if (id === requestId.current) {
          setResult({ ...value, ...(own && { chart: own.chart }), range });
          setFailed(null);
        }
        return true;
      })
      .catch((reason: unknown) => {
        if (id === requestId.current) setFailed({ at: new Date().toISOString(), reason });
        return false;
      })
      .finally(() => {
        if (id === requestId.current) {
          loading.current = false;
          setSettled(request);
        }
      });
  }, [range, request, chartRequest]);
  useEffect(() => {
    void readHistory();
    return invalidateRequests;
  }, [readHistory, latest, retry, invalidateRequests]);
  // This period and the one before it, read once an hour. The 30 days are not compared.
  const [longer, setLonger] = useState<{ range: Range; rollups: UsageRollups }>();
  const hour = result && Math.floor(Date.parse(result.rollups.end) / HOUR);
  useEffect(() => {
    if (!hour || range === '30d') return;
    const now = hour * HOUR;
    const both =
      range in DAYS ? hours * 2 : hoursSince(earlierStart(range, rangeStart(range, now)), now);
    let wanted = true;
    api<HistoryResponse>(`/history?hours=${both}&rollup=1&demo=${ctx.demo}`).then(
      ({ rollups }) => wanted && setLonger({ range, rollups }),
      // Without it the page only lacks a comparison.
      () => {},
    );
    return () => {
      wanted = false;
    };
  }, [hour, hours, range, ctx.demo]);
  useRefresh(readHistory);
  function pageWindow(direction: -1 | 1) {
    if (!result?.chart || (direction === 1 && !end)) return;
    const next = Date.parse(result.chart.end) + hours * HOUR;
    const atLatest = direction === 1 && next >= Date.parse(result.chart.as_of);
    setEnd(direction === -1 ? result.chart.start : atLatest ? '' : new Date(next).toISOString());
  }
  return (
    <>
      {!ctx.demo && !end && !over && result?.chart && (
        <HistoryClock bucketSeconds={result.chart.bucket_seconds} onBucket={refreshChart} />
      )}
      <CostView
        ctx={ctx}
        range={range}
        history={result ?? undefined}
        longer={longer}
        busy={settled !== request}
        end={over ? '' : end}
        onPage={over ? undefined : pageWindow}
        notice={
          failed && (
            <Empty
              title={`${t('chart.failed')} · ${errorText(failed.reason, 'chart.failed')} · ${clockTime(Date.parse(failed.at))}`}
              action={
                <button className="button" onClick={() => setRetry(retry + 1)}>
                  {t('usage.retry')}
                </button>
              }
            />
          )
        }
      />
    </>
  );
}

/** Advance a live server window even during a collection outage. No chart-local timer. */
function HistoryClock({
  bucketSeconds,
  onBucket,
}: {
  bucketSeconds: number;
  onBucket: () => void;
}) {
  const minute = useClock();
  const previous = useRef<number | null>(null);
  const bucket = Math.floor(minute / (bucketSeconds * 1000));
  useEffect(() => {
    if (previous.current === null) {
      previous.current = Math.floor(Date.now() / (bucketSeconds * 1000));
      return;
    }
    if (bucket === previous.current) return;
    previous.current = bucket;
    if (!document.hidden) onBucket();
  }, [bucket, bucketSeconds, onBucket]);
  return null;
}

/** Hours to a tenth in every list, so that what is shown adds up. */
const gpuHours = (value: number) =>
  number(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hoursText = (value: number) => t('usage.hoursValue', { value: gpuHours(value) });
/** Alone, or on a scale. */
const roundHours = (value: number) =>
  number(value, { maximumFractionDigits: value >= 100 ? 0 : 1 });

/** Most spent first, then the dearer now. Amounts in different money are never added. */
function byAmount(spend: Record<string, number>, rates: Record<string, number>) {
  return (a: string, b: string) =>
    (spend[b] ?? 0) - (spend[a] ?? 0) || (rates[b] ?? 0) - (rates[a] ?? 0) || a.localeCompare(b);
}

/**
 * The page for one period: what was spent (or used), by day; on what; and how busy the GPUs
 * were. Without a cloud account or a priced machine it is about GPU-hours instead of money.
 */
export function CostView({
  ctx,
  range,
  history,
  longer,
  busy = false,
  notice,
  end = '',
  onPage,
}: {
  ctx: Ctx;
  /** The period chosen on the switch. */
  range: Range;
  /** Absent while the first history loads or after it failed. */
  history?: HistoryResponse & { range?: Range };
  /** The same period and the one before it, to compare; the page never waits for it. */
  longer?: { range: Range; rollups: UsageRollups };
  busy?: boolean;
  notice?: ReactNode;
  /** The chart's window, when an old link or the keys moved it into the past. */
  end?: string;
  onPage?: (direction: -1 | 1) => void;
}) {
  // While another period loads, the figures keep the words of the period they belong to.
  const shown = history?.range ?? range;
  const data = history?.rollups;
  const over = isOver(shown);
  const read = data ? Date.parse(data.end) : 0;
  const now = data ? rangeEnd(shown, read) : 0;
  const slots = data ? periodSlots(shown, read) : [];
  const from = slots[0]?.start ?? 0;
  const total = data && daysTotal(data, from, now);
  const before =
    data && longer?.range === shown ? earlierTotal(longer.rollups, shown, from, now) : undefined;
  const summary = ctx.data.summary;
  const spend = summary.spend;
  const rates = spend?.applies ? spend.rates : {};
  const paid =
    !!spend?.applies ||
    !!data?.buckets.some((bucket) =>
      Object.values(bucket.groups).some((group) => Object.keys(group.spend).length),
    );
  const currencies = [...new Set([...Object.keys(total?.spend ?? {}), ...Object.keys(rates)])].sort(
    byAmount(total?.spend ?? {}, rates),
  );
  const spent = currencies.filter((currency) => (total?.spend[currency] ?? 0) > 0);
  const figured = spent.length ? spent : currencies;
  const recorded = !!total?.observed;
  // A record that begins inside the period says so: "$207+ since Dec 13", not "in 30 days".
  const first = data && slots.find((slot) => usageTotal(data, slot.start, slot.end).observed > 0);
  const since =
    !over &&
    first &&
    first !== slots[0] &&
    formatDate(first.label, { month: 'short', day: 'numeric' });
  const dates = data && dayRange(from, now);
  const month = formatDate(new Date(from), { month: locale() === 'en' ? 'long' : 'short' });
  const [period, hoursPeriod] =
    shown === '24h'
      ? [t('usage.inToday'), t('usage.hoursToday')]
      : shown === 'lastweek'
        ? [t('usage.inLastWeek', { dates }), t('usage.hoursLastWeek', { dates })]
        : shown === 'lastmonth'
          ? [t('usage.inNamedMonth', { month }), t('usage.hoursNamedMonth', { month })]
          : since
            ? [t('usage.since', { date: since }), t('usage.hoursSince', { date: since })]
            : shown === 'month'
              ? [t('usage.inMonth'), t('usage.hoursMonth')]
              : shown === 'week'
                ? [t('usage.inWeek'), t('usage.hoursWeek')]
                : [
                    t('usage.inDays', { count: DAYS[shown] }),
                    t('usage.hoursDays', { count: DAYS[shown] }),
                  ];
  const hourly = shown === '24h';
  // Of a period that is over, only the machines that were seen in it.
  const seen = (item: Instance) =>
    !over ||
    (!!history?.breakdowns?.machine &&
      usageTotal(history.breakdowns.machine, from, now, item.id).observed > 0);
  const charts =
    data && recorded && paid
      ? figured.map((currency) => ({
          currency,
          drawn: bars(data, slots, shown, (value) => {
            const amount = spentIn(value, currency);
            return [amount, amount === null ? '' : money(amount, currency)];
          }),
        }))
      : [];
  const own = charts.map(({ drawn }) =>
    roundTop(Math.max(0, ...drawn.map(({ value }) => value ?? 0))),
  );
  const top = Math.max(0, ...own);
  // One scale for all currencies, so that no smaller sum is drawn taller: the chart of a small
  // one is half as tall and goes half as far. Yen beside dollars would leave nothing to see.
  const tops = own.map((each) => (each * 20 < top ? each : Math.max(each, top / 2)));
  const axis = Math.max(0, ...charts.map(({ currency }, i) => scale(currency)(tops[i]).length));
  // While the first history loads nothing is listed: its order would change once it arrives.
  const settled = !!history || !!notice;
  // Nothing of a period that is over: the page says from when there is something.
  const blank = over && !!data && !recorded;
  const begins = blank && data.buckets.find((bucket) => bucket.observed_seconds > 0);
  return (
    <>
      <div className="segmented cost-period">
        <Chips
          label={t('chart.range')}
          value={range}
          onChange={(value) => setRouteParams({ range: value, end: null })}
          options={[...RANGES, ...(range === '30d' ? [range] : [])].map((value) => ({
            value,
            label: t(RANGE_LABELS[value]),
          }))}
        />
      </div>
      <div className="partial-notes">
        {total && recorded && (paid ? total.spendPartial : total.gpuPartial) && (
          <Missing ctx={ctx} />
        )}
      </div>
      <section className="panel cost-lead" aria-busy={busy}>
        {notice}
        {!history ? (
          !notice && (
            <div className="cost-wait data-skeleton">
              <p className="sr-only" role="status">
                {t('chart.loading')}
              </p>
            </div>
          )
        ) : !recorded ? (
          <>
            <p className="figure">
              {over
                ? t('usage.noRecord', { when: shown === 'lastmonth' ? month : dates! })
                : t('usage.noHistory')}
            </p>
            {(over || !paid) && (
              <p className="meta">
                {begins
                  ? t('usage.recordStarts', {
                      date: formatDate(new Date(begins.at), { month: 'short', day: 'numeric' }),
                    })
                  : t(over ? 'usage.noRecordHint' : 'usage.noHistoryHint')}
              </p>
            )}
          </>
        ) : paid ? (
          figured.length && total.spendKnown ? (
            <Figure
              values={figured.map((currency) => money(total.spend[currency] ?? 0, currency))}
              suffix={period}
            />
          ) : (
            <p className="figure">
              {total.spendKnown && !spend?.unpriced.length
                ? t('usage.noSpend')
                : t('status.unknown')}{' '}
              <span className="meta">{period}</span>
            </p>
          )
        ) : total.gpuHours === null ? (
          <p className="figure">
            {t('status.unknown')} <span className="meta">{hoursPeriod}</span>
          </p>
        ) : (
          <Figure values={[roundHours(total.gpuHours)]} suffix={hoursPeriod} />
        )}
        {paid && settled && !blank && (
          <Now
            ctx={ctx}
            currencies={currencies}
            total={total}
            read={(total?.observed ?? 0) / ((now - from) / 1000)}
            before={before}
            since={longer?.range === shown && since}
            over={over}
          />
        )}
        {(over ? [] : ctx.data.instances).map((item) => {
          const costs = statusKind(item.ssh_status) === 'error' && stillCosts(item);
          return (
            costs && (
              <p key={item.id}>
                <button type="button" className="link" onClick={() => ctx.openInstance(item)}>
                  {shutText(item.name, item.ssh_error)}
                </button>
                <br />
                <span className="meta">{costs}</span>
              </p>
            )
          );
        })}
        {(over ? [] : lowUseInstances(ctx.data.instances)).map((item) => (
          <p key={item.id}>
            <button type="button" className="link" onClick={() => ctx.openInstance(item)}>
              {t('overview.need.idlePaid', {
                name: item.name,
                duration: lowUseDuration(item.low_use!.covered_minutes),
                price: money(item.hourly_cost, item.currency!),
              })}
            </button>
            <br />
            {idleButHeld(item) && <span className="meta">{t('machine.held')}</span>}
          </p>
        ))}
        {data && recorded && (
          <div className="cost-bars">
            {paid ? (
              charts.map(({ currency, drawn }, i) => (
                <Bars
                  key={currency}
                  axis={axis}
                  top={tops[i]}
                  share={top ? Math.max(tops[i] / top, 0.5) : 0.5}
                  label={t(hourly ? 'usage.costPerHour' : 'usage.costPerDay', { currency })}
                  columns={[t(hourly ? 'usage.col.hour' : 'usage.col.day'), currency]}
                  scale={scale(currency)}
                  over={over}
                  keyed={hourly}
                  bars={drawn}
                />
              ))
            ) : (
              <Bars
                label={t(hourly ? 'usage.hoursPerHour' : 'usage.hoursPerDay')}
                columns={[t(hourly ? 'usage.col.hour' : 'usage.col.day'), t('usage.gpuHours')]}
                scale={roundHours}
                over={over}
                bars={bars(data, slots, shown, (value) => [
                  value.gpuHours,
                  value.gpuHours === null ? '' : hoursText(value.gpuHours),
                ])}
              />
            )}
          </div>
        )}
        {paid && settled && !blank && (
          <Uncounted
            ctx={ctx}
            missing={data && recorded && !hourly ? missingDays(data, slots) : []}
            unread={
              !!data &&
              recorded &&
              slots.some((slot) => partlyRead(usageTotal(data, slot.start, slot.end), slot))
            }
            machines={notCounted(ctx.data, ctx.data.instances.filter(seen))}
          />
        )}
      </section>
      {settled && !blank && (
        <Spending
          ctx={ctx}
          data={data}
          recorded={history?.breakdowns?.machine}
          running={runningMachines(ctx).filter(seen)}
          over={over}
          from={from}
          now={now}
          currencies={currencies}
        />
      )}
      {history && !blank && (
        <GpuUse
          ctx={ctx}
          history={history}
          from={from}
          now={now}
          recorded={recorded}
          over={over}
          end={end}
          onPage={onPage}
        />
      )}
      {data && recorded && (
        <DailyFigures
          name={(key) => groupName(ctx, key)}
          data={data}
          slots={slots}
          hourly={hourly}
          currencies={paid ? figured : []}
          clusters={
            ctx.group === 'all' && ctx.data.sources.some((source) => source.kind === 'cluster')
          }
          total={total}
        />
      )}
    </>
  );
}

/**
 * What came before, unless it was hardly recorded, up to the same point: today is not over, so
 * whole days before it would always look dearer. A period that is over is compared with the
 * whole one before it, and so is a month shorter than the days gone by.
 */
function earlierTotal(data: UsageRollups, range: Range, from: number, now: number) {
  const start = earlierStart(range, from);
  const end = isOver(range) ? from : Math.min(from, start + now - from);
  const total = daysTotal(data, start, end);
  const read = total.observed / ((end - start) / 1000);
  return read >= 0.9 && total.spendKnown ? { range, end, total, read } : undefined;
}

/** "$173 and €66": each sum large, the words between them small and in the reader's language. */
function Figure({ values, suffix }: { values: string[]; suffix: string }) {
  const parts = new Intl.ListFormat(locale(), { type: 'conjunction' }).formatToParts(values);
  // A comma stays with the figure before it, a word goes with the figure after it: a narrow
  // line breaks between them.
  const joint = (value = '') => /^([,、]?) ?(.*?) ?$/.exec(value)!;
  const when = <span className="cost-when">{suffix}</span>;
  // Chinese says when before how much.
  const lead = locale() === 'zh-CN';
  // Running text, not flex: a comma must stay against its figure when there are three.
  return (
    <p className="answer cost-answer">
      {lead && when}{' '}
      {parts.map(
        (part, index) =>
          part.type === 'element' && (
            <Fragment key={index}>
              <span className="nowrap">
                {joint(parts[index - 1]?.value)[2] && (
                  <span className="muted">
                    {joint(parts[index - 1].value)[2]}
                    {'\u00a0'}
                  </span>
                )}
                <strong>{part.value}</strong>
                {joint(parts[index + 1]?.value)[1]}
              </span>{' '}
            </Fragment>
          ),
      )}
      {!lead && when}
    </p>
  );
}

/** "Dec 14 – 20": the days from one midnight up to another. */
const dayRange = (start: number, end: number) =>
  new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' })
    .formatRange(start, end - 1)
    // Chinese ranges come as "12/14 – 12/20", and as "2025/12/29 – 2026/1/4" over New Year,
    // beside dates that are written out.
    .replace(/(\d{4})\/(?=\d+\/)/g, '$1年')
    .replace(/(\d+)\/(\d+)/g, '$1月$2日');

/** "$50": the end of a scale is a round number, and says no cents. */
const scale = (currency: string) => (value: number) =>
  money(value, currency).replace(/[.,]00(?!\d)/, '');

/** The words for what came before; those of 7 days name them. */
const BEFORE: Partial<Record<Range, MessageKey>> = {
  '24h': 'usage.beforeDay',
  week: 'usage.beforeWeek',
  lastweek: 'usage.weekBefore',
  month: 'usage.beforeMonth',
  lastmonth: 'usage.monthBefore',
};

/** What runs now costs by the hour, what the period before cost, and that both are estimates. */
function Now({
  ctx,
  currencies,
  total,
  read,
  before,
  since,
  over,
}: {
  ctx: Ctx;
  currencies: string[];
  /** This period, to say how much more or less it is than the one before. */
  total?: UsageTotal;
  /** How much of it was read, from 0 to 1. */
  read: number;
  before?: NonNullable<ReturnType<typeof earlierTotal>>;
  /** Where the record begins inside this period, once what came before was looked for. */
  since?: string | false;
  /** The period has ended: what runs now is not part of it. */
  over: boolean;
}) {
  const spend = ctx.data.summary.spend;
  const unpriced = !!spend?.unpriced.length;
  // Of machines that never answered, not even whether they run is known.
  const unread = !ctx.data.instances.some(
    (item) => item.observed_at || instanceLifecycle(item.state) === 'held',
  );
  const rates = Object.entries(spend?.applies ? spend.rates : {})
    .sort(([a], [b]) => currencies.indexOf(a) - currencies.indexOf(b))
    .map(([currency, rate]) => money(rate, currency));
  const now = over
    ? ''
    : rates.length
      ? t('usage.now', { rates: listText(rates) })
      : spend?.applies
        ? t(!unpriced ? 'usage.nowNone' : unread ? 'usage.nowUnread' : 'usage.nowUnknown')
        : '';
  const was = before && {
    spend: listText(
      currencies
        .filter((currency) => before.total.spend[currency])
        .map((currency) => {
          const amount = before.total.spend[currency];
          const percent = (factor: number) =>
            Math.round((((total?.spend[currency] ?? 0) * factor) / amount - 1) * 100);
          const change = percent(1);
          const spent = money(amount, currency);
          if (!total?.spendKnown) return spent;
          // What only the hours that were not read explain is no saving, and no extra.
          const evened = percent(before.read / read);
          if (Math.max(Math.abs(change), Math.abs(evened)) < 3) return t('usage.same', { spent });
          return change * evened > 0
            ? t(`usage.${change > 0 ? 'up' : 'down'}${over ? '.over' : ''}`, {
                spent,
                percent: Math.abs(change),
                period: midSentence(t(RANGE_LABELS[before.range])),
              })
            : spent;
        }),
    ),
  };
  const known = was?.spend && BEFORE[before!.range];
  const earlier = known
    ? t(known, was)
    : (was?.spend &&
        t('usage.beforeDays', {
          ...was,
          count: DAYS[before!.range as keyof typeof DAYS],
          date: unbroken(formatDate(new Date(before!.end - 1), { month: 'short', day: 'numeric' })),
        })) ||
      (since && t('usage.noBefore', { date: since }));
  return (
    <>
      {(now || earlier) && <p>{sentences(now, earlier)}</p>}
      <p className="meta">{t('usage.estimate')}</p>
    </>
  );
}

/** What was spent in one currency; null where nobody looked and no machine is known to have run. */
const spentIn = (value: UsageTotal, currency: string) =>
  value.spend[currency] ?? (value.spendKnown && value.observed ? 0 : null);

/** Whether more of this hour or day went unread than lies between two readings. */
function partlyRead({ observed }: UsageTotal, { start, end }: Slot) {
  const seconds = (end - start) / 1000;
  return seconds - observed > Math.max(600, seconds * 0.01);
}

/** Chinese sentences follow one another without a space. */
const sentences = (...said: (string | false | undefined)[]) =>
  said.filter(Boolean).join(locale() === 'en' ? ' ' : '');

/** What is in none of the sums, in small under the bars. */
function Uncounted({
  ctx,
  missing,
  unread,
  machines,
}: {
  ctx: Ctx;
  missing: ReturnType<typeof missingDays>;
  /** Some of the time was not read, and its sums hold what ran on meanwhile. */
  unread: boolean;
  /** Those without a price, in words. */
  machines: string;
}) {
  // Many gaps are one sentence of their own, above.
  const gaps =
    missing.length > 0 &&
    missing.length < 4 &&
    t('usage.daysMissing', {
      dates: listText(missing.map((run) => dayRange(run.start, run.end))),
    });
  // A cluster has no price: its hours are in no sum here.
  const clusters = ctx.groups.some((group) => group.kind === 'cluster') && t('usage.noClusters');
  const said = sentences(gaps, unread && t('usage.unread'), clusters, machines);
  return (
    said && (
      <p className="meta">
        <Named>{said}</Named>
      </p>
    )
  );
}

/** Which running machines no list of GPU-hours holds, and what the lists cannot tell. */
function uncountedHours(ctx: Ctx) {
  const machines = runningMachines(ctx);
  const unread = new Set(ctx.data.summary.unmeasured.map(({ subject }) => subject.id));
  const unknown = machines.filter((item) => unread.has(item.id)).map((item) => item.name);
  const nodes = machines.filter((item) => item.same_node);
  return [
    unknown.length > 0 && t('usage.hoursUnknown', { names: listText(unknown) }),
    ...nodes.map((item) =>
      t('usage.hoursNode', { name: item.name, cluster: item.same_node!.cluster_name }),
    ),
    // A key reads all the machines of its account, whoever started them.
    machines.some((item) => !item.manual && item.metrics_scope !== 'host_visible') &&
      t('usage.startedBy'),
  ];
}

/** The one line about why a total may be higher. */
function Missing({ ctx }: { ctx: Ctx }) {
  const { unmeasured, spend } = ctx.data.summary;
  const silent = [...unmeasured, ...(spend?.unpriced ?? [])].filter(
    (item) => item.subject.kind === 'source',
  );
  const items = silent.length ? silent : unmeasured;
  return items.length ? (
    <PartialNote ctx={ctx} items={items} />
  ) : (
    <p className="partial-note">{t('usage.gapNote')}</p>
  );
}

/** The machines that run now, as far as their connection is in use. */
function runningMachines(ctx: Ctx) {
  return ctx.data.instances.filter((item) => {
    if (instanceLifecycle(item.state) !== 'held') return false;
    const source = ctx.data.sources.find((each) => each.id === item.source_id);
    return !!item.manual || !!source?.enabled;
  });
}

/** One bar for each hour or day, from what `read` takes of its total. */
function bars(
  data: UsageRollups,
  slots: Slot[],
  range: Range,
  read: (total: UsageTotal) => [value: number | null, text: string],
): Bar[] {
  const hourly = range === '24h';
  const last = slots.filter((slot) => slot.end > slot.start).length - 1;
  return slots.map((slot, index) => {
    const future = slot.end <= slot.start;
    const total = usageTotal(data, slot.start, slot.end);
    const [value, text] = total.observed || total.spendKnown ? read(total) : [null, ''];
    const today = !hourly && !isOver(range) && index === last;
    // A day that lost some hours would pass for a cheap day; the daily figures mark the same ones.
    const gap = partlyRead(total, slot);
    const time = slotName(slot, hourly, today);
    // The hour under way is shorter than its neighbours: its figure is not a rate that fell.
    const name = hourly && index === last ? t('usage.sinceHour', { time }) : time;
    return {
      key: slot.label.getTime(),
      future,
      value,
      text: value === null ? t('chart.noData') : text,
      name,
      // Every sixth hour, or every day of a week; 30 days name each seventh day back from
      // today.
      tick: hourly
        ? index % 6 === 0
          ? clockTime(slot.label.getTime())
          : undefined
        : range === 'month' || range === 'lastmonth'
          ? // The period names the month: the 1st and each seventh day after it need no more.
            index % 7 === 0
            ? formatDate(slot.label, { day: 'numeric' })
            : undefined
          : today
            ? t('chart.range.day')
            : slots.length <= 7
              ? formatDate(slot.label, { weekday: 'short' })
              : (last - index) % 7 === 0
                ? formatDate(slot.label, { month: 'short', day: 'numeric' })
                : undefined,
      gap,
    };
  });
}

function slotName(slot: Slot, hourly: boolean, today = false) {
  if (hourly) return clockTime(slot.label.getTime());
  if (today) return t('chart.range.day');
  return formatDate(slot.label, { weekday: 'short', month: 'short', day: 'numeric' });
}

interface Machine {
  item: Instance;
  price: number | null;
  /** Its part of the period's recorded spend; null without a price or a history. */
  cost: number | null;
  duration: string;
  /** How old the listing is, when it is no longer current. */
  asOf: string | null;
  /** The provider said when it started; else it may have run longer than seen. */
  exact: boolean;
}

/** A machine that runs now, with what is known about this run. */
function machine(ctx: Ctx, item: Instance): Machine {
  const source = ctx.data.sources.find((each) => each.id === item.source_id);
  const run = runningHours(item, source);
  const current = item.manual || (!!source && sourceHasData(source, 'instances'));
  return {
    item,
    price: runningPrice(item),
    cost: null,
    duration: run ? runDuration(run.hours) : '',
    exact: run?.origin === 'provider',
    asOf: current ? null : (source?.last_success ?? null),
  };
}

/**
 * Split a platform's spend over the machines that run now, so that its rows add up to its
 * total. Each takes its price for the hours since it started; one whose start is unknown takes
 * at most what the others leave for the recorded hours. The rest was spent on machines now gone.
 */
function split(machines: Machine[], data: UsageRollups, key: string, from: number, now: number) {
  const left = { ...usageTotal(data, from, now, key).spend };
  const priced = machines.filter(({ price, item }) => price !== null && item.currency);
  const started = ({ item }: Machine) => Date.parse(runningSince(item)?.at ?? '');
  const shares = new Map<string, number>();
  for (const known of [true, false])
    for (const each of priced) {
      const start = started(each);
      if (Number.isFinite(start) !== known) continue;
      const end = each.asOf ? Date.parse(each.asOf) : now;
      const hours = known
        ? Math.max(0, end - Math.max(from, start)) / HOUR
        : usageTotal(data, from, now, key).observed / 3600;
      const currency = each.item.currency!;
      const cost = Math.min(each.price! * hours, left[currency] ?? 0);
      left[currency] = (left[currency] ?? 0) - cost;
      shares.set(each.item.id, cost);
    }
  return {
    machines: machines.map((each) => ({ ...each, cost: shares.get(each.item.id) ?? null })),
    left,
  };
}

/** One line under a platform: a machine, or what no known machine explains. */
interface Line {
  key: string;
  name: string;
  /** What is said of it before its hours, and after them. */
  what: ReactNode[];
  after?: string;
  hours: number | null;
  money: [currency: string, amount: number][];
  /** A machine that runs now opens its panel. */
  item?: Instance;
  ended?: boolean;
}

/**
 * What a platform's row opens to: the machines that run now, those that ran in the period and
 * are gone, and last what no known machine explains.
 */
function breakdown(
  ctx: Ctx,
  recorded: UsageBreakdowns['machine'],
  total: UsageTotal | undefined,
  running: Machine[],
  left: Record<string, number>,
  key: string,
  from: number,
  now: number,
  over: boolean,
): Line[] {
  const used = (id: string) => recorded && usageTotal(recorded, from, now, id);
  const lines: Line[] = running.map((entry) => ({
    key: entry.item.id,
    name: entry.item.name,
    what: facts(entry, over),
    hours: used(entry.item.id)?.gpuHours ?? null,
    money: entry.cost === null ? [] : [[entry.item.currency!, entry.cost]],
    item: entry.item,
  }));
  const listed = new Set(running.map(({ item }) => item.id));
  const dearest = (each: UsageTotal) => Math.max(0, ...Object.values(each.spend));
  const gone = Object.entries(recorded?.machines ?? {})
    .filter(([id, machine]) => machine.group === key && !listed.has(id))
    .map(([id, machine]) => ({ id, machine, spent: used(id)! }))
    .sort(
      (a, b) =>
        dearest(b.spent) - dearest(a.spent) || (b.spent.gpuHours ?? 0) - (a.spent.gpuHours ?? 0),
    );
  // What the running ones leave is shared by the rest, so that the lines still add up.
  for (const { id, machine, spent } of gone) {
    const money = Object.entries(spent.spend).flatMap(([currency, cost]): Line['money'] => {
      const share = Math.min(cost, left[currency] ?? 0);
      left[currency] = (left[currency] ?? 0) - share;
      return share >= 0.005 ? [[currency, share]] : [];
    });
    if (!spent.gpuHours && !money.length) continue;
    // One that is listed still, but in no known state, has not been seen to end.
    const still = ctx.data.instances.find((item) => item.id === id);
    const date = formatDate(new Date(machine.last), { month: 'short', day: 'numeric' });
    lines.push({
      key: id,
      name: machine.name,
      what: [gpuText(machine) ?? '', spent.spendKnown ? '' : t('usage.noPrice')],
      after:
        still && instanceLifecycle(still.state) !== 'not_held'
          ? machineState(still)
            ? stateName(machineState(still)!)
            : t('machine.stateUnknown')
          : t('usage.endedOn', { date }),
      hours: spent.gpuHours,
      money,
      ended: true,
    });
  }
  if (!lines.length) return lines;
  const hours = (total?.gpuHours ?? 0) - lines.reduce((sum, line) => sum + (line.hours ?? 0), 0);
  // A sliver of the hours or the money is rounding between readings, not another machine.
  const unexplained = Object.entries(total?.spend ?? {}).flatMap(
    ([currency, sum]): Line['money'] =>
      left[currency] > Math.max(0.05, sum * 0.03) ? [[currency, left[currency]]] : [],
  );
  const more = hours > Math.max(0.5, (total?.gpuHours ?? 0) * 0.01);
  if (more || unexplained.length)
    lines.push({
      key: '',
      name: t('usage.unexplained'),
      what: [],
      hours: more ? hours : null,
      money: unexplained,
    });
  return lines;
}

/** Each line's figures in the steps its platform's are shown in, so that what is shown adds up. */
function rounded(lines: Line[], total: UsageTotal | undefined) {
  let hours = lines.map((line) => line.hours ?? 0);
  if (total?.gpuHours != null) hours = tenths(hours, total.gpuHours);
  const said: string[][] = lines.map(() => []);
  for (const [currency, sum] of Object.entries(total?.spend ?? {})) {
    const parts = lines.map((line) => new Map(line.money).get(currency));
    shares(
      parts.map((part) => part ?? 0),
      Math.round(sum * 100),
    ).forEach((value, index) => {
      if (parts[index] !== undefined) said[index].push(money(value / 100, currency));
    });
  }
  return lines.map((line, index) => ({
    ...line,
    what: joined([...line.what, hours[index] && hoursText(hours[index]), line.after]),
    money: said[index].join(' · '),
  }));
}

/** What a platform is called, also once its connection is gone. */
const groupName = (ctx: Ctx, key: string) =>
  findGroup(ctx.groups, key)?.label ??
  t('usage.removedGroup', { name: key.replace(/^platform:/, '') });

/**
 * Where the money went: a row a platform, which opens to what runs on it. With nothing priced
 * the rows are GPU-hours instead; whose hours they were stands under GPU use.
 */
function Spending({
  ctx,
  data,
  recorded,
  running,
  over,
  from,
  now,
  currencies,
}: {
  ctx: Ctx;
  data?: UsageRollups;
  recorded?: UsageBreakdowns['machine'];
  running: Instance[];
  over: boolean;
  from: number;
  now: number;
  currencies: string[];
}) {
  useClock();
  const keys = new Set(
    (data?.buckets ?? [])
      .filter((bucket) => Date.parse(bucket.end) > from)
      .flatMap((bucket) => Object.keys(bucket.groups)),
  );
  const paidPage = currencies.length > 0;
  for (const item of running)
    if (runningPrice(item) !== null || paidPage) keys.add(instanceGroupKey(item, ctx.data.sources));
  const unpriced = new Set(
    (ctx.data.summary.spend?.unpriced ?? []).flatMap(({ subject }) =>
      subject.kind === 'instance' ? [subject.id] : [],
    ),
  );
  const listed = [...keys];
  const totals =
    data &&
    partsOf(
      daysTotal(data, from, now),
      listed.map((key) => usageTotal(data, from, now, key)),
    );
  const rows = listed
    .map((key, index) => {
      const total = totals?.[index];
      const here = running
        .filter((item) => instanceGroupKey(item, ctx.data.sources) === key)
        .map((item) => machine(ctx, item));
      const { machines, left } = data
        ? split(here, data, key, from, now)
        : { machines: here, left: {} };
      machines.sort(
        (a, b) =>
          (b.cost ?? -1) - (a.cost ?? -1) ||
          (b.price ?? -1) - (a.price ?? -1) ||
          a.item.name.localeCompare(b.item.name),
      );
      const paid = currencies.filter((currency) => (total?.spend[currency] ?? 0) > 0);
      const lines = breakdown(ctx, recorded, total, machines, left, key, from, now, over);
      return { key, total, machines, paid, lines };
    })
    .filter(
      ({ total, machines, paid, lines }) =>
        paid.length ||
        (!paidPage && total?.observed && total.gpuHours !== 0) ||
        // What runs now is listed whatever it costs: the count agrees with GPUs.
        (!over && machines.length > 0) ||
        machines.some(({ item, price }) => price !== null || unpriced.has(item.id)) ||
        lines.some((line) => line.ended && line.hours),
    )
    .sort((a, b) => {
      const rank = (row: typeof a) =>
        row.paid.length ? currencies.indexOf(row.paid[0]) : currencies.length;
      return (
        rank(a) - rank(b) ||
        (b.total?.spend[b.paid[0]] ?? 0) - (a.total?.spend[a.paid[0]] ?? 0) ||
        (b.total?.gpuHours ?? -1) - (a.total?.gpuHours ?? -1)
      );
    });
  const most = Math.max(0, ...rows.map((row) => row.total?.gpuHours ?? 0));
  if (!rows.length) return null;
  return (
    <Panel title={t('usage.wentOn')}>
      <ul className={`spend-list${paidPage ? ' spend-paid' : ''}`}>
        {rows.map(({ key, total, machines, paid, lines }) => {
          const idle = over ? 0 : lowUseInstances(machines.map(({ item }) => item)).length;
          const headline =
            !over && machines.length > 0 && t('usage.runningNow', { count: machines.length });
          // Nothing read is not nothing used.
          const hours = total?.gpuHours === 0 && total.gpuPartial ? null : total?.gpuHours;
          const used = hours != null && hoursText(hours);
          const row = (
            <>
              <span className="spend-name">
                <strong>{groupName(ctx, key)}</strong>
                {(headline || (paidPage && !!hours)) && (
                  <small className="meta">
                    {joined([
                      paidPage && !!hours && used,
                      headline,
                      idle > 0 && (
                        <span className="amber-text">{t('usage.idleCount', { count: idle })}</span>
                      ),
                    ])}
                  </small>
                )}
              </span>
              <span className={`spend-money${paid.length ? '' : ' meta'}`}>
                {!paid.length &&
                  lines.length > 0 &&
                  machines.every(({ price }) => price === null) &&
                  t('usage.noPrice')}
                {paid.map((currency, index) => (
                  <span key={currency}>
                    {index > 0 && ' · '}
                    {money(total!.spend[currency], currency)}
                  </span>
                ))}
              </span>
              {!paidPage && (
                <>
                  <span className="spend-hours meta">
                    {used || (!!total?.observed && t('status.unknown'))}
                  </span>
                  <span className="spend-track" aria-hidden="true">
                    <i style={{ width: `${most ? ((hours ?? 0) / most) * 100 : 0}%` }} />
                  </span>
                </>
              )}
            </>
          );
          return (
            <li key={key}>
              {lines.length ? (
                <details>
                  <summary className="spend-row">{row}</summary>
                  <ul className="list spend-machines">
                    {rounded(lines, total).map((line) => {
                      const said = (
                        <>
                          <span>{line.name}</span>
                          <span className="item-what meta">{line.what}</span>
                          <span className="item-end">{line.money}</span>
                        </>
                      );
                      return (
                        <li key={line.key} className="item">
                          {line.item ? (
                            <button
                              type="button"
                              className="item-open"
                              data-detail-key="instance"
                              data-detail-id={line.item.id}
                              onClick={() => ctx.openInstance(line.item!)}
                            >
                              {said}
                            </button>
                          ) : (
                            <div className="item-open">{said}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : (
                <div className="spend-row">{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** What is said of a running machine: its price and, now, since when it has run. */
function facts({ item, price, duration, exact, asOf }: Machine, over: boolean): ReactNode[] {
  const idle = !over && lowUseInstances([item]).length > 0;
  return [
    idle && t('cloud.idleFor', { duration: lowUseDuration(item.low_use!.covered_minutes) }),
    // Two GPUs for three hours are six GPU-hours: without their number the hours look wrong.
    gpuText(item),
    price === null
      ? t('usage.noPrice')
      : t('usage.hourlyRate', { price: money(price, item.currency!) }),
    item.price_origin === 'user' && t('usage.yourPrice'),
    // What it does now is not part of a period that is over.
    !over && duration && t(exact ? 'usage.running' : 'usage.seenRunning', { duration }),
    !over && !duration && price !== null && t('usage.startUnknown'),
    !over && asOf && t('usage.asOf', { time: relativeTime(asOf) }),
  ];
}

/** How busy the GPUs were over the period, and whose GPU-hours they were. */
function GpuUse({
  ctx,
  history,
  from,
  now,
  recorded,
  over,
  end,
  onPage,
}: {
  ctx: Ctx;
  history: HistoryResponse;
  over: boolean;
  from: number;
  now: number;
  recorded: boolean;
  end: string;
  onPage?: (direction: -1 | 1) => void;
}) {
  const section = useRef<HTMLElement>(null);
  // Its keys can lead to a period without a record, where it is not drawn: the choice of period
  // then takes the focus, not the page.
  useLayoutEffect(() => {
    const own = section.current;
    return () => {
      if (own?.contains(document.activeElement))
        document.querySelector<HTMLElement>('.cost-period [aria-selected="true"]')?.focus();
    };
  }, []);
  const [choice, setChoice] = useRouteParam('by', 'login');
  const { chart, breakdowns } = history;
  // Utilization says how busy; where nothing reports it, the GPUs in use still do.
  const series =
    chart?.series.find(
      (item) => item.id === 'utilization' && item.buckets.some((bucket) => bucket.value !== null),
    ) ??
    chart?.series.find((item) => item.id === 'allocation') ??
    chart?.series[0];
  // The server's window is hours long; the period starts at midnight. An older window, moved to
  // with the keys or an old link, is shown as it came.
  let view: ChartData | undefined;
  if (chart && series) {
    // Told apart by what was loaded, not by the address, so the plot keeps focus between windows.
    const live = chart.end === chart.as_of;
    const left = live ? Math.max(from, Date.parse(chart.start)) : Date.parse(chart.start);
    const start = new Date(left).toISOString();
    const buckets = series.buckets
      .filter((bucket) => Date.parse(bucket.end) > left)
      .map((bucket) => (Date.parse(bucket.start) < left ? { ...bucket, start } : bucket));
    view = { ...chart, start, series: [{ ...series, buckets }] };
  }
  const keys = (rollups: UsageRollups) => [
    ...new Set(
      rollups.buckets
        .filter((bucket) => Date.parse(bucket.end) > from)
        .flatMap((bucket) => Object.keys(bucket.groups)),
    ),
  ];
  // Accounts are offered only when a scheduler reported one in this period.
  const accounts = breakdowns ? keys(breakdowns.account) : [];
  const by = choice === 'account' && accounts.length ? 'account' : 'login';
  const group = (key: string) =>
    findGroup(ctx.groups, key)?.label ??
    t('usage.removedGroup', { name: key.replace(/^platform:/, '') });
  const label = (key: string) => {
    if (by === 'account') {
      const cut = key.indexOf('/');
      return `${group(key.slice(0, cut))} · ${key.slice(cut + 1)}`;
    }
    // A login is a source; a machine added by hand has none and keeps its platform's name.
    const source = ctx.data.sources.find((item) => item.id === key);
    return source ? sourceLabel(ctx.groups, source) : group(key);
  };
  const items =
    breakdowns && recorded
      ? (by === 'account' ? accounts : keys(breakdowns.login)).flatMap((key) => {
          const total = usageTotal(breakdowns[by], from, now, key);
          // Nothing used is not a row; never measured is, as unknown.
          return total.gpuHours === 0 || !total.observed
            ? []
            : [{ key, label: label(key), value: total.gpuHours }];
        })
      : [];
  // The hours of machines, which no account is charged for, so that both lists add up alike.
  const listed = items.reduce((sum, item) => sum + (item.value ?? 0), 0);
  const rest = (usageTotal(history.rollups, from, now).gpuHours ?? 0) - listed;
  const machines = by === 'account' && items.length > 0 && rest >= 1;
  if (machines) items.push({ key: '', label: t('usage.noAccount'), value: rest });
  const clusterOf = (key: string) =>
    by === 'account'
      ? key.split('/')[0]
      : (ctx.data.sources.find((source) => source.id === key)?.cluster_id ?? key);
  // Both lists share out the same hours of each cluster, which add up as the days are shown.
  const groups = keys(history.rollups);
  const whole = daysTotal(history.rollups, from, now).gpuHours ?? 0;
  const shown = tenths(
    groups.map((key) => usageTotal(history.rollups, from, now, key).gpuHours ?? 0),
    whole,
  );
  const clusters = Object.fromEntries(groups.map((key, index) => [key, shown[index]]));
  if (machines) {
    const charged = new Set(accounts.map(clusterOf));
    clusters[''] = shown.reduce(
      (sum, own, index) => (charged.has(groups[index]) ? sum : sum + own),
      0,
    );
  }
  tenthsWithin(
    items.map(({ key, value }) => ({ cluster: clusterOf(key), hours: value ?? 0 })),
    clusters,
  ).forEach((value, index) => {
    if (items[index].value != null) items[index].value = value;
  });
  if (!view && !items.length) return null;
  return (
    <section className="panel cost-use" ref={section}>
      {view && (
        <div>
          <Chart
            data={view}
            title={t(series?.id === 'utilization' ? 'usage.machineUse' : 'usage.gpuUse')}
            onPage={onPage}
            onRange={(range) => setRouteParams({ range, end: null })}
          />
          {series?.id === 'utilization' && (
            <>
              <p className="meta">{t('usage.measuredOnly')}</p>
              {!over && <NotMeasured instances={ctx.data.instances} />}
            </>
          )}
          {end && (
            <p className="panel-header cost-window meta">
              {compactRange(view.start, view.end)}
              <button
                type="button"
                className="button"
                onClick={() => {
                  section.current?.querySelector<HTMLElement>('.chart-plot')?.focus();
                  setRouteParams({ end: null });
                }}
              >
                {t('chart.latest')}
              </button>
            </p>
          )}
        </div>
      )}
      {items.length > 0 && (
        <div className="cost-by">
          <header className="panel-header">
            <h3>{t(by === 'account' ? 'usage.byAccount' : 'usage.byLogin')}</h3>
            {accounts.length > 0 && (
              <div className="segmented">
                <Chips
                  label={t('usage.gpuHours')}
                  value={by}
                  onChange={setChoice}
                  options={[
                    { value: 'login', label: t('connection.path') },
                    { value: 'account', label: t('job.account') },
                  ]}
                />
              </div>
            )}
          </header>
          <RankedBars format={gpuHours} items={items} />
          <p className="meta">
            <Named>{sentences(t('usage.byLogin.hint'), ...uncountedHours(ctx))}</Named>
          </p>
        </div>
      )}
    </section>
  );
}

/** The period as numbers, for who wants to read or copy them. */
function DailyFigures({
  name: groupName,
  data,
  slots,
  hourly,
  currencies,
  clusters,
  total,
}: {
  /** What the page calls a platform. */
  name: (key: string) => string;
  data: UsageRollups;
  slots: Slot[];
  hourly: boolean;
  currencies: string[];
  /** The hours are clusters' too, which cost no money here. */
  clusters: boolean;
  total: UsageTotal;
}) {
  const rows = mergeUnrecordedDays(
    slots.filter((slot) => slot.end > slot.start),
    data,
  );
  const name = (slot: Slot) => {
    // Unrecorded days collapse into one row that names both ends.
    const last = new Date(slot.end - 1);
    const first = slotName(slot, hourly);
    const next = new Date(slot.label);
    if (hourly) next.setHours(next.getHours() + 1);
    else next.setDate(next.getDate() + 1);
    return slot.end > next.getTime()
      ? `${first} – ${slotName({ ...slot, label: last }, hourly)}`
      : first;
  };
  // The last row is the figure at the head of the page, and what the rows above it add up to.
  const totals = hourly
    ? partsOf(
        total,
        rows.map((slot) => usageTotal(data, slot.start, slot.end)),
      )
    : rows.map((slot) => daysTotal(data, slot.start, slot.end));
  /** How much of the row's time was read, where some of it was not. */
  const covered = (value: UsageTotal, slot: Slot) =>
    (value.observed > 0 || value.spendKnown) &&
    partlyRead(value, slot) &&
    t('usage.coverage', {
      percent: Math.floor((value.observed / (slot.end - slot.start)) * 100_000),
    });
  const cells = (value: UsageTotal) => {
    const unknown = (
      <span className="muted">{t(value.observed ? 'status.unknown' : 'chart.noData')}</span>
    );
    return (
      <>
        {currencies.map((currency) => (
          <td key={currency} className="num">
            {spentIn(value, currency) === null
              ? unknown
              : money(spentIn(value, currency), currency)}
          </td>
        ))}
        <td className="num">
          {value.observed && value.gpuHours !== null
            ? number(value.gpuHours, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
            : unknown}
        </td>
      </>
    );
  };
  function save() {
    const file = costCsv(data, rows, groupName);
    saveFile(file.name, new Blob([file.text], { type: 'text/csv;charset=utf-8' }));
  }
  return (
    <div className="cost-figures">
      <details className="panel cost-daily">
        <summary>{t(hourly ? 'usage.hourly' : 'usage.daily')}</summary>
        <div className="table-wrap" tabIndex={0} role="region" aria-label={t('usage.daily')}>
          <table className="table">
            <thead>
              <tr>
                <th>{t(hourly ? 'usage.col.hour' : 'usage.col.day')}</th>
                {currencies.map((currency) => (
                  <th key={currency} className="num">
                    {currency}
                  </th>
                ))}
                <th className="num">
                  <Named>
                    {t(currencies.length && clusters ? 'usage.gpuHours.all' : 'usage.gpuHours')}
                  </Named>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((slot, index) => (
                <tr key={slot.start}>
                  <th scope="row">
                    {name(slot).replace(/(?<=[a-z]) (?=\d)/g, '\u00a0')}{' '}
                    {covered(totals[index], slot) && (
                      <small className="meta nowrap">{covered(totals[index], slot)}</small>
                    )}
                  </th>
                  {cells(totals[index])}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">
                  <strong>{t('usage.col.total')}</strong>
                </th>
                {cells(total)}
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
      <button type="button" className="button" onClick={save}>
        {t('usage.saveCsv')}
      </button>
    </div>
  );
}
