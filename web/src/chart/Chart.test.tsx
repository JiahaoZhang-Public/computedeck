// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chart } from './Chart';
import { chartFixture } from './test-data';
import { absoluteTime } from '../format';
import { setLocale, t } from '../i18n';

const container = document.createElement('div');
const root = createRoot(container);
const start = Date.parse('2026-01-15T12:00:00Z');
/** 48 five-minute buckets, their values counting up, of the utilization series. */
function data() {
  const value = chartFixture(
    Array.from({ length: 48 }, (_, i) => ({
      at: new Date(start + i * 300000).toISOString(),
      allocated_gpus: i,
      gpu_utilization: i,
      coverage_count: 1,
    })),
    '2026-01-15T16:00:00Z',
  );
  value.series = [value.series[0]];
  return value;
}
beforeEach(() => {
  document.body.append(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await act(async () => root.render(null));
  container.remove();
  setLocale('en');
  vi.unstubAllGlobals();
});
const plot = () => container.querySelector<HTMLDivElement>('.chart-plot')!;
const readout = () => container.querySelector('.chart-readout')!;
const pinned = () => readout().getAttribute('data-pinned');
const from = () =>
  new URLSearchParams(container.querySelector('a')!.hash.split('?')[1]).get('from');
async function key(key: string, options: KeyboardEventInit = {}) {
  await act(async () =>
    plot().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options })),
  );
}
async function show(value = data(), props: Partial<Parameters<typeof Chart>[0]> = {}) {
  await act(async () => root.render(<Chart data={value} title="GPU use" {...props} />));
}
const at = (index: number) => new Date(start + index * 300000).toISOString();

describe.each(['en', 'zh-CN'] as const)('chart input %s', (locale) => {
  beforeEach(() => setLocale(locale));

  it('has one tab stop, moves by bucket and hour, pins, and takes the range and page keys', async () => {
    const onRange = vi.fn();
    const onPage = vi.fn();
    await show(data(), { onRange, onPage });
    expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(plot().getAttribute('aria-label')).toBe('GPU use');
    expect(plot().getAttribute('aria-describedby')!.split(' ')).toHaveLength(2);
    await key('Home');
    expect(container.querySelector('[aria-live]')!.textContent).toContain('0%');
    await key('ArrowRight', { shiftKey: true });
    await key('Enter');
    expect(pinned()).toBe('true');
    expect(from()).toBe(at(10));
    await key('PageDown');
    expect(from()).toBe(at(22));
    await key('PageUp');
    await key('ArrowLeft');
    expect(from()).toBe(at(9));
    await key('Escape');
    expect(pinned()).toBe('false');
    await key('End');
    await key('Enter');
    expect(from()).toBe(at(47));
    for (const digit of ['1', '2', '3', '4']) await key(digit);
    expect(onRange.mock.calls).toEqual([['24h'], ['7d'], ['week'], ['lastweek']]);
    await key('1', { isComposing: true });
    await key('2', { ctrlKey: true });
    expect(onRange).toHaveBeenCalledTimes(4);
    plot().focus();
    await key('[');
    await key(']');
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'isComposing']) {
      await key('[', { [modifier]: true });
      await key(']', { [modifier]: true });
    }
    expect(onPage.mock.calls).toEqual([[-1], [1]]);
    expect(document.activeElement).toBe(plot());
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    plot().dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('pins on tap, lets go on a second tap, and never replaces a pinned figure on hover', async () => {
    await show();
    plot().getBoundingClientRect = () => ({ left: 0, width: 640 }) as DOMRect;
    const pointer = async (type: string, clientX: number, extra: object = {}) => {
      const event = new MouseEvent(type, { clientX, clientY: 40, bubbles: true });
      for (const [name, value] of Object.entries(extra))
        Object.defineProperty(event, name, { value });
      await act(async () => plot().dispatchEvent(event));
    };
    await pointer('click', 240);
    expect(pinned()).toBe('true');
    const held = readout().textContent;
    await pointer('pointermove', 500, { pointerType: 'mouse' });
    expect(readout().textContent).toBe(held);
    await pointer('click', 240);
    expect(pinned()).toBe('false');
    const loose = readout().textContent;
    await pointer('pointermove', 500, { pointerType: 'touch' });
    expect(readout().textContent).toBe(loose);
    // A finger that drags was scrolling the page: it pins nothing.
    await pointer('pointerdown', 240);
    await pointer('pointermove', 500, { pointerType: 'touch', buttons: 1 });
    await pointer('click', 500);
    expect(pinned()).toBe('false');
  });

  it('keeps the pinned moment while the data changes beneath it', async () => {
    const original = data();
    await show(original);
    await key('Home');
    await key('Enter');
    const changed = structuredClone(original);
    changed.series[0].buckets[47].value = 99;
    await show(changed);
    expect(pinned()).toBe('true');
    expect(from()).toBe(at(0));
  });

  it('heads the plot with its average, and says whose moment a selected figure is', async () => {
    await show();
    // 0 … 47 weigh the same, so the mean is 23.5.
    expect(readout().textContent).toBe(t('chart.busyAverage', { value: '24%' }));
    await key('Home');
    expect(readout().textContent).toContain('0%');
    expect(readout().querySelector('[title]')!.getAttribute('title')).toBe(absoluteTime(at(0)));
    const gpus = data();
    gpus.series = [
      {
        ...chartFixture([
          { at: at(0), allocated_gpus: 6, gpu_utilization: null, coverage_count: 1 },
        ]).series[1],
      },
    ];
    await act(async () => root.render(null));
    await show(gpus);
    expect(readout().textContent).toBe(
      t('chart.inUseAverage', { value: `6 ${t('chart.gpuUnit')}` }),
    );
  });

  it('labels a live plot "now", a past one with its end, and says why there is no plot', async () => {
    const value = data();
    await show(value);
    const ticks = () => container.querySelector('.chart-ticks')!;
    expect(ticks().lastElementChild!.textContent).toBe(t('chart.now'));
    await show({ ...value, as_of: '2026-01-16T16:00:00Z' });
    expect(ticks().lastElementChild!.textContent).not.toBe(t('chart.now'));
    const empty = chartFixture([]);
    await show(empty);
    expect(container.querySelector('.chart-empty')!.textContent).toBe(t('chart.noLastSample'));
    expect(container.querySelector('.chart-plot')).toBeNull();
    await show({ ...empty, last_sample: value.start });
    expect(container.querySelector('.chart-empty')!.textContent).toContain(t('chart.lastSample'));
  });
});

it('lets Escape pass unless it has a pinned figure to let go', async () => {
  const bubbled = vi.fn();
  window.addEventListener('keydown', bubbled);
  try {
    await show();
    const loose = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => plot().dispatchEvent(loose));
    expect(loose.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    await key('Enter');
    bubbled.mockClear();
    const held = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => plot().dispatchEvent(held));
    expect(held.defaultPrevented).toBe(true);
    expect(bubbled).not.toHaveBeenCalled();
    expect(pinned()).toBe('false');
  } finally {
    window.removeEventListener('keydown', bubbled);
  }
});

it('measures the plot in CSS pixels and stops watching it when it goes', async () => {
  let resize!: ResizeObserverCallback;
  const observe = vi.fn(),
    disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  await show();
  expect(observe).toHaveBeenCalledWith(plot());
  await act(async () =>
    resize([{ contentRect: { width: 320 } } as ResizeObserverEntry], {} as ResizeObserver),
  );
  expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 320 112');
  await act(async () => root.render(null));
  expect(disconnect).toHaveBeenCalledTimes(1);
});
