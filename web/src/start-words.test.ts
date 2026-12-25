import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import start from './locales/en';
import pages from './locales/en.pages';

const source = (file: string) => readFileSync(file, 'utf8');
const src = import.meta.dirname;

/** The files the start page loads without waiting for the other pages' words. */
function startFiles(): Map<string, string> {
  const files = new Map<string, string>();
  // Overview loads its own parts with lazyPart, and the first menu brings the menu code.
  const parts = [
    ...source(path.join(src, 'pages/Overview.tsx')).matchAll(/import\('(\.[^']+)'\)/g),
  ];
  const queue = ['main', 'layers/Popover', ...parts.map((part) => path.join('pages', part[1]))].map(
    (name) => path.join(src, name),
  );
  while (queue.length) {
    const base = queue.pop()!;
    const file = [`${base}.tsx`, `${base}.ts`].find((name) => {
      try {
        return !!source(name);
      } catch {
        return false;
      }
    });
    if (!file || files.has(file) || file.includes(`${path.sep}locales${path.sep}`)) continue;
    const text = source(file);
    files.set(file, text);
    for (const [, from] of text.matchAll(
      /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?'(\.[^']+)'/gms,
    ))
      queue.push(path.resolve(path.dirname(file), from));
  }
  return files;
}

describe('the words that load with the start page', () => {
  const files = startFiles();

  it('finds the start page', () => {
    const names = [...files.keys()].map((file) => path.relative(src, file));
    expect(names).toEqual(expect.arrayContaining(['App.tsx', 'ui.tsx', 'pages/OverviewSide.tsx']));
    expect(names).not.toContain('pages/Jobs.tsx');
  });

  it('cover every word it names', () => {
    const missing = [...files].flatMap(([file, text]) =>
      [...text.matchAll(/['"`]([a-z]\w*(?:\.[\w-]+)+)['"`]/g)]
        .filter(([, key]) => key in pages)
        .map(([, key]) => `${path.basename(file)}: ${key}`),
    );
    expect(missing).toEqual([]);
  });

  it('cover every word it puts together', () => {
    const missing = [...files].flatMap(([file, text]) =>
      [...text.matchAll(/`([a-z]\w*\.(?:[\w.-]|\$\{[^`}]+\})*\$\{[^`}]+\}[\w.-]*)`/g)].flatMap(
        ([, template]) => {
          // Between dots a part is one name; right after a word it is a form: '' or '.day'.
          const pattern = new RegExp(
            `^${template
              .replaceAll('.', '\\.')
              .replace(/(?<=\.)\$\{[^}]+\}/g, '[^.]+')
              .replace(/\$\{[^}]+\}/g, '[\\w.]*')}(?:\\.one)?$`,
          );
          return Object.keys(pages)
            .filter((key) => pattern.test(key))
            .map((key) => `${path.basename(file)}: ${key}`);
        },
      ),
    );
    expect(missing).toEqual([]);
  });

  it('keep each word in one place, with its count of one beside it', () => {
    expect(Object.keys(pages).filter((key) => key in start)).toEqual([]);
    expect(Object.keys(pages).filter((key) => key.replace(/\.one$/, '') in start)).toEqual([]);
    // Any page can show a message of the server, the start page first.
    expect(Object.keys(pages).filter((key) => key.startsWith('msg.'))).toEqual([]);
  });
});
