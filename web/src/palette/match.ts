import { findWord } from '../pages/util';

/** How well a typed query fits a label; `ranges` are the label's matched stretches. */
export type Match = { score: number; ranges: [number, number][] };

const boundary = /[\s\-_/.:·@()[\]]/;

function startsWord(text: string, index: number) {
  return index === 0 || boundary.test(text[index - 1]);
}

/** One letter counts only where a word starts: "cluster d" is not every label with a "d". */
const holds = (text: string, word: string) =>
  /^[a-z]$/.test(word)
    ? text.split(boundary).some((part) => part.startsWith(word))
    : findWord(text, word) >= 0;

/** One word inside the label: earlier is better, the start of a word better still. */
function wordIn(label: string, word: string): Match | null {
  let index = findWord(label, word);
  if (index < 0) return null;
  // Prefer an occurrence that starts a word ("gpu" in "dev-gpu-01" over "xgpu").
  for (let next = index; next >= 0; next = findWord(label, word, next + 1)) {
    if (startsWord(label, next)) {
      index = next;
      break;
    }
  }
  const score = 100 - Math.min(index, 30) + (index === 0 ? 40 : startsWord(label, index) ? 20 : 0);
  return { score, ranges: [[index, index + word.length]] };
}

/** Letters in order with gaps ("wtr" for "Where to run"); only worth trying for short queries. */
function subsequence(label: string, query: string): Match | null {
  const ranges: [number, number][] = [];
  let at = 0;
  let score = 30;
  for (const letter of query) {
    const index = label.indexOf(letter, at);
    // An abbreviation starts where a word starts: "wtr", not letters from mid-word.
    if (index < 0 || (!at && !startsWord(label, index))) return null;
    if (startsWord(label, index)) score += 6;
    const last = ranges.at(-1);
    if (last && last[1] === index) last[1] = index + 1;
    else {
      // Every gap costs; letters scattered across a long label are not a match.
      if (last) score -= Math.min(index - last[1], 8);
      ranges.push([index, index + 1]);
    }
    at = index + 1;
  }
  return score > 12 ? { score, ranges } : null;
}

function merge(ranges: [number, number][]) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

/**
 * Rank a label against a query, or null when it does not fit. Every word of the query must be
 * found in the label or in a keyword; keywords match without marking the label.
 */
export function matchText(
  query: string,
  label: string,
  keywords: readonly string[] = [],
): Match | null {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, ranges: [] };
  const text = label.toLowerCase();
  const extra = keywords.map((keyword) => keyword.toLowerCase());
  const whole = words.join(' ');
  const exact = wordIn(text, whole);
  if (exact) return { score: exact.score + 60, ranges: exact.ranges };
  // Several words as one of its own: "cluster a" is not Cluster B's job of a user called alice.
  if (words.length > 1 && extra.some((keyword) => keyword.startsWith(whole)))
    return { score: 100, ranges: [] };
  let score = 0;
  const ranges: [number, number][] = [];
  for (const word of words) {
    const found = holds(text, word) ? wordIn(text, word) : null;
    if (found) {
      score += found.score;
      ranges.push(...found.ranges);
    } else if (extra.some((keyword) => holds(keyword, word))) {
      score += extra.some((keyword) => keyword.startsWith(word)) ? 55 : 45;
    } else {
      // ASCII only: a subsequence of Han characters is not how anyone abbreviates. Nor is a
      // number: its digits scattered are another number.
      const loose =
        words.length === 1 && word.length >= 2 && /^(?!\d)[\x21-\x7e]+$/.test(word)
          ? subsequence(text, word)
          : null;
      if (!loose) return null;
      score += loose.score;
      ranges.push(...loose.ranges);
    }
  }
  return { score: score / words.length, ranges: merge(ranges) };
}

/** Split a label into plain and matched pieces for rendering. */
export function highlight(label: string, ranges: [number, number][]) {
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push({ text: label.slice(at, start), hit: false });
    parts.push({ text: label.slice(start, end), hit: true });
    at = end;
  }
  if (at < label.length) parts.push({ text: label.slice(at), hit: false });
  return parts;
}
