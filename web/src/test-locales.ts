// Unit tests use synchronous translations in both languages. Browser tests exercise cold loads.
import { afterEach } from 'vitest';
import { loadLocale, loadPageWords } from './i18n';

await loadPageWords();
await Promise.all([loadLocale('en'), loadLocale('zh-CN')]);

// Of two siblings with one key React keeps the old one when the content changes: a job's panel
// once showed the commands that cancel another. React only says so on the console.
const report = console.error;
const doubled: unknown[][] = [];
console.error = (...said: unknown[]) => {
  if (String(said[0]).includes('two children with the same key')) doubled.push(said);
  report(...said);
};
afterEach(() => {
  const [first] = doubled.splice(0);
  if (first) throw new Error(`Two siblings share the key ${String(first[1])}`);
});

// jsdom has no top layer or media-query engine. Browser tests cover inert and geometry.
if (typeof window !== 'undefined') {
  if (!window.matchMedia)
    window.matchMedia = (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    });
  if (!globalThis.ResizeObserver)
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
}
