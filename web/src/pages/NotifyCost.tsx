import { useState, type RefObject } from 'react';
import { api } from '../api';
import { money } from '../format';
import { FieldError } from '../formParts';
import { errorText, locale, t } from '../i18n';
import { currenciesInUse, readLimit } from '../notify';
import type { Ctx } from './shared';

/** The sign that amounts in this currency are written with. */
const signOf = (currency: string) =>
  new Intl.NumberFormat(locale(), { style: 'currency', currency })
    .formatToParts(0)
    .find((part) => part.type === 'currency')!.value;

interface Props {
  ctx: Ctx;
  /** The switch was pressed with no amount to watch. */
  asked: boolean;
  blocked: () => boolean;
  onSaved: () => void;
}

/** The amounts beside "A day costs more than", one for each currency machines are priced in. */
export function CostLimits({
  fields,
  ...props
}: Props & { fields: RefObject<HTMLSpanElement | null> }) {
  const { ctx } = props;
  const limits = ctx.data.cost_limits ?? {};
  const used = currenciesInUse(ctx.data);
  if (ctx.readOnly)
    return (
      <span>
        {Object.entries(limits)
          .map(([code, sum]) => money(sum, code))
          .join(` ${t('notify.limit.or')} `)}
      </span>
    );
  return (
    <span ref={fields}>
      {(used.length ? used : ['USD']).map((currency, index, all) => (
        <CostLimit
          key={currency}
          {...props}
          currency={currency}
          first={!index}
          several={all.length > 1}
        />
      ))}
    </span>
  );
}

/** The amount in one currency, saved when its field is left. */
function CostLimit({
  ctx,
  currency,
  first,
  several,
  asked,
  blocked,
  onSaved,
}: Props & { currency: string; first: boolean; several: boolean }) {
  const limits = ctx.data.cost_limits ?? {};
  const saved = limits[currency];
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState('');
  const error =
    refused || (asked && first && !saved && draft === null ? t('notify.limit.format') : '');

  function restore() {
    setDraft(null);
    setRefused('');
  }
  async function save(text: string) {
    let next = Object.fromEntries(Object.entries(limits).filter(([code]) => code !== currency));
    if (text.trim()) {
      const { limit, error } = readLimit(ctx.data, text, currency);
      if (!limit) return setRefused(error);
      if (limit.amount === limits[limit.currency]) return restore();
      next = { ...limits, [limit.currency]: limit.amount };
    } else if (!saved) return restore();
    else if (!Object.keys(next).length) {
      // With no amount at all there is nothing to watch: that is what the switch is for.
      ctx.notify(t('notify.limit.kept', { limit: money(saved, currency) }));
      return restore();
    }
    if (blocked()) return restore();
    try {
      await api('/settings', { cost_limits: next }, 'PUT');
      await ctx.reload();
      restore();
      ctx.notify(t('notify.limit.saved'));
      onSaved();
    } catch (reason) {
      setRefused(errorText(reason, 'error.save'));
    }
  }
  const text = draft ?? (saved ? String(saved) : '');
  return (
    <>
      <span className="nowrap">
        {!first && `${t('notify.limit.or')} `}
        <span aria-hidden="true">{signOf(currency)}</span>{' '}
        <input
          name={currency}
          size={5}
          inputMode="decimal"
          aria-label={t('notify.limit.amount', { currency })}
          aria-invalid={!!error || undefined}
          placeholder={several ? t('notify.limit.none') : undefined}
          value={text}
          onChange={(event) => {
            setDraft(event.target.value);
            setRefused('');
          }}
          onBlur={() => {
            if (draft !== null) void save(draft);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void save(text);
            if (event.key === 'Escape' && draft !== null) {
              event.stopPropagation();
              restore();
            }
          }}
        />
      </span>{' '}
      <FieldError text={error} />
    </>
  );
}
