import { test as base, expect, type Page } from '@playwright/test';

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

/**
 * A size given at the default text size, as computed here: touch screens scale all text up. The
 * browser says it itself, as each writes the decimals its own way.
 */
export const textSize = (page: Page, px: number) =>
  page.evaluate((size) => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.fontSize = `${size / 16}rem`;
    const computed = getComputedStyle(probe).fontSize;
    probe.remove();
    return computed;
  }, px);

export const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const configuredDemoNow = process.env.COMPUTEDECK_DEMO_NOW;
if (!configuredDemoNow)
  throw new Error('COMPUTEDECK_DEMO_NOW is required; run bash scripts/check-ui.sh');
export const demoNow = configuredDemoNow;

async function setupPage(page: Page, baseURL: string | undefined, locale: string | undefined) {
  if (!baseURL) throw new Error('Run bash scripts/check-ui.sh to start the isolated service');
  const origin = new URL(baseURL).origin;
  const blocked: string[] = [];
  const errors: string[] = [];
  const serverErrors: string[] = [];
  const responses: Promise<void>[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).origin !== origin || response.status() < 500) return;
    responses.push(
      response.serverAddr().then((address) => {
        // route.fulfill fixtures have no service connection.
        if (address) serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`);
      }),
    );
  });
  page.on('pageerror', (error) => {
    // WebKit reports a resize notification it put off to the next frame as a page error. The
    // notification is still delivered and nothing is thrown in the page; seen on the Linux
    // runner when a sheet's lazy form arrives while its first size is being reported.
    if (error.message === 'ResizeObserver loop completed with undelivered notifications.') return;
    errors.push(error.message);
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      blocked.push(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    // Environment metadata is not example data. Keep machine names, paths and service
    // startup time out of public screenshots; all metrics still come from the real API.
    if (url.pathname === '/api/health') {
      const response = await route.fetch();
      if (response.status() >= 500) {
        serverErrors.push(`${response.status()} /api/health`);
        return route.fulfill({ response });
      }
      const health = await response.json();
      if (health.unchanged === true) return route.fulfill({ response });
      return route.fulfill({
        response,
        json: {
          ...health,
          server_host: 'example.test',
          database_path: '/tmp/computedeck-example/computedeck.sqlite',
          started_at: demoNow,
        },
      });
    }
    return route.continue();
  });
  await page.clock.setFixedTime(new Date(demoNow));
  await page.addInitScript((language) => {
    localStorage.setItem('computedeck.locale', language);
  }, locale ?? 'en');
  return async () => {
    await Promise.all(responses);
    expect(serverErrors, 'Service 5xx responses').toEqual([]);
    expect(blocked, 'Unexpected non-local requests (aborted)').toEqual([]);
    expect(errors, 'Browser runtime errors').toEqual([]);
  };
}

export const test = base.extend<{ freshPage: Page }>({
  page: async ({ page, baseURL, locale }, run) => {
    const check = await setupPage(page, baseURL, locale);
    try {
      await run(page);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await check();
    }
  },
  freshPage: async (
    {
      browser,
      contextOptions,
      baseURL,
      viewport,
      locale,
      colorScheme,
      hasTouch,
      timezoneId,
      reducedMotion,
      serviceWorkers,
    },
    run,
  ) => {
    // Same resolved project options; no cookies, storage or scroll history from the first page.
    const context = await browser.newContext({
      ...contextOptions,
      baseURL,
      viewport,
      locale,
      colorScheme,
      hasTouch,
      timezoneId,
      reducedMotion,
      serviceWorkers,
    });
    try {
      const page = await context.newPage();
      const check = await setupPage(page, baseURL, locale);
      try {
        await run(page);
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await check();
      }
    } finally {
      await context.close();
    }
  },
});
export { expect };

export async function ready(page: Page) {
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  // Page-specific reads (history, events, tool settings) start after the dashboard.
  await page.waitForLoadState('networkidle');
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('main')).not.toBeEmpty();
}

/** Opens the menu beside the job list's search and chooses from it. */
export async function jobsMenu(page: Page, name: string) {
  await page.locator('.jobs-find button[aria-haspopup]').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

export async function fontGuard(page: Page, locale = 'en') {
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  if (!locale.startsWith('zh')) return;
  const session = await page.context().newCDPSession(page);
  try {
    await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.id = 'cjk-font-probe';
      probe.textContent = '集群排队数据';
      probe.style.fontFamily = getComputedStyle(document.querySelector('main')!).fontFamily;
      document.body.append(probe);
    });
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const { nodeId } = await session.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#cjk-font-probe',
    });
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
    const used = fonts.filter((font) => font.glyphCount > 0).map((font) => font.familyName);
    // A Mac set to Chinese gives PingFang SC by its Chinese name.
    const expected =
      process.platform === 'linux'
        ? /Noto Sans CJK SC/
        : /PingFang SC|[苹蘋]方-[简簡]|Hiragino Sans GB|Microsoft YaHei|Noto Sans CJK SC/;
    expect(used.length, 'No CJK glyphs rendered').toBeGreaterThan(0);
    expect(
      used.every((font) => expected.test(font)),
      `Unexpected Han fonts: ${used.join(', ')}`,
    ).toBe(true);
  } finally {
    await page.locator('#cjk-font-probe').evaluate((node) => node.remove());
    await session.detach();
  }
}
