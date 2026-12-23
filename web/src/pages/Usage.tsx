import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useClock } from '../ui/clock';
import { ClockText } from '../data/ClockText';
import { api } from '../api';
import { errorText, t } from '../i18n';
import {
  money,
  runningPrice,
  sourceHasData,
  calendarDate,
  clockTime,
  costThisRun,
  runDuration,
  runningHours,
} from '../domain';
import { findGroup, sourceLabel } from '../groups';
import { Chips, Empty, Panel, RankedBars, Stat } from '../ui';
import { setRouteParams, useRouteParam } from '../useRouteParam';
import { useRefresh } from '../refresh';
import { usageDays, usageTotal, mergeUnrecordedDays } from '../usage';
import type { UsageTotal } from '../usage';
import type { Instance, UsageBreakdowns, UsageRollups } from '../types';
import type { ChartData } from '../chart/types';
import { absoluteTime } from '../format';
import { HistoryPanel } from './HistoryPanel';
import type { Ctx } from './shared';
import { GpusInUse, UnmeasuredLinks } from './UnmeasuredLinks';

const HOUR = 3600000;
const RANGES = [
  { value: '24h', hours: 24 },
  { value: '7d', hours: 168 },
  { value: '30d', hours: 720 },
];
/** A figure that is not there: a quiet dash, so the largest type never announces missing data. */
const NONE = <span className="muted">—</span>;
/** The one quiet placeholder of a figure that has not arrived. */
const WAIT = <span className="data-skeleton usage-wait" aria-hidden="true" />;

type Figure = { label: string; value: ReactNode; unit?: string; wide?: boolean };

const rangeLabel = (hours: number) =>
  t(hours === 24 ? 'chart.range.day' : hours === 168 ? 'chart.range.week' : 'usage.month');

export function UsagePage({ ctx }: { ctx: Ctx }) {
  // With nothing connected every figure would be a dash: say what will be here instead.
  if (!ctx.data.sources.length && !ctx.data.instances.length)
    return (
      <Panel>
        <Empty
          title={t('usage.empty')}
          text={t('usage.emptyHint')}
          action={
            !ctx.readOnly && (
              <button className="button primary" onClick={() => ctx.configure()}>
                {t('usage.addSource')}
              </button>
            )
          }
        />
      </Panel>
    );
  return <UsageLive key={String(ctx.demo)} ctx={ctx} />;
}

