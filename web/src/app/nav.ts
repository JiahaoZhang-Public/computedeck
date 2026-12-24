import {
  Cable,
  CircleHelp,
  Compass,
  History,
  LayoutDashboard,
  ListChecks,
  Puzzle,
  Cloud,
  Server,
  Settings2,
  Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Locale, MessageKey } from '../i18n';
import { t } from '../i18n';
import type { CorePage, Page } from '../routes';
import { labelText, pagesOf } from '../plugins';
import type { WebPlugin } from '../plugins';
import { enabledToolPages } from '../tools';
import type { Tool } from '../types';

export type NavItem = { id: CorePage; label: MessageKey; icon: LucideIcon };

/** What people open the app for: what happened, my work, where to go, what is there, what it cost. */
export const dailyItems: NavItem[] = [
  { id: 'overview', label: 'nav.overview', icon: LayoutDashboard },
  { id: 'jobs', label: 'nav.jobs', icon: ListChecks },
  { id: 'plan', label: 'nav.plan', icon: Compass },
  { id: 'resources', label: 'nav.gpus', icon: Server },
  { id: 'usage', label: 'nav.usage', icon: Wallet },
];
/** What sets ComputeDeck up stands at the foot of the menu. */
export const setupItems: NavItem[] = [
  { id: 'sources', label: 'nav.sources', icon: Cable },
  { id: 'settings', label: 'nav.settings', icon: Settings2 },
  { id: 'help', label: 'help.title', icon: CircleHelp },
];

/** A phone's bottom tabs; the rest is under More. */
export const tabItems = dailyItems.slice(0, 4);
export const moreItems = dailyItems.slice(4);

/** Pages behind one menu entry, named by its first page and shown as tabs beside the title. */
const sections: { label: MessageKey; pages: { id: CorePage; label: MessageKey }[] }[] = [
  {
    label: 'nav.jobs',
    pages: [
      { id: 'jobs', label: 'nav.jobs.current' },
      { id: 'activity', label: 'nav.activity' },
    ],
  },
  {
    label: 'nav.gpus',
    pages: [
      { id: 'resources', label: 'nav.clusters' },
      { id: 'cloud', label: 'nav.cloud' },
    ],
  },
  {
    label: 'nav.settings',
    pages: [
      { id: 'settings', label: 'nav.settings.general' },
      { id: 'notify', label: 'nav.notify' },
      { id: 'toolbox', label: 'nav.toolbox' },
    ],
  },
];
export function sectionOf(page: Page) {
  return sections.find(({ pages }) => pages.some(({ id }) => id === page));
}
/** A page's name where its tabs are not in sight: "GPUs · Clusters". */
export function fullName(page: Page, label: string) {
  return sectionOf(page)?.label === 'nav.gpus' ? `${t('nav.gpus')} · ${label}` : label;
}
/** The menu entry a page is found under. */
export function menuPage(page: Page): Page {
  return sectionOf(page)?.pages[0].id ?? page;
}

export const dataPages: Page[] = [
  'overview',
  'plan',
  'jobs',
  'activity',
  'resources',
  'cloud',
  'usage',
  'sources',
];
export const pageTitles: Record<CorePage, MessageKey> = {
  overview: 'nav.overview',
  plan: 'nav.plan',
  sources: 'nav.sources',
  toolbox: 'nav.toolbox',
  notify: 'nav.notify',
  chat: 'nav.chat',
  jobs: 'nav.jobs',
  activity: 'nav.activity',
  resources: 'nav.clusters',
  cloud: 'nav.cloud',
  usage: 'nav.usage',
  settings: 'nav.settings',
  help: 'help.title',
};

/** The key pressed after G to open a page. Letters follow the English names; they do not move. */
export const goKeys: Readonly<Record<string, CorePage>> = {
  o: 'overview',
  w: 'plan',
  j: 'jobs',
  a: 'activity',
  c: 'resources',
  m: 'cloud',
  u: 'usage',
  s: 'sources',
  t: 'toolbox',
  ',': 'settings',
};
/** Pages in the order of the menu, each section's tabs together. */
export const menuOrder: CorePage[] = [...dailyItems, ...setupItems].flatMap(
  ({ id }) => sectionOf(id)?.pages.map((page) => page.id) ?? [id],
);
export function goKeyOf(page: Page) {
  return Object.keys(goKeys).find((key) => goKeys[key] === page);
}

/** Every page, in the order of the menu, for the search. */
export function navEntries(tools: Tool[], plugins: WebPlugin[], locale: Locale) {
  const enabled = enabledToolPages(tools);
  const [sources, settings] = setupItems;
  const pages: NavItem[] = [
    ...dailyItems.slice(0, 2),
    { id: 'activity', label: 'nav.activity', icon: History },
    ...dailyItems.slice(2, 3),
    { id: 'resources', label: 'nav.clusters', icon: Server },
    { id: 'cloud', label: 'nav.cloud', icon: Cloud },
    ...dailyItems.slice(4),
    sources,
    settings,
    ...enabled,
    { id: 'toolbox', label: 'nav.toolbox', icon: Puzzle },
  ];
  return pages
    .map(({ id, label, icon }): { id: Page; label: string; icon: LucideIcon } => ({
      id,
      label: t(label),
      icon,
    }))
    .concat(
      pagesOf(plugins).map(({ id, label, icon }) => ({
        id,
        label: labelText(label, locale),
        icon,
      })),
    );
}
