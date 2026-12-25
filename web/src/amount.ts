/** An amount of money as people type it: a price, or a limit on a day's cost. */

/** A comma before three digits could mean thousands: it is refused. */
const AMOUNT = '[0-9]{1,6}([.,][0-9]{1,2}|[.][0-9]{3,6})?';
/** With a sign before it, or a sign, 元 or a code after it, as a machine read over SSH takes. */
export const PRICE = `[$€£¥￥] ?${AMOUNT}|${AMOUNT}( ?([A-Z]{3}|[$€£¥￥元]))?`;

/** The currency a sign or a code stands for. $ keeps a dollar already chosen, and ¥ a yen. */
function currencyOf(sign: string, chosen: string) {
  if (/[A-Z]/.test(sign)) return sign;
  if (sign === '$') return ['CAD', 'AUD', 'SGD'].includes(chosen) ? chosen : 'USD';
  if (sign === '€') return 'EUR';
  if (sign === '£') return 'GBP';
  return chosen === 'JPY' && sign !== '元' ? chosen : 'CNY';
}

/** What was typed, as a number and a currency, or null where it is no amount. */
export function readAmount(text: string, chosen: string) {
  const typed = text.trim();
  if (!new RegExp(`^(${PRICE})$`).test(typed)) return null;
  const [sign = ''] = typed.match(/[$€£¥￥元]|[A-Z]{3}/) ?? [];
  const amount = Number(typed.replace(sign, '').trim().replace(',', '.'));
  return { amount, currency: sign ? currencyOf(sign, chosen) : chosen };
}