/** Priced instances now: one row each, the drawer has the rest. */
function InstanceCosts({ ctx, items }: { ctx: Ctx; items: Instance[] }) {
  return (
    <div className="table-wrap">
      {/* Money and time need their labels: a narrow card keeps them above each value. */}
      <table data-detail-list className="table stack-on-phone">
        <thead>
          <tr>
            <th>{t('cloud.col.instance')}</th>
            <th className="num">{t('usage.col.rate')}</th>
            <th className="num">{t('usage.col.runningFor')}</th>
            <th className="num">{t('usage.col.costSoFar')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              data-detail-key="instance"
              data-detail-id={item.id}
              className="clickable"
              tabIndex={0}
              onClick={() => ctx.openInstance(item)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') ctx.openInstance(item);
              }}
            >
              <td>
                <strong>{item.name}</strong>
              </td>
              <td className="num" data-label={t('usage.col.rate')}>
                {t('usage.hourlyRate', { price: money(runningPrice(item), item.currency) })}
              </td>
              <ClockText>
                {() => {
                  const source = ctx.data.sources.find((row) => row.id === item.source_id);
                  const run = runningHours(item, source);
                  const cost = costThisRun(item, source);
                  // Seen running (not reported by the provider): a lower bound.
                  const lower = run?.origin !== 'provider' ? '≥ ' : '';
                  return (
                    <>
                      <td className="num" data-label={t('usage.col.runningFor')}>
                        {run ? lower + runDuration(run.hours) : '—'}
                      </td>
                      <td className="num" data-label={t('usage.col.costSoFar')}>
                        {cost == null ? '—' : (lower || '≈ ') + money(cost, item.currency, !!lower)}
                      </td>
                    </>
                  );
                }}
              </ClockText>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type HistoryResponse = { chart?: ChartData; rollups: UsageRollups; breakdowns?: UsageBreakdowns };

/** The history of the chosen range, around the current figures the dashboard already has. */
function UsageLive({ ctx }: { ctx: Ctx }) {
  const [range] = useRouteParam('range', '24h');
  // Keep old bookmarked ranges readable; new controls always write units.
  const hours =
    RANGES.find((item) => item.value === range)?.hours ??
    { '24': 24, '72': 168, '168': 168, '3d': 168 }[range] ??
    24;
  const [result, setResult] = useState<
    (HistoryResponse & { week: UsageRollups; hours: number }) | null
  >(null);
  const [failed, setFailed] = useState<{ at: string; reason: unknown } | null>(null);
  const [end, setEnd] = useRouteParam('end');
  const previousButton = useRef<HTMLButtonElement>(null);
  const [settledRange, setSettledRange] = useState('');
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
  const latest = ctx.data.history.at(-1)?.at;
  const chartRequest = `/history?hours=${hours}&rollup=1&breakdown=1&chart=1&demo=${ctx.demo}${end ? `&end=${encodeURIComponent(end)}` : ''}`;
  const readHistory = useCallback(() => {
    const id = ++requestId.current;
    loading.current = true;
    const selected = api<HistoryResponse>(chartRequest);
    const week =
      hours >= 168
        ? selected
        : api<HistoryResponse>(`/history?hours=168&rollup=1&demo=${ctx.demo}`);
    return Promise.all([selected, week])
      .then(([value, week]) => {
        if (id === requestId.current) {
          setResult({ ...value, week: week.rollups, hours });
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
          setSettledRange(chartRequest);
        }
      });
  }, [hours, ctx.demo, chartRequest]);
  useEffect(() => {
    void readHistory();
    return invalidateRequests;
  }, [readHistory, latest, retry, invalidateRequests]);
  useRefresh(readHistory);
  function pageWindow(direction: -1 | 1, fromButton = false) {
    if (!result?.chart || (direction === 1 && !end)) return;
    const next = Date.parse(result.chart.end) + hours * HOUR;
    const latest = direction === 1 && next >= Date.parse(result.chart.as_of);
    if (latest && fromButton) previousButton.current?.focus();
    setEnd(direction === -1 ? result.chart.start : latest ? '' : new Date(next).toISOString());
  }
  const failure = failed && (
    <Empty
      title={`${t('chart.failed')} · ${errorText(failed.reason, 'chart.failed')} · ${absoluteTime(failed.at)}`}
      action={
        <button className="button small" onClick={() => setRetry(retry + 1)}>
          {t('usage.retry')}
        </button>
      }
    />
  );
  return (
    <>
      {!ctx.demo && !end && result?.chart && (
        <HistoryClock bucketSeconds={result.chart.bucket_seconds} onBucket={refreshChart} />
      )}
      <UsageHistory
        rollups={result?.rollups}
        week={result?.week}
        breakdowns={result?.breakdowns}
        hours={result?.hours ?? hours}
        ctx={ctx}
        notice={failure}
        range={
          // A time range is a small segmented control in the heading of the section it
          // governs: the today and seven-day totals sit above it, with their own periods.
          <div className="segmented">
            <Chips
              label={t('chart.range')}
              value={String(hours)}
              onChange={(value) =>
                setRouteParams({
                  range: RANGES.find((item) => item.hours === Number(value))!.value,
                  end: null,
                })
              }
              options={RANGES.map((item) => ({
                value: String(item.hours),
                label: rangeLabel(item.hours),
              }))}
            />
          </div>
        }
      >
        {result ? (
          <HistoryPanel
            busy={settledRange !== chartRequest}
            controls={
              result.chart && (
                <>
                  <button
                    className="icon-button"
                    type="button"
                    title={t(hours === 24 ? 'chart.previousHours' : 'chart.previousDays', {
                      count: hours === 24 ? hours : hours / 24,
                    })}
                    aria-label={t(hours === 24 ? 'chart.previousHours' : 'chart.previousDays', {
                      count: hours === 24 ? hours : hours / 24,
                    })}
                    ref={previousButton}
                    onClick={() => pageWindow(-1)}
                  >
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  <button
                    className="icon-button"
                    type="button"
                    title={t(hours === 24 ? 'chart.nextHours' : 'chart.nextDays', {
                      count: hours === 24 ? hours : hours / 24,
                    })}
                    aria-label={t(hours === 24 ? 'chart.nextHours' : 'chart.nextDays', {
                      count: hours === 24 ? hours : hours / 24,
                    })}
                    disabled={!end}
                    onClick={() => pageWindow(1, true)}
                  >
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                  {end && (
                    <button
                      className="button"
                      type="button"
                      onClick={() => {
                        previousButton.current?.focus();
                        setEnd('');
                      }}
                    >
                      {t('chart.latest')}
                    </button>
                  )}
                </>
              )
            }
            data={result.chart}
            onPage={pageWindow}
            onRange={(range) => setRouteParams({ range, end: null })}
          />
        ) : (
          !failure && (
            <div className="chart-loading data-skeleton" aria-busy="true">
              <p className="sr-only" role="status">
                {t('chart.loading')}
              </p>
            </div>
          )
        )}
      </UsageHistory>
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

function emptySpend(total: UsageTotal) {
  return t(
    !total.observed ? 'usage.notRecorded' : total.spendKnown ? 'usage.noSpend' : 'status.unknown',
  );
}

function spendText(total: UsageTotal, currency: string) {
  if (!total.observed || !total.spendKnown) return '—';
  return `${total.spendPartial ? '≥ ' : '≈ '}${money(total.spend[currency] ?? 0, currency, total.spendPartial)}`;
}

/** GPU-hours of the range for each login, or each scheduler account: who used the time. */
function UsageBy({
  breakdowns,
  start,
  end,
  ctx,
  format,
  currencies,
}: {
  currencies: string[];
  breakdowns: UsageBreakdowns;
  start: number;
  end: number;
  ctx: Ctx;
  format: (value: number, partial: boolean) => string;
}) {
  const [choice, setChoice] = useRouteParam('by', 'login');
  const keys = (data: UsageRollups) => [
    ...new Set(
      data.buckets
        .filter((bucket) => Date.parse(bucket.end) > start)
        .flatMap((bucket) => Object.keys(bucket.groups)),
    ),
  ];
  // Accounts are offered only when a scheduler reported one in this range.
  const accounts = keys(breakdowns.account);
  const by = choice === 'account' && accounts.length ? 'account' : 'login';
  const removed = (name: string) => t('usage.removedGroup', { name });
  const group = (key: string) =>
    findGroup(ctx.groups, key)?.label ?? removed(key.replace(/^platform:/, ''));
  const label = (key: string) => {
    if (by === 'account') {
      const cut = key.indexOf('/');
      return `${group(key.slice(0, cut))} · ${key.slice(cut + 1)}`;
    }
    // A login is a source; a machine added by hand has none and keeps its platform's name.
    const source = ctx.data.sources.find((item) => item.id === key);
    return source ? sourceLabel(ctx.groups, source) : group(key);
  };
  const rows = by === 'account' ? accounts : keys(breakdowns.login);
  return (
    <>
      <div className="usage-by">
        <h3>
          {t(by === 'account' ? 'usage.byAccount' : 'usage.byLogin')} ·{' '}
          {rangeLabel((end - start) / HOUR)}
        </h3>
        {accounts.length > 0 && (
          <div className="segmented">
            <Chips
              label={t('usage.gpuHours')}
              value={by}
              onChange={setChoice}
              options={[
                { value: 'login', label: t('sources.col.login') },
                { value: 'account', label: t('job.account') },
              ]}
            />
          </div>
        )}
      </div>
      {rows.length ? (
        <RankedBars
          format={format}
          items={rows.map((key) => {
            const total = usageTotal(breakdowns[by], start, end, key);
            const spent = total.spendKnown
              ? currencies.filter((currency) => currency in total.spend)
              : [];
            return {
              key,
              label: label(key),
              value: total.gpuHours,
              partial: total.gpuPartial,
              // Spend where a price was observed; no figure is not a claim of no cost.
              note: spent.map((currency) => spendText(total, currency)).join(' · '),
            };
          })}
        />
      ) : (
        <p>{t('usage.notRecorded')}</p>
      )}
    </>
  );
}

/**
 * The page's figures, spend first. Those of use now come from the dashboard and show at once;
 * the totals, the order of currencies and the daily tables wait for the history. Daily tables share the same hourly
 * server integrals as the today and seven-day totals.
 */
export function UsageHistory({
  rollups,
  week = rollups,
  breakdowns,
  hours,
  ctx,
  range,
  notice,
  children,
}: {
  /** Absent while the history is loading or has failed. */
  rollups?: UsageRollups;
  week?: UsageRollups;
  /** The same range by login and by account; absent, that section is left out. */
  breakdowns?: UsageBreakdowns;
  hours: number;
  ctx: Ctx;
  /** The control that picks the period of the chart and the daily tables. */
  range?: ReactNode;
  /** A failed refresh, above the figures it could not replace. */
  notice?: ReactNode;
  /** The chart of the same range. */
  children?: ReactNode;
}) {
  const [by] = useRouteParam('by');
  // Going back to the usual grouping clears the parameter; the tables stay open.
  const [tables, setTables] = useState(!!by);
  const summary = ctx.data.summary;
  const spend = summary.spend;
  const rates = spend?.applies ? spend.rates : {};
  const end = rollups ? Date.parse(rollups.end) : 0,
    start = end - hours * HOUR;
  const days = rollups ? usageDays(start, end) : [];
  const period = rangeLabel(hours);
  const weekEnd = week ? Date.parse(week.end) : 0;
  const today = new Date(weekEnd);
  today.setHours(0, 0, 0, 0);
  const weekFrom = weekEnd - 168 * HOUR;
  const todayTotal = week && usageTotal(week, today.getTime(), weekEnd);
  const weekTotal = week && usageTotal(week, weekFrom, weekEnd);
  // Until the week arrives, the order of the currencies is not known: no figure is shown yet.
  const waiting = !week && !notice;
  const history = [
    ...new Set(
      [rollups, week].flatMap((data) =>
        (data?.buckets ?? []).flatMap((bucket) =>
          Object.values(bucket.groups).flatMap((group) => Object.keys(group.spend)),
        ),
      ),
    ),
  ];
  // One order for every currency list on the page: most spent in seven days first,
  // alphabetical where that is not known. Amounts are compared, never added.
  const spent = weekTotal?.spend ?? {};
  const currencies = [...new Set([...history, ...Object.keys(rates)])].sort(
    (a, b) => (spent[b] ?? 0) - (spent[a] ?? 0) || a.localeCompare(b),
  );
  const recorded = currencies.filter((currency) => history.includes(currency));
  const keys = [
    ...new Set(
      (rollups?.buckets ?? [])
        .filter((bucket) => Date.parse(bucket.end) > start)
        .flatMap((bucket) => Object.keys(bucket.groups)),
    ),
  ];
  // Without a cloud account or a priced machine the page is about use, not money.
  const paid = !!spend?.applies || history.length > 0;
  const activeGroups = ctx.groups.filter(
    (group) => group.sources.some((source) => source.enabled) || !group.sources.length,
  );
  const priced = ctx.data.instances.filter((item) => {
    const source = ctx.data.sources.find((source) => source.id === item.source_id);
    return (
      runningPrice(item) != null &&
      (item.manual || (!!source && source.driver !== 'ssh' && sourceHasData(source, 'instances')))
    );
  });
  const suffix = (currency: string, count: number) => (count > 1 ? ` · ${currency}` : '');
  const nowGpus = {
    label: t('usage.nowGpus'),
    value: <GpusInUse ctx={ctx} />,
  };
  const gpuUse = {
    label: t('chart.utilization'),
    value:
      summary.utilization == null ? (
        NONE
      ) : (
        // How many GPUs the average covers is one hover away, not a caption.
        <span title={t('usage.gpuHint', { count: summary.covered })}>
          {Math.round(summary.utilization)}
        </span>
      ),
    unit: summary.utilization == null ? undefined : '%',
  };
  const unpriced = spend?.unpriced ?? [];
  const unpricedLabel = t('cost.unpriced', { count: unpriced.length });
  const rateFigures: Figure[] = Object.entries(rates)
    .sort(([a], [b]) => currencies.indexOf(a) - currencies.indexOf(b))
    .map(([currency, rate], _, all) => ({
      // A sum per hour is long: on a phone it has a row of its own.
      wide: true,
      label: t('usage.spendNow') + suffix(currency, all.length),
      value: (
        <UnmeasuredLinks
          value={
            (unpriced.length ? '≥ ' : '') +
            t('usage.hourlyRate', { price: money(rate, currency, !!unpriced.length) })
          }
          items={unpriced}
          ctx={ctx}
          label={unpricedLabel}
        />
      ),
    }));
  if (spend?.applies && !rateFigures.length)
    rateFigures.push({
      wide: true,
      label: t('usage.spendNow'),
      value: unpriced.length ? (
        <UnmeasuredLinks value="—" items={unpriced} ctx={ctx} label={unpricedLabel} />
      ) : (
        <span className="sub">{t('cost.none')}</span>
      ),
    });
  if (waiting)
    rateFigures.forEach((figure) => {
      figure.label = t('usage.spendNow');
      figure.value = WAIT;
    });
  const number = (value: number, partial: boolean) =>
    (partial ? value + 1e-9 * Math.max(1, Math.abs(value)) : value).toLocaleString(ctx.locale, {
      maximumFractionDigits: value >= 100 ? 0 : 1,
      roundingMode: partial ? 'floor' : 'halfExpand',
    });
  const dayLabel = (day: (typeof days)[number]) => {
    const nextDay = new Date(day.label);
    nextDay.setDate(nextDay.getDate() + 1);
    if (day.end > nextDay.getTime())
      return `${calendarDate(day.label)} – ${calendarDate(new Date(day.end - 1))}`;
    return [
      calendarDate(day.label),
      day.start > day.label.getTime() ? t('usage.dayFrom', { time: clockTime(day.start) }) : '',
      day.end < nextDay.getTime() ? t('usage.dayUntil', { time: clockTime(day.end) }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  };
  // Coverage is shown only as an exception: a fully observed period needs no caption.
  const coverage = (total: UsageTotal, seconds: number) =>
    !total.observed
      ? t('usage.notRecorded')
      : total.observed >= seconds - 1
        ? undefined
        : t('usage.coverage', { percent: Math.floor((total.observed / seconds) * 100) });
  const rows = rollups ? mergeUnrecordedDays(days, rollups) : [];
  const hoursText = (value: UsageTotal) =>
    value.gpuHours == null
      ? '—'
      : `${value.gpuPartial ? '≥ ' : ''}${number(value.gpuHours, value.gpuPartial)}`;
  // A cell's coverage gap is its tooltip; only the period tiles carry a visible mark.
  const cellNote = (value: UsageTotal, seconds: number, gpu = false) =>
    !value.observed
      ? t('usage.notRecorded')
      : gpu && value.gpuHours == null
        ? t('usage.notMeasured')
        : coverage(gpu ? { ...value, observed: value.gpuObserved } : value, seconds);
  // A period that was not observed in full: its figure or reason opens how much was.
  const opening = (total: UsageTotal, from: number, value: string) => {
    const note = total.observed > 0 ? coverage(total, (weekEnd - from) / 1000) : undefined;
    return <UnmeasuredLinks value={value} items={[]} ctx={ctx} label={note} note={note} />;
  };
  // Today's spend leads; the seven days are one quiet line under it. One card per currency.
  const spendCard = (currency: string) => {
    const label = t('usage.today') + suffix(currency, currencies.length);
    if (!todayTotal || !weekTotal) return <Stat key={currency} label={label} value={NONE} />;
    const gap = (total: UsageTotal) =>
      currency && total.observed && total.spendKnown ? undefined : emptySpend(total);
    const missing = gap(todayTotal);
    const inWeek = t('usage.inSevenDays', {
      amount: gap(weekTotal) ? '—' : spendText(weekTotal, currency),
    });
    return (
      <Stat
        key={currency}
        label={label}
        value={
          missing ? NONE : opening(todayTotal, today.getTime(), spendText(todayTotal, currency))
        }
        hint={
          <>
            {missing && (
              <span className="usage-line">
                {gap(weekTotal) ? opening(weekTotal, weekFrom, missing) : missing}
              </span>
            )}
            {!(missing && gap(weekTotal)) && (
              <span className="usage-line">{opening(weekTotal, weekFrom, inWeek)}</span>
            )}
          </>
        }
      />
    );
  };
  const spendCards = !paid
    ? []
    : waiting
      ? (Object.keys(rates).length ? Object.keys(rates) : ['']).map((key) => (
          <Stat key={key} label={t('usage.today')} value={WAIT} hint={WAIT} />
        ))
      : (currencies.length ? currencies : ['']).map(spendCard);
  // All connected logins together; the tables below have them one by one.
  const hoursGap =
    weekTotal &&
    (!weekTotal.observed
      ? t('usage.notRecorded')
      : weekTotal.gpuHours == null
        ? t('usage.notMeasured')
        : undefined);
  const hoursCard = (
    <Stat
      label={t('usage.gpuHoursWeek')}
      value={
        waiting
          ? WAIT
          : !weekTotal || hoursGap
            ? NONE
            : opening(weekTotal, weekFrom, hoursText(weekTotal))
      }
      hint={hoursGap}
    />
  );
  return (
    <>
      {/* Fixed periods, named in their labels: above the range control, which they ignore. */}
      <div className="stats usage-lead" aria-busy={waiting}>
        {spendCards}
        {hoursCard}
        {!paid && (
          <>
            <Stat {...nowGpus} />
            <Stat {...gpuUse} />
          </>
        )}
      </div>
      {paid && (
        <dl className="stat figures usage-now">
          {[nowGpus, ...rateFigures, gpuUse].map((figure: Figure, index) => (
            <div key={index} className={figure.wide ? 'wide' : undefined}>
              <dt>{figure.label}</dt>
              <dd>
                <span>
                  {figure.value}
                  {figure.unit}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Panel title={t('usage.overRange')} actions={range}>
        {notice}
        {children}
      </Panel>
      {/* A link that names a grouping opens the tables it groups. */}
      <details
        className="panel"
        open={tables || !!by}
        onToggle={(event) => setTables(event.currentTarget.open)}
      >
        <summary>{t('usage.tables')}</summary>
        <div className="usage-history">
          {rollups && breakdowns && (
            <UsageBy
              breakdowns={breakdowns}
              start={start}
              end={end}
              ctx={ctx}
              format={number}
              currencies={currencies}
            />
          )}
          <h3>{t('usage.nowGpus')}</h3>
          {activeGroups.length ? (
            <RankedBars
              items={activeGroups.map((group) => {
                const value = summary.groups[group.key];
                return {
                  key: group.key,
                  label: group.label,
                  value: value?.allocated ?? value?.known_allocated ?? null,
                  partial: value?.allocated == null,
                };
              })}
            />
          ) : (
            <Empty title={t('usage.noGroups')} />
          )}
          <dl className="figures">
            {(
              [
                ['usage.cpu', summary.cpu_utilization],
                ['usage.memory', summary.memory_utilization],
              ] as const
            ).map(([key, value]) => (
              <div key={key}>
                <dt>{t(key)}</dt>
                <dd>{value == null ? NONE : `${Math.round(value)}%`}</dd>
              </div>
            ))}
          </dl>
          {paid && (
            <section>
              <h3>{t('usage.spendNow')}</h3>
              {Object.keys(rates).length > 0 || priced.length > 0 ? (
                <>
                  {currencies
                    .filter((currency) => rates[currency] != null)
                    .map((currency) => (
                      <RankedBars
                        key={currency}
                        format={(value, partial) =>
                          t('usage.hourlyRate', { price: money(value, currency, partial) })
                        }
                        items={activeGroups
                          .filter((group) => {
                            const value = summary.groups[group.key]?.spend;
                            return value?.applies && value.rates[currency] != null;
                          })
                          .map((group) => {
                            const value = summary.groups[group.key].spend!;
                            return {
                              key: group.key,
                              label: group.label,
                              value: value.rates[currency] ?? (value.unpriced.length ? null : 0),
                              partial: !!value.unpriced.length,
                            };
                          })}
                      />
                    ))}
                  {priced.length > 0 && <InstanceCosts ctx={ctx} items={priced} />}
                </>
              ) : (
                <Empty title={unpriced.length ? t('status.unknown') : t('cost.none')} />
              )}
            </section>
          )}
          {rollups && (
            <>
              <h3>
                {t('usage.gpuHours')} · {period}
              </h3>
              {keys.length ? (
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label={t('usage.gpuHours')}
                >
                  <table className="table usage-table">
                    <thead>
                      <tr>
                        <th>{t('usage.col.day')}</th>
                        {keys.map((key) => (
                          <th key={key} className="num">
                            {findGroup(ctx.groups, key)?.label ??
                              t('usage.removedGroup', { name: key.replace(/^platform:/, '') })}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((day) => (
                        <tr key={day.start}>
                          <td>{dayLabel(day)}</td>
                          {keys.map((key) => {
                            const value = usageTotal(rollups, day.start, day.end, key);
                            return (
                              <td
                                key={key}
                                className="num"
                                title={cellNote(value, (day.end - day.start) / 1000, true)}
                              >
                                {hoursText(value)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">{t('usage.col.total')}</th>
                        {keys.map((key) => (
                          <td key={key} className="num">
                            {hoursText(usageTotal(rollups, start, end, key))}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <p>{t('usage.notRecorded')}</p>
              )}
              {paid && (
                <h3>
                  {t('usage.estimatedSpend')} · {period}
                </h3>
              )}
              {!paid ? null : recorded.length ? (
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label={t('usage.estimatedSpend')}
                >
                  <table className="table usage-table">
                    <thead>
                      <tr>
                        <th>{t('usage.col.day')}</th>
                        {recorded.map((currency) => (
                          <th key={currency} className="num">
                            {currency}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((day) => {
                        const value = usageTotal(rollups, day.start, day.end);
                        return (
                          <tr key={day.start}>
                            <td>{dayLabel(day)}</td>
                            {recorded.map((currency) => (
                              <td
                                key={currency}
                                className="num"
                                title={cellNote(value, (day.end - day.start) / 1000)}
                              >
                                {spendText(value, currency)}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">{t('usage.col.total')}</th>
                        {recorded.map((currency) => (
                          <td key={currency} className="num">
                            {spendText(usageTotal(rollups, start, end), currency)}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <p>{emptySpend(usageTotal(rollups, start, end))}</p>
              )}
            </>
          )}
        </div>
      </details>
    </>
  );
}
