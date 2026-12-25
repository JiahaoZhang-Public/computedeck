import {
  Archive,
  BellPlus,
  Bookmark,
  Cable,
  CircleHelp,
  Cloud,
  Compass,
  FlaskConical,
  History,
  Keyboard,
  Languages,
  Link,
  ListChecks,
  MessageSquarePlus,
  Monitor,
  Moon,
  PanelLeft,
  Plus,
  Puzzle,
  RefreshCw,
  Rows3,
  Search,
  Server,
  Sun,
  Terminal,
  Waypoints,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { fullName, goKeyOf, navEntries } from '../app/nav';
import {
  PENDING_STATES,
  clustersUnread,
  groupArrays,
  instanceLifecycle,
  listedJobs,
  uniqueNodes,
} from '../domain';
import { gpuModel, relativeTime } from '../format';
import { groupLabel, sourceLabel } from '../groups';
import { locales, t } from '../i18n';
import type { MessageKey } from '../i18n';
import { statusLabel } from '../labels';
import { activityJob, dayName } from '../events';
import { historyHash, latestAt } from '../record';
import { alarm, machineState, stateName, stateOf as connectionState } from '../standing';
import type { Ctx } from '../pages/shared';
import { labelText } from '../plugins';
import { jobMatcher, viewKey, viewLink } from '../jobViews';
import type { JobView } from '../jobViews';
import { routeHash } from '../routes';
import type { Page } from '../routes';
import { openLayer } from '../layers/routes';
import { routeParams } from '../useRouteParam';
import { hoursText, readHours } from '../plan';
import { duration } from '../planExplanation';
import { readDensity, readTheme, saveDensity, saveTheme } from '../theme/preferences';
import type { Theme } from '../theme/preferences';
import { causeText, schedulerId } from '../failures';
import type { Dashboard, DeckEvent, Job } from '../types';

export const paletteGroups = [
  'recent',
  'pages',
  'actions',
  'jobs',
  'machines',
  'sources',
  'clusters',
  // Asked of History once typing pauses: last, so that no row moves when the answer arrives.
  'ended',
] as const;
export type PaletteGroup = (typeof paletteGroups)[number];

export interface PaletteItem {
  /** Stable across sessions, so a recent choice can be found again. */
  id: string;
  group: Exclude<PaletteGroup, 'recent'>;
  label: string;
  /** What it is or its state, after the label. */
  meta?: string;
  /** The colour of the state in `meta`, where it asks for attention. */
  tone?: 'red' | 'amber';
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
/** What people call the machines a cluster is reached through. */
const routeWords = ['route', 'jump host', 'bastion', 'ProxyJump', '跳板机', '堡垒机', '采集机'];
/** Other words for a page: what it was called before 4.0, and what people come to it for. */
const pageWords: Partial<Record<Page, string[]>> = {
  usage: ['usage', 'spend', 'price', '用量', '花费'],
  resources: ['gpus', 'nodes', 'free', '节点', '空闲'],
  cloud: ['instances', 'runpod', '实例'],
  sources: ['sources', 'ssh', '来源', ...routeWords],
  activity: ['activity', 'events', '活动', '动态'],
  plan: ['plan', 'free', '空闲', 'submit', 'sbatch', 'find where to run', '规划', '提交'],
  notify: ['notifications', 'alerts', '通知', '提醒', '消息'],
  toolbox: ['toolbox', 'plugins', '工具箱', '插件'],
};
/** The other names a button that adds a connection goes by, on a first start and on GPUs. */
const addWords = ['add cluster', 'add machine', '添加集群', '添加机器'];
/** What someone types who does not know a word, or where the guide is. */
const helpWords = [
  ...['help', 'guide', 'docs', 'glossary', 'partition', 'qos', 'account', 'array', 'jump host'],
  ...['帮助', '指南', '文档', '名词', '分区', '队列', '计费账户', '任务数组', '跳板机'],
];
const words = (...values: (string | null | undefined)[]) =>
  values.filter((value): value is string => !!value);

type JobsState = 'all' | 'running' | 'pending' | 'failed';
function openJobs(query: string, state: JobsState, more?: Record<string, string>) {
  const params = new URLSearchParams({
    ...(query && { q: query }),
    ...(state !== 'all' && { state }),
    ...more,
  });
  window.location.hash = `${routeHash('jobs')}?${params}`;
}
/** What people call a state, beside its name: "oom" finds a job that ran out of memory. */
const stateWords = (state: string) =>
  words(state.toLowerCase().replaceAll('_', ' '), statusLabel(state)).concat(
    state === 'OUT_OF_MEMORY' ? ['oom'] : state === 'TIMEOUT' ? ['time limit', 'timed out'] : [],
  );

/** The lists people ask for by a state, in either language. */
function stateItems(data: Dashboard): PaletteItem[] {
  const listed = groupArrays(listedJobs(data).jobs).flatMap((row) =>
    'jobs' in row ? row.jobs.slice(0, 1) : row,
  );
  const lists: [JobsState, MessageKey, string[], boolean][] = [
    [
      'failed',
      'palette.failed',
      ['failed', 'failure', 'error', 'crashed', '失败', '出错', '报错'],
      !!data.recent_failures?.length,
    ],
    [
      'running',
      'palette.running',
      ['running', 'active', '运行', '在跑'],
      listed.some((job) => job.state === 'RUNNING'),
    ],
    [
      'pending',
      'palette.queued',
      ['queue', 'pending', 'waiting', '排队', '等待'],
      listed.some((job) => PENDING_STATES.includes(job.state)),
    ],
  ];
  return lists.flatMap(([state, label, keywords, any]) =>
    any
      ? [
          {
            id: `jobs:${state}`,
            group: 'jobs' as const,
            label: t(label),
            keywords,
            icon: ListChecks,
            run: () => openJobs('', state),
          },
        ]
      : [],
  );
}

/** A request and the run time after it: "4 h100 12h", "… for 2 days", "4 张 H100 跑 12 小时". */
const TIMED = /^(.*?)(?:\s+(?:for\s+)?|\s*[跑用]\s*)(\d[\d.,:-]*)\s*个?([a-z]+|小时|天)?$/i;

/** GPUs and their model, where the words ask for some. */
function asksFor(text: string, data: Dashboard) {
  const typed = /^(\d{1,4})\s*([x×*张块卡]卡?)?\s*(?:gpus?|(\S.*))?$/i.exec(text);
  if (!typed || Number(typed[1]) < 1) return null;
  const [, gpus, unit, words] = typed;
  // "4" alone is as likely part of a job's number; "4 张" is a question.
  if (!words && !/gpu/i.test(text) && !/[张块卡]/.test(unit ?? '')) return null;
  const plain = (name: string) => name.toLowerCase().replace(/\s+/g, '');
  const models = data.nodes.flatMap((node) => node.gpu_type ?? []);
  const model = words ? models.find((name) => plain(name).startsWith(plain(words))) : '';
  return model === undefined ? null : { gpus, model };
}

/** "4 h100" is a question about where that would run, and "12h" after it for how long. */
export function requestRow({ ctx }: PaletteHost, query: string): PaletteItem | null {
  if (!ctx.data) return null;
  let asked = asksFor(query.trim(), ctx.data);
  let hours: number | null = null;
  // Only where the whole does not read: the 4090 of "4 rtx 4090" is no run time.
  const timed = !asked && TIMED.exec(query.trim());
  // A number without its unit is hours only after a whole request: "4 h100 12", not "4 rtx 4090".
  if (timed && (timed[3] || /(\s\S*\d\S*|gpus?|[张块卡])$/i.test(timed[1]))) {
    hours = readHours(timed[2] + (timed[3] ?? ''));
    asked = hours ? asksFor(timed[1], ctx.data) : null;
  }
  if (!asked) return null;
  const { gpus, model } = asked;
  const what = model ? `${gpus} × ${model}` : t('plan.amount.any', { count: gpus });
  return {
    id: `request:${gpus}:${model}:${hours}`,
    group: 'actions',
    label: hours
      ? t('palette.request.timed', { gpus: what, time: duration(hours) })
      : t('palette.request', { gpus: what }),
    icon: Compass,
    run: () => {
      const params = new URLSearchParams({
        gpus,
        ...(model && { model }),
        ...(hours && { hours: hoursText(hours) }),
      });
      window.location.hash = `${routeHash('plan')}?${params}`;
    },
  };
}

/** Listed jobs and arrays, then recent failures; equal names and array elements fold. */
function jobItems(ctx: PaletteHost['ctx'], data: Dashboard) {
  const items: PaletteItem[] = [];
  const cluster = (id: string) => groupLabel(ctx.groups, id);
  const number = (id?: string | null) => id && `#${id}`;
  const { stale } = listedJobs(data);
  // As the Jobs page has it: what a silent login last said is no state of now.
  const stateOf = (job: Job) =>
    stale.has(job.source_id) && !job.end && !job.ended_at
      ? t(job.state.toUpperCase().startsWith('P') ? 'jobs.queuedAgo' : 'jobs.runningAgo', {
          time: relativeTime(job.observed_at),
        })
      : statusLabel(job.state);
  const item = (job: Job, id: string, failed = false): PaletteItem => ({
    id,
    group: 'jobs',
    // An element of an array is told apart by its index.
    label: job.array_index ? `${job.name} [${job.array_index}]` : job.name,
    meta: words(cluster(job.cluster_id), stateOf(job), number(schedulerId(job))).join(' · '),
    keywords: words(
      cluster(job.cluster_id),
      schedulerId(job),
      job.user,
      job.node,
      job.qos,
      job.partition,
      job.gpu_type,
    ).concat(
      stateWords(job.state),
      // Every ending the Failed list holds is found by that word, a time limit too.
      failed
        ? [
            statusLabel('FAILED'),
            'failed',
            causeText(job, data.sources.find(({ id }) => id === job.source_id)?.driver ?? ''),
          ]
        : [],
    ),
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
      const rows = same.map((job) =>
        item(job, `${state === 'all' ? 'job' : 'failure'}:${job.id}`, state === 'failed'),
      );
      if (rows.length > 1) {
        const one = (values: string[]) => (new Set(values).size === 1 ? values[0] : null);
        const [run, more] = groupArrays(same);
        const fold: PaletteItem = {
          id: `name:${state}:${name}`,
          group: 'jobs',
          label: name,
          meta: words(
            one(same.map((job) => cluster(job.cluster_id))),
            one(same.map(stateOf)),
            t(
              one(same.map((job) => job.array_id ?? '')) ? 'jobs.array.total' : 'palette.sameName',
              {
                count: same.length,
              },
            ),
          ).join(' · '),
          keywords: words(one(same.map((job) => cluster(job.cluster_id)))),
          icon: ListChecks,
          // The tasks of one run have a panel of their own.
          run: () => {
            if (more || !('jobs' in run)) return openJobs(name, state);
            ctx.navigate('jobs');
            ctx.openArray(run);
          },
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
      label: job.name,
      meta: words(
        cluster(job.cluster_id),
        t('jobs.array.total', { count: job.jobs.length }),
        number(job.array_id),
      ).join(' · '),
      keywords: words(
        cluster(job.cluster_id),
        job.array_id,
        job.jobs[0]?.user,
        job.qos,
        job.partition,
      ),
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
  const listed = listedJobs(data).jobs;
  const recent = data.recent_failures ?? [];
  const found = jobMatcher(query, ctx.groups, [...listed, ...recent]);
  const current = listed.some(found);
  if (!current && !recent.some(found)) return null;
  return {
    id: 'jobs:all',
    group: 'jobs',
    label: t('palette.allJobs'),
    icon: ListChecks,
    run: () => openJobs(query.trim(), current ? 'all' : 'failed'),
  };
}

/**
 * Ended jobs from History's record, the latest first: a run of which several tasks ended is one
 * row. A job that is listed now stands with the current results alone.
 */
export function endedItems({ ctx }: PaletteHost, events: DeckEvent[], query: string) {
  const { data } = ctx;
  const listed = new Set(
    data && [...data.jobs, ...(data.recent_failures ?? [])].map((job) => job.id),
  );
  const runs = new Map<string, { event: DeckEvent; ids: Set<string> }>();
  for (const event of [...events].sort((a, b) => latestAt([b]) - latestAt([a]))) {
    const job = event.data.job;
    if (!job?.id || listed.has(job.id)) continue;
    const key = job.array_id ? `${event.data.cluster_id}:${job.array_id}` : job.id;
    const run = runs.get(key) ?? { event, ids: new Set<string>() };
    runs.set(key, run);
    run.ids.add(job.id);
  }
  const open = (q: string) => {
    window.location.hash = historyHash(q);
  };
  const items = [...runs].map(([key, { event, ids }]): PaletteItem => {
    const { job, cluster_id: cluster = '' } = event.data;
    const said = activityJob(event)!;
    const several = ids.size > 1;
    const number = several ? job!.array_id! : schedulerId({ id: job!.id!, cluster_id: cluster });
    return {
      id: `ended:${key}`,
      group: 'ended',
      label: several ? job!.name || said.name : said.name,
      // The day first: it tells runs of one name apart where the line is cut short.
      meta: words(
        dayName(new Date(event.at), 'short'),
        several ? t('jobs.array.total', { count: ids.size }) : said.state,
        number && `#${number}`,
        groupLabel(ctx.groups, cluster),
      ).join(' · '),
      icon: History,
      // One job opens as its row in History does; a run is its rows there.
      run: () => {
        open(number ?? said.name);
        if (!several) ctx.openEvent(event);
      },
    };
  });
  if (items.length > 5)
    items.splice(5, Infinity, {
      id: 'ended:all',
      group: 'ended',
      label: t('palette.allEnded'),
      icon: History,
      run: () => open(query),
    });
  return items;
}

/** Everything the palette can open or do right now, in its default order. */
export function paletteItems(
  { ctx, page, refresh, openShortcuts, sidebar }: PaletteHost,
  views: JobView[] = [],
): PaletteItem[] {
  const { data, groups, locale, demo } = ctx;
  const option = (name: string, value: string) => t('palette.option', { name, value });
  const items: PaletteItem[] = navEntries(ctx.tools, ctx.webPlugins, locale).map((entry) => {
    const key = goKeyOf(entry.id);
    return {
      id: `page:${entry.id}`,
      group: 'pages',
      label: fullName(entry.id, entry.label),
      keywords: pageWords[entry.id],
      meta: entry.id === page ? t('palette.here') : undefined,
      icon: entry.icon,
      keys: key ? ['G', key.toUpperCase()] : undefined,
      run: () => ctx.navigate(entry.id),
    };
  });
  for (const view of views)
    items.push({
      id: `view:${viewKey(view)}`,
      group: 'pages',
      label: view.name,
      meta: t('jobs.menu.views'),
      keywords: ['view', '视图'],
      icon: ListChecks,
      run: () => {
        window.location.hash = viewLink(view);
      },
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
  // By the names on their buttons, and only where the button is.
  if (!ctx.readOnly) {
    action('add-source', t('source.add'), Plus, () => ctx.configure(), { keywords: addWords });
    // Example data can add nothing: the dialogs that offer these do not open there.
    if (!demo) {
      action(
        'find-clusters',
        t('find.title'),
        Search,
        () => ctx.configure(undefined, { driver: 'find' }),
        { keywords: ['find clusters', 'find my clusters', '查找集群', '查找我的集群'] },
      );
      const cloud = () => ctx.configure(undefined, { kind: 'cloud', title: 'setup.cloud' });
      action('add-cloud', t('setup.cloud'), Cloud, cloud, {
        keywords: ['add cloud account', '添加云账号'],
      });
    }
    if (ctx.tools.some((tool) => tool.id === 'notify'))
      action(
        'add-channel',
        t('notify.addChannel'),
        MessageSquarePlus,
        () => {
          window.location.hash = `${routeHash('notify')}?channel=new`;
        },
        { keywords: ['add channel', '添加渠道'] },
      );
    if (!demo)
      action('backup', t('settings.backup.now'), Archive, () => void ctx.backup(), {
        keywords: ['backup', 'back up', '备份'],
      });
  }
  // "Save view" is in the Jobs menu, where there is a list and no view is open.
  if (
    data?.sources.some((source) => source.kind === 'cluster' && source.enabled) &&
    !clustersUnread(data) &&
    !(page === 'jobs' && routeParams().has('view'))
  )
    action(
      'save-view',
      t('views.save'),
      Bookmark,
      () => {
        if (page !== 'jobs') ctx.navigate('jobs');
        openLayer({ editor: '1' });
      },
      { keywords: ['save view', '保存视图'] },
    );
  // The reminder is a button on a job: the running ones are where to press it, and the page
  // says so.
  const running = !!ctx.data?.summary.jobs.running_ids.length;
  const remind = () => openJobs('', running ? 'running' : 'all', { remind: '1' });
  if (!ctx.readOnly && ctx.tools.some((tool) => tool.id === 'notify'))
    action('remind', t('palette.remind'), BellPlus, remind, {
      keywords: ['remind', 'reminder', 'alert', '提醒', '通知'],
    });
  if (!demo && !ctx.readOnly)
    action(
      'add-route',
      t('routes.add'),
      Waypoints,
      () => {
        window.location.hash = `${routeHash('sources')}?route=new`;
      },
      { keywords: routeWords },
    );
  if (!ctx.readOnly) action('ssh', t('settings.ssh'), Terminal, ctx.showSSH);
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
  const help = () => {
    window.location.hash = routeHash('help');
  };
  action('help', `${t('help.title')} · ${t('help.words')}`, CircleHelp, help, {
    keywords: helpWords,
  });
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

  items.push(...stateItems(data), ...jobItems(ctx, data));
  for (const item of data.instances) {
    // As the list says it: one that runs is "Running", and what SSH says of it follows.
    const trouble = machineState(item);
    const running = instanceLifecycle(item.state) === 'held';
    items.push({
      id: `instance:${item.id}`,
      group: 'machines',
      label: item.name,
      tone: alarm(trouble ?? 'ok'),
      meta: [
        item.platform,
        trouble && !running ? stateName(trouble) : statusLabel(item.state),
        item.gpu_type &&
          (item.gpu_count == null ? '' : `${item.gpu_count} × `) + gpuModel(item.gpu_type),
        trouble && running && stateName(trouble),
      ]
        .filter(Boolean)
        .join(' · '),
      keywords: words(item.host, item.host_name, item.ssh_alias, item.username, item.gpu_type),
      icon: Cloud,
      run: () => {
        ctx.navigate('cloud');
        ctx.openInstance(item);
      },
    });
  }
  for (const source of data.sources)
    items.push({
      id: `source:${source.id}`,
      group: 'sources',
      label: sourceLabel(groups, source),
      meta: stateName(connectionState(source)),
      tone: alarm(connectionState(source)),
      keywords: words(source.ssh_alias, source.driver, source.credential),
      icon: Cable,
      run: () => {
        ctx.navigate('sources');
        ctx.diagnose(source);
      },
    });
  const nodes = uniqueNodes(data.nodes);
  for (const group of groups) {
    const own = nodes.filter((node) => node.cluster_id === group.key);
    const free = data.summary.groups[group.key]?.nodes.unallocated;
    const state = group.sources.length === 1 ? connectionState(group.sources[0]) : 'ok';
    items.push({
      id: `group:${group.key}`,
      group: 'clusters',
      label: group.label,
      tone: !free ? alarm(state) : undefined,
      meta:
        !free && state !== 'ok'
          ? stateName(state)
          : free != null
            ? t('palette.free', { count: free })
            : t(group.kind === 'cluster' ? 'nav.clusters' : 'nav.cloud'),
      // Someone who types "h100" is looking for the cluster that has them.
      keywords: [...new Set(own.flatMap((node) => node.gpu_type ?? []))],
      icon: group.kind === 'cluster' ? Server : Cloud,
      run: () => ctx.navigate(group.kind === 'cluster' ? 'resources' : 'cloud', group.key),
    });
    for (const node of own)
      items.push({
        id: `node:${group.key}:${node.name}`,
        group: 'clusters',
        label: node.name,
        // Why it is out, in the scheduler's words, as its panel says; found by them too.
        meta: words(group.label, node.reason).join(' · '),
        keywords: words(node.reason),
        icon: Server,
        // The node's own panel, over the list of GPUs.
        run: () => {
          window.location.hash = `${routeHash('resources')}?${new URLSearchParams({ node: node.id })}`;
        },
      });
  }
  return items;
}
