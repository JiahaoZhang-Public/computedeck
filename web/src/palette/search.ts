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
export function searchItems(items: PaletteItem[], query: string, recent: string[]): ResultGroup[] {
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
  for (const item of items) {
    const match = matchText(query, item.label, item.keywords);
    if (!match) continue;
    const list = scored.get(item.group) ?? [];
    list.push({ item, ranges: match.ranges, score: match.score });
    scored.set(item.group, list);
  }
  return [...scored]
    .map(([group, list]) => {
      // Array.sort is stable: equal scores keep the order the pages list them in.
      const best = list.sort((a, b) => b.score - a.score).slice(0, limits[group]);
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
