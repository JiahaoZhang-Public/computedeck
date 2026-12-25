// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Bars } from './Bars';
import type { Bar } from './Bars';
import { setLocale, t } from '../i18n';

const container = document.createElement('div');
const root = createRoot(container);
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
const week: Bar[] = [
  { key: 1, value: null, text: 'No data', name: 'Mon', gap: true },
  { key: 2, value: null, text: 'No data', name: 'Tue', gap: true },
  { key: 3, value: 0, text: '$0', name: 'Wed' },
  { key: 4, value: 10, text: '$10+', name: 'Thu', gap: true },
  { key: 5, value: 20, text: '$20', name: 'Today', tick: 'Today' },
  { key: 6, value: null, text: '', name: 'later', future: true },
];
async function show(bars = week) {
  await act(async () =>
    root.render(<Bars bars={bars} label="Cost per day" columns={['Day', 'USD']} scale={String} />),
  );
}
const all = <T extends Element = HTMLElement>(selector: string) => [
  ...container.querySelectorAll<T & HTMLElement>(selector),
];
const marks = () => all('[role="img"]');
const reading = () => container.querySelector('.bars-reading')!.textContent;

it('shows a day without data as missing, never as a bar of zero', async () => {
  await show();
  // Two unrecorded days share one wash that says so; a partly recorded day is a paler bar.
  const washes = all('.bars-gap');
  expect(washes.map((wash) => wash.textContent)).toEqual([t('chart.noData')]);
  expect(all('.bar.partly')).toHaveLength(1);
  expect(marks().map((mark) => mark.querySelector('i')?.style.height)).toEqual([
    undefined,
    undefined,
    '0%',
    '50%',
    '100%',
  ]);
  expect(marks()[0].getAttribute('aria-label')).toBe('Mon: No data');
  // An hour or a day still to come is neither.
  expect(all('.bar')).toHaveLength(6);
});

it('says what the grey is only where it is asked to', async () => {
  const caption = () => container.querySelector('figcaption')!.textContent;
  await show();
  expect(caption()).toBe(`Cost per day · ${t('chart.partKey')}`);
  await act(async () =>
    root.render(
      <Bars bars={week} label="Cost per hour" columns={['Hour', 'USD']} scale={String} keyed />,
    ),
  );
  expect(caption()).toBe(`Cost per hour · ${t('chart.gapKey')} · ${t('chart.partKey')}`);
});

it('marks no bar of a period that is over until one is pointed at', async () => {
  const bars = week.slice(2, 5);
  await act(async () =>
    root.render(<Bars bars={bars} label="Cost" columns={['Day', 'USD']} scale={String} over />),
  );
  expect(reading()).toBe('');
  await act(async () => marks()[1].focus());
  expect(reading()).toContain('$10+');
});

it('is one tab stop on the latest bar, moved with the arrow keys, and says what it is on', async () => {
  await show();
  expect(container.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe(
    'Cost per day',
  );
  expect(marks().map((mark) => mark.tabIndex)).toEqual([-1, -1, -1, -1, 0]);
  expect(reading()).toBe('Today $20');
  const press = async (key: string) =>
    act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  await act(async () => marks()[4].focus());
  await press('ArrowLeft');
  expect(document.activeElement).toBe(marks()[3]);
  expect(reading()).toBe('Thu $10+');
  await press('Home');
  expect(reading()).toBe('No data Mon');
  await press('ArrowLeft');
  expect(document.activeElement).toBe(marks()[0]);
  await press('End');
  expect(document.activeElement).toBe(marks()[4]);
});

it('stands the figure over its bar, with the name beside it towards the middle', async () => {
  await show();
  const place = () => container.querySelector<HTMLElement>('.bars-reading span')!.style;
  // The fifth of six bars: a bar and a half from the right.
  expect([place().left, place().right.includes('25%')]).toEqual(['', true]);
  await act(async () => marks()[1].focus());
  expect([place().left.includes('25%'), place().right]).toEqual([true, '']);
  expect(reading()).toBe('No data Tue');
});

it('follows a mouse and returns to the latest, but keeps what a finger tapped', async () => {
  await show();
  const plot = container.querySelector<HTMLElement>('.bars-plot')!;
  plot.getBoundingClientRect = () => ({ left: 0, width: 600 }) as DOMRect;
  const pointer = async (type: string, clientX: number, pointerType: string) => {
    const event = new MouseEvent(type, { clientX, bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    await act(async () => plot.dispatchEvent(event));
  };
  await pointer('pointermove', 250, 'mouse');
  expect(reading()).toBe('$0 Wed');
  // Over the hour still to come there is nothing to say.
  await pointer('pointermove', 550, 'mouse');
  expect(reading()).toBe('$0 Wed');
  await pointer('pointerout', 0, 'mouse');
  expect(reading()).toBe('Today $20');
  await pointer('pointerdown', 350, 'touch');
  await pointer('pointerout', 0, 'touch');
  expect(reading()).toBe('Thu $10+');
});

it('gives a screen reader every figure as a table', async () => {
  await show();
  expect(container.querySelector('.sr-only table caption')!.textContent).toBe('Cost per day');
  expect(all('tbody tr').map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
    ['Mon', 'No data'],
    ['Tue', 'No data'],
    ['Wed', '$0'],
    [t('usage.partly', { name: 'Thu' }), '$10+'],
    ['Today', '$20'],
  ]);
});
