import { test, expect, ready, textSize } from './fixtures';

// The browser's own text size, set to twice the usual one as a reader would in its settings.
test.use({ launchOptions: { args: ['--blink-settings=defaultFontSize=32'] } });
test.skip(({ browserName }) => browserName !== 'chromium', 'The setting is Chromium’s own');

test('text at twice the size reaches every page and none scrolls sideways', async ({ page }) => {
  for (const id of [
    'overview',
    'jobs',
    'plan',
    'resources',
    'cloud',
    'usage',
    'activity',
    'sources',
    'notify',
    'chat',
    'toolbox',
    'settings',
    'help',
  ]) {
    await page.goto(`/?demo=true#/${id}`);
    await ready(page);
    expect(parseFloat(await textSize(page, 16)), id).toBeGreaterThanOrEqual(32);
    const spare = await page.evaluate(() => {
      const { clientWidth, scrollWidth } = document.documentElement;
      return clientWidth - scrollWidth;
    });
    expect(spare, id).toBeGreaterThanOrEqual(0);
  }
});
