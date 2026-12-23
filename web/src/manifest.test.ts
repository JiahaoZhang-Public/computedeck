import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { pageTitles } from './app/nav';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url));
const manifest = JSON.parse(read('public/manifest.webmanifest').toString());

it('names icons that exist at the size it states', () => {
  for (const { src, sizes } of manifest.icons) {
    const png = read(`public${src}`);
    // A PNG states its width and height right after its header.
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  }
  expect(manifest.icons.map((icon: { purpose?: string }) => icon.purpose)).toContain('maskable');
});

it('opens pages that exist, and is linked from the page with its icon', () => {
  for (const { url } of manifest.shortcuts)
    expect(Object.keys(pageTitles)).toContain(url.replace('/#/', ''));
  const html = read('index.html').toString();
  for (const file of ['manifest.webmanifest', 'apple-touch-icon.png']) {
    expect(html).toContain(`href="/${file}"`);
    expect(existsSync(new URL(`../public/${file}`, import.meta.url))).toBe(true);
  }
});
