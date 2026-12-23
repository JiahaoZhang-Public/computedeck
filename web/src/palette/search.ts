import { matchText } from './match';
import { paletteGroups } from './items';
import type { PaletteGroup, PaletteItem } from './items';

export type Result = { item: PaletteItem; ranges: [number, number][] };
export type ResultGroup = { group: PaletteGroup; results: Result[] };

/** Rows shown per group once something is typed; the best matches of each kind stay in view. */
const limits: Record<PaletteGroup, number> = {
  recent: 5,
  pages: 6,
  actions: 6,
  jobs: 8,
  machines: 6,
  sources: 6,
  clusters: 4,
};

/**
 * With nothing typed: recent choices, every page and every action, so the list shows what there
 * is. With a query: the best matches of each kind, the kind with the closest match first.
 */
export function searchItems(
  items: PaletteItem[],
  query: string,
  recent: string[],
  allJobs?: (query: string) => PaletteItem | null,
): ResultGroup[] {
  if (!query.trim()) {
    const plain = (group: PaletteGroup, list: PaletteItem[]): ResultGroup => ({
      group,
      results: list.map((item) => ({ item, ranges: [] })),
    });
    const remembered = recent
      .map((id) => items.find((item) => item.id === id))
      .filter((item): item is PaletteItem => !!item)
      .slice(0, limits.recent);
    return [
      plain('recent', remembered),
      plain(
        'pages',
        items.filter((item) => item.group === 'pages'),
      ),
      plain(
        'actions',
        items.filter((item) => item.group === 'actions'),
      ),
    ].filter((group) => group.results.length);
  }
  const scored = new Map<PaletteGroup, (Result & { score: number })[]>();
  // The job whose id was typed in full leads, whatever else begins the same way.
  const typed = `:${query.trim().toLowerCase()}`;
  const exact = ({ id, fold }: PaletteItem) =>
    !!fold && !fold.id.endsWith(typed) && id.toLowerCase().endsWith(typed);
  const found = items.flatMap((item) => {
    const match = matchText(query, item.label, item.keywords);
    if (!match) return [];
    return exact(item)
      ? [{ item: { ...item, fold: undefined }, ...match, score: 1000 }]
      : [{ item, ...match }];
  });
  // Several of a kind are its one row; that row, when it matched itself, stands alone.
  const sizes = new Map<PaletteItem, number>();
  for (const { item } of found)
    if (item.fold) sizes.set(item.fold, (sizes.get(item.fold) ?? 0) + 1);
  const shown = new Set<PaletteItem>();
  for (let match of found) {
    const { fold } = match.item;
    if (fold && sizes.get(fold)! > 1) {
      if (shown.has(fold)) continue;
      shown.add(fold);
      const own = matchText(query, fold.label, fold.keywords);
      match = { item: fold, score: own?.score ?? match.score, ranges: own?.ranges ?? [] };
    }
    const { item } = match;
    const list = scored.get(item.group) ?? [];
    list.push({ item, ranges: match.ranges, score: match.score });
    scored.set(item.group, list);
  }
  return [...scored]
    .map(([group, list]) => {
      // Array.sort is stable: equal scores keep the order the pages list them in.
      const best = list.sort((a, b) => b.score - a.score).slice(0, limits[group]);
      const more = group === 'jobs' && list.length > best.length && allJobs?.(query);
      if (more) best.push({ item: more, ranges: [], score: 0 });
      return { group, results: best, top: best[0].score };
    })
    .sort(
      (a, b) => b.top - a.top || paletteGroups.indexOf(a.group) - paletteGroups.indexOf(b.group),
    )
    .map(({ group, results }) => ({ group, results }));
}

const STORAGE_KEY = 'computedeck.palette.recent';

export function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Remember a choice on this device; the newest first, each once. */
export function rememberRecent(id: string) {
  try {
    const next = [id, ...readRecent().filter((item) => item !== id)].slice(0, 8);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* Without storage the palette simply has no recent list. */
  }
}
