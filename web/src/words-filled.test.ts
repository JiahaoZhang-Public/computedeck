import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import en from './locales/en';
import enPages from './locales/en.pages';
import zh from './locales/zh-CN';
import zhPages from './locales/zh-CN.pages';

const languages = { en: { ...en, ...enPages }, 'zh-CN': { ...zh, ...zhPages } };
/** Shows what a reader may type into a message of their own. */
const ABOUT_BLANKS = 'notify.rule.templatePlaceholder';
const blanks = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);

/** The keys a call may name: 'a', or both of `x ? 'a' : 'b'`. Any other is not followed. */
function keys(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...keys(node.whenTrue), ...keys(node.whenFalse)];
  return [];
}

/** The names a call gives; undefined where they are not written out in it. */
function given(node?: ts.Expression): Set<string> | undefined {
  if (!node) return new Set();
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const names = node.properties.map((property) => property.name?.getText());
  return names.every((name) => name !== undefined) ? new Set(names as string[]) : undefined;
}

describe('every sentence', () => {
  it('gets all it leaves open from the code that says it', () => {
    const open: string[] = [];
    let calls = 0;
    for (const name of globSync('**/*.{ts,tsx}', { cwd: import.meta.dirname })) {
      if (/\.test\.|^locales/.test(name)) continue;
      const text = readFileSync(path.join(import.meta.dirname, name), 'utf8');
      const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        ts.forEachChild(node, visit);
        if (!ts.isCallExpression(node) || node.expression.getText() !== 't') return;
        const params = given(node.arguments[1]);
        if (!params) return;
        for (const key of keys(node.arguments[0])) {
          calls++;
          if (key === ABOUT_BLANKS) continue;
          for (const [language, words] of Object.entries(languages))
            for (const blank of blanks((words as Record<string, string>)[key] ?? ''))
              if (!params.has(blank)) open.push(`${name}: ${language} ${key} {${blank}}`);
        }
      };
      visit(file);
    }
    expect(calls).toBeGreaterThan(1000);
    expect(open).toEqual([]);
  });
});
