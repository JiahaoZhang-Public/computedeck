import {
  Cable,
  Cloud,
  FlaskConical,
  Keyboard,
  Languages,
  Link,
  ListChecks,
  Monitor,
  Moon,
  PanelLeft,
  Plus,
  Puzzle,
  RefreshCw,
  Rows3,
  Server,
  Sun,
  Terminal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { goKeyOf, navEntries } from '../app/nav';
import { arrayLabel, groupArrays, listedJobs } from '../domain';
import { groupLabel, sourceLabel } from '../groups';
import { locales, t } from '../i18n';
import { sourceState, statusLabel } from '../labels';
import type { Ctx } from '../pages/shared';
import { labelText } from '../plugins';
import { matchesJobQuery } from '../jobViews';
import { routeHash } from '../routes';
import type { Page } from '../routes';
import { readDensity, readTheme, saveDensity, saveTheme } from '../theme/preferences';
import type { Theme } from '../theme/preferences';
import type { Dashboard, Job } from '../types';

export const paletteGroups = [
  'recent',
  'pages',
  'actions',
  'jobs',
  'machines',
  'sources',
  'clusters',
] as const;
export type PaletteGroup = (typeof paletteGroups)[number];

export interface PaletteItem {
  /** Stable across sessions, so a recent choice can be found again. */
  id: string;
  group: Exclude<PaletteGroup, 'recent'>;
  label: string;
  /** What it is or its state, after the label. */
  meta?: string;
  /** Matched but not shown: ids, logins, host names, other names for an action. */
  keywords?: string[];
  icon: LucideIcon;
  /** Its keyboard shortcut, one entry per key. */
  keys?: string[];
  run: () => void;
  /**
   * The row that stands for this one when several of its kind match: an array for its
   * elements, one "name, N jobs" row for equal names. That row names itself here too.
   */
  fold?: PaletteItem;
}

export interface PaletteHost {
  ctx: Omit<Ctx, 'data'> & { data: Dashboard | null };
  page: Page;
  /** Collect now; absent where the page has nothing to refresh. */
  refresh?: () => void;
  openShortcuts: () => void;
  /** Absent where the sidebar is a drawer (narrow windows). */
  sidebar?: { collapsed: boolean; toggle: () => void };
}

const themeIcons: Record<Theme, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };
/** What someone reading the other language would type to find theirs. */
const languageNames: Record<string, string[]> = {
  en: ['english', '英文', '英语'],
  'zh-CN': ['chinese', 'zh', '中文', '汉语'],
};
const words = (...values: (string | null | undefined)[]) =>
  values.filter((value): value is string => !!value);

type JobsState = 'all' | 'failed';
function openJobs(query: string, state: JobsState) {
  const params = new URLSearchParams({ q: query, ...(state === 'failed' && { state }) });
  window.location.hash = `${routeHash('jobs')}?${params}`;
}

/** Listed jobs and arrays, then recent failures; equal names and array elements fold. */
function jobItems(ctx: PaletteHost['ctx'], data: Dashboard) {
  const items: PaletteItem[] = [];
  const cluster = (id: string) => groupLabel(ctx.groups, id);
  const item = (job: Job, id: string): PaletteItem => ({
    id,
    group: 'jobs',
    // An element of an array is told apart by its index.
    label: job.array_index ? `${job.name} [${job.array_index}]` : job.name,
    meta: `${cluster(job.cluster_id)} · ${statusLabel(job.state)}`,
    keywords: words(job.id, job.user, job.node, job.qos, job.partition, job.gpu_type),
    icon: ListChecks,
    run: () => {
      ctx.navigate('jobs');
      ctx.openJob(job);
    },
  });
  /** Jobs of one name as one row, which opens the Jobs page searching for it. */
  const foldNames = (jobs: Job[], state: JobsState) => {
    const names = new Map<string, Job[]>();
    for (const job of jobs) names.set(job.name, [...(names.get(job.name) ?? []), job]);
    for (const [name, same] of names) {
      const rows = same.map((job) => item(job, `${state === 'all' ? 'job' : 'failure'}:${job.id}`));
      if (rows.length > 1) {
        const one = (values: string[]) => (new Set(values).size === 1 ? values[0] : null);
        const fold: PaletteItem = {
          id: `name:${state}:${name}`,
          group: 'jobs',
          label: name,
          meta: words(
            one(same.map((job) => cluster(job.cluster_id))),
            one(same.map((job) => statusLabel(job.state))),
            t('jobs.array.total', { count: same.length }),
          ).join(' · '),
          icon: ListChecks,
          run: () => openJobs(name, state),
        };
        fold.fold = fold;
        for (const row of rows) row.fold = fold;
        items.push(fold);
      }
      items.push(...rows);
    }
  };
  const listed = listedJobs(data).jobs;
  const single: Job[] = [];
  for (const job of groupArrays(listed)) {
    if (!('jobs' in job)) {
      single.push(job);
      continue;
    }
    const array: PaletteItem = {
      id: `array:${job.id}`,
      group: 'jobs',
      label: `${job.name} ${arrayLabel(job.array_id)}`,
      meta: `${cluster(job.cluster_id)} · ${t('jobs.array.total', { count: job.jobs.length })}`,
      keywords: words(job.array_id, job.jobs[0]?.user, job.qos, job.partition),
      icon: ListChecks,
      run: () => {
        ctx.navigate('jobs');
        ctx.openArray(job);
      },
    };
    array.fold = array;
    items.push(
      array,
      ...job.jobs.map((each) => ({ ...item(each, `job:${each.id}`), fold: array })),
    );
  }
  foldNames(single, 'all');
  const ids = new Set(listed.map((job) => job.id));
  foldNames(
    (data.recent_failures ?? []).filter((job) => !ids.has(job.id)),
    'failed',
  );
  return items;
}

