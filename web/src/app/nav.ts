import {
  Cable,
  Cloud,
  Compass,
  Gauge,
  History,
  LayoutDashboard,
  ListChecks,
  Puzzle,
  Server,
  Settings2,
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

// Keep the daily destinations first, independent of how many tools are installed.
export const navGroups: { label?: MessageKey; items: NavItem[] }[] = [
  {
    items: [
      { id: 'overview', label: 'nav.overview', icon: LayoutDashboard },
      { id: 'jobs', label: 'nav.jobs', icon: ListChecks },
      { id: 'resources', label: 'nav.clusters', icon: Server },
      { id: 'usage', label: 'nav.usage', icon: Gauge },
      { id: 'toolbox', label: 'nav.toolbox', icon: Puzzle },
    ],
  },
  {
    label: 'nav.group.compute',
    items: [
      { id: 'plan', label: 'nav.plan', icon: Compass },
      { id: 'cloud', label: 'nav.cloud', icon: Cloud },
    ],
  },
  {
    label: 'nav.group.manage',
    items: [
      { id: 'activity', label: 'nav.activity', icon: History },
      { id: 'sources', label: 'nav.sources', icon: Cable },
    ],
  },
];
export const settingsItem: NavItem = { id: 'settings', label: 'nav.settings', icon: Settings2 };

/** A phone's bottom tabs: the four questions asked on the move. Everything else is under More. */
export const tabItems: NavItem[] = (['overview', 'jobs', 'plan', 'activity'] as const).map((id) =>
  navGroups.flatMap((group) => group.items).find((item) => item.id === id)!,
);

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
export function goKeyOf(page: Page) {
  return Object.keys(goKeys).find((key) => goKeys[key] === page);
}

/** Keep the keyboard order stable as sidebar groups and pins change. */
export function navEntries(tools: Tool[], plugins: WebPlugin[], locale: Locale) {
  const keys = Object.values(goKeys);
  const pages = navGroups
    .flatMap((group) => group.items)
    .sort((a, b) => keys.indexOf(a.id) - keys.indexOf(b.id));
  return [...pages, ...enabledToolPages(tools), settingsItem]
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