/** The row under a cut-off job section: all of them, on the page that lists them. */
export function allJobsRow({ ctx }: PaletteHost, query: string): PaletteItem | null {
  const { data } = ctx;
  if (!data) return null;
  const found = (jobs: Job[]) => jobs.some((job) => matchesJobQuery(job, query, ctx.groups));
  const current = found(listedJobs(data).jobs);
  if (!current && !found(data.recent_failures ?? [])) return null;
  return {
    id: 'jobs:all',
    group: 'jobs',
    label: t('palette.allJobs'),
    icon: ListChecks,
    run: () => openJobs(query.trim(), current ? 'all' : 'failed'),
  };
}

/** Everything the palette can open or do right now, in its default order. */
export function paletteItems({
  ctx,
  page,
  refresh,
  openShortcuts,
  sidebar,
}: PaletteHost): PaletteItem[] {
  const { data, groups, locale, demo } = ctx;
  const option = (name: string, value: string) => t('palette.option', { name, value });
  const items: PaletteItem[] = navEntries(ctx.tools, ctx.webPlugins, locale).map((entry) => {
    const key = goKeyOf(entry.id);
    return {
      id: `page:${entry.id}`,
      group: 'pages',
      label: entry.label,
      meta: entry.id === page ? t('palette.here') : undefined,
      icon: entry.icon,
      keys: key ? ['G', key.toUpperCase()] : undefined,
      run: () => ctx.navigate(entry.id),
    };
  });
  const action = (
    id: string,
    label: string,
    icon: LucideIcon,
    run: () => void,
    more: Partial<PaletteItem> = {},
  ) => items.push({ id: `action:${id}`, group: 'actions', label, icon, run, ...more });

  if (refresh)
    action('refresh', t('topbar.refresh'), RefreshCw, refresh, {
      meta: t('topbar.refreshHint'),
      keys: ['R'],
    });
  action('add-source', t('source.add'), Plus, () => ctx.configure());
  action('add-machine', t('cloud.add'), Plus, ctx.addInstance);
  action('ssh', t('settings.ssh'), Terminal, ctx.showSSH);
  action('copy-link', t('palette.copyLink'), Link, () => {
    void ctx.copy(window.location.href, { kind: 'link' });
  });
  const theme = readTheme();
  for (const value of ['light', 'dark', 'system'] as const)
    action(
      `theme.${value}`,
      option(t('settings.theme'), t(`settings.theme.${value}`)),
      themeIcons[value],
      () => saveTheme(value),
      { meta: theme === value ? t('palette.current') : undefined },
    );
  for (const { value, label } of locales)
    if (value !== locale)
      action(
        `language.${value}`,
        option(t('settings.language'), label),
        Languages,
        () => ctx.changeLocale(value),
        // Findable by the word, or by the language's name, in either language.
        { keywords: ['language', '语言', ...(languageNames[value] ?? [])] },
      );
  const density = readDensity() === 'compact' ? 'comfortable' : 'compact';
  action('density', option(t('settings.density'), t(`settings.density.${density}`)), Rows3, () =>
    saveDensity(density),
  );
  if (sidebar)
    action(
      'sidebar',
      t(sidebar.collapsed ? 'nav.expand' : 'nav.collapse'),
      PanelLeft,
      sidebar.toggle,
      { keys: ['['] },
    );
  action('demo', t(demo ? 'banner.demoOff' : 'setup.demo'), FlaskConical, ctx.toggleDemo);
  action('shortcuts', t('shortcuts.title'), Keyboard, openShortcuts, { keys: ['?'] });
  for (const plugin of ctx.webPlugins)
    for (const command of plugin.commands ?? []) {
      // Run-time bundles are not type-checked: list only what can be shown and run.
      if (typeof command?.id !== 'string' || typeof command.run !== 'function' || !command.label)
        continue;
      action(
        `${plugin.id}:${command.id}`,
        labelText(command.label, locale),
        command.icon ?? Puzzle,
        () => command.run(ctx.plugin),
        { keywords: Array.isArray(command.keywords) ? command.keywords : undefined },
      );
    }
  if (!data) return items;

  items.push(...jobItems(ctx, data));
  for (const item of data.instances)
    items.push({
      id: `instance:${item.id}`,
      group: 'machines',
      label: item.name,
      meta: [
        item.platform,
        statusLabel(item.state),
        item.gpu_type && (item.gpu_count == null ? '' : `${item.gpu_count} × `) + item.gpu_type,
      ]
        .filter(Boolean)
        .join(' · '),
      keywords: words(item.host, item.host_name, item.ssh_alias, item.username),
      icon: Cloud,
      run: () => {
        ctx.navigate('cloud');
        ctx.openInstance(item);
      },
    });
  for (const source of data.sources)
    items.push({
      id: `source:${source.id}`,
      group: 'sources',
      label: sourceLabel(groups, source),
      meta: statusLabel(sourceState(source)),
      keywords: words(source.ssh_alias, source.driver, source.credential),
      icon: Cable,
      run: () => {
        ctx.navigate('sources');
        ctx.diagnose(source);
      },
    });
  for (const group of groups)
    items.push({
      id: `group:${group.key}`,
      group: 'clusters',
      label: group.label,
      meta: t(group.kind === 'cluster' ? 'nav.clusters' : 'nav.cloud'),
      icon: group.kind === 'cluster' ? Server : Cloud,
      run: () => ctx.navigate(group.kind === 'cluster' ? 'resources' : 'cloud', group.key),
    });
  return items;
}
