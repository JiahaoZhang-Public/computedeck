import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { FieldError, FieldSwitch, useFieldErrors, useKeepEdits } from '../formParts';
import { t } from '../i18n';
import { OUTCOME_LABELS } from '../events';
import { channelName, EMPTY_RULE, EVENT_LABELS, hasCostLimit, listOf } from '../notify';
import type { NotifyState, Rule, RuleInput } from '../notify';
import { routeHash } from '../routes';
import type { Ctx } from './shared';

const BASE = '/plugins/notify';

type Preview = { subject: string; body: string; example: boolean };
/** Everything a rule can say, for what the page's own questions do not cover. */
export function RuleEditor({
  state,
  rule,
  ctx,
  away,
  onDone,
}: {
  state: NotifyState;
  rule?: Rule;
  ctx: Ctx;
  away: boolean;
  onDone: (saved: boolean) => void;
}) {
  // A new rule starts with no outcome ticked, which is every outcome: the failures alone are
  // what the switch "A job fails" is for.
  const channels = state.channels.slice(0, 1).map((c) => c.id);
  const start: RuleInput = rule ?? { ...EMPTY_RULE, outcomes: [], channels };
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const node = useRef<HTMLFormElement>(null);
  const kept = useKeepEdits(node, () => onDone(false));
  const invalid = (name: string) => !!errors[name] || undefined;
  const [preview, setPreview] = useState<(Preview & { agent: boolean }) | null>(null);
  const clusters = ctx.groups.filter((group) => group.kind === 'cluster');

  function read(form: HTMLFormElement): RuleInput {
    const data = new FormData(form);
    const all = (name: string) => data.getAll(name).map(String);
    return {
      name: String(data.get('name') ?? '').trim(),
      enabled: start.enabled,
      events: all('events'),
      clusters: all('clusters'),
      users: listOf(String(data.get('users') ?? '')),
      name_pattern: String(data.get('name_pattern') ?? '').trim(),
      channels: all('channels'),
      outcomes: all('outcomes'),
      subject: String(data.get('subject') ?? '').trim(),
      body: String(data.get('body') ?? '').trim(),
      include_log: data.get('include_log') === 'on',
      agent: data.get('agent') === 'on',
      instructions: String(data.get('instructions') ?? '').trim(),
    };
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    clear();
    try {
      await api(
        rule ? `${BASE}/rules/${encodeURIComponent(rule.id)}` : `${BASE}/rules`,
        read(target),
        rule ? 'PUT' : 'POST',
      );
      onDone(true);
    } catch (reason) {
      refuse(reason, target);
    }
  }

  async function showPreview(form: HTMLFormElement | null) {
    if (!form) return;
    try {
      const body = read(form);
      const shown = await api<Preview>(`${BASE}/rules/preview`, {
        ...body,
        name: body.name || 'preview',
        channels: body.channels.length ? body.channels : ['preview'],
        events: body.events.length ? body.events : EMPTY_RULE.events,
        outcomes: body.events.length ? body.outcomes : EMPTY_RULE.outcomes,
      });
      setPreview({ ...shown, agent: body.agent });
      clear();
    } catch (reason) {
      refuse(reason, form);
    }
  }

  return (
    <form {...form} ref={node} className="inline-editor" onSubmit={(event) => void save(event)}>
      {kept}
      <div className="form-grid one">
        <label>
          {t('notify.rule.name')}
          <input
            name="name"
            defaultValue={start.name}
            placeholder={t('common.example', { value: t('notify.rule.namePlaceholder') })}
            required
            maxLength={80}
            autoFocus
            aria-invalid={invalid('name')}
          />
          <FieldError text={errors.name} />
        </label>
        <fieldset className="choice-group" aria-invalid={invalid('events')}>
          <legend>{t('notify.rule.events')}</legend>
          {state.event_types.map((type) => (
            <label key={type} className="checkbox">
              <input
                type="checkbox"
                name="events"
                value={type}
                defaultChecked={start.events.includes(type)}
              />
              <span>
                {EVENT_LABELS[type] ? t(EVENT_LABELS[type]) : type}
                {type === 'cost.limit' && !hasCostLimit(ctx.data) && (
                  <small>{t('notify.limit.first')}</small>
                )}
              </span>
            </label>
          ))}
          <FieldError text={errors.events} />
        </fieldset>
        <fieldset className="choice-group">
          <legend>
            {t('notify.rule.outcomes')} <small>{t('notify.rule.outcomesHint')}</small>
          </legend>
          {Object.entries(OUTCOME_LABELS).map(([outcome, label]) => (
            <label key={outcome} className="checkbox">
              <input
                type="checkbox"
                name="outcomes"
                value={outcome}
                defaultChecked={start.outcomes?.includes(outcome)}
              />
              <span>{t(label)}</span>
            </label>
          ))}
        </fieldset>
        {clusters.length > 0 && (
          <fieldset className="choice-group">
            <legend>
              {t('notify.rule.clusters')} <small>{t('notify.rule.allIfNone')}</small>
            </legend>
            {clusters.map((group) => (
              <label key={group.key} className="checkbox">
                <input
                  type="checkbox"
                  name="clusters"
                  value={group.key}
                  defaultChecked={start.clusters.includes(group.key)}
                />
                <span>{group.label}</span>
              </label>
            ))}
          </fieldset>
        )}
        <label>
          <span>
            {t('notify.rule.users')} <small className="optional">{t('common.optional')}</small>
          </span>
          <input
            name="users"
            defaultValue={start.users.join(', ')}
            placeholder={t('common.example', { value: 'alice, bob' })}
            aria-invalid={invalid('users')}
          />
          <FieldError text={errors.users} />
        </label>
        <label>
          <span>
            {t('notify.rule.pattern')} <small className="optional">{t('common.optional')}</small>
          </span>
          <input
            name="name_pattern"
            defaultValue={start.name_pattern}
            placeholder={t('common.example', { value: 'llm-*' })}
            aria-invalid={invalid('name_pattern')}
          />
          <FieldError text={errors.name_pattern} />
        </label>
        <fieldset className="choice-group" aria-invalid={invalid('channels')}>
          <legend>{t('notify.rule.channels')}</legend>
          {state.channels.map((channel) => (
            <label key={channel.id} className="checkbox">
              <input
                type="checkbox"
                name="channels"
                value={channel.id}
                defaultChecked={start.channels.includes(channel.id)}
              />
              <span>{channelName(channel.id, channel.name, away)}</span>
            </label>
          ))}
          <FieldError text={errors.channels} />
        </fieldset>
        <details>
          <summary>{t('notify.rule.more')}</summary>
          <div className="form-grid one">
            <label>
              <span>
                {t('notify.rule.subject')}{' '}
                <small className="optional">{t('common.optional')}</small>
              </span>
              <input
                name="subject"
                defaultValue={start.subject}
                placeholder={t('notify.rule.templatePlaceholder')}
                aria-invalid={invalid('subject')}
              />
              <FieldError text={errors.subject} />
            </label>
            <label>
              <span>
                {t('notify.rule.body')} <small className="optional">{t('common.optional')}</small>
              </span>
              <textarea
                name="body"
                rows={4}
                defaultValue={start.body}
                aria-invalid={invalid('body')}
              />
              <FieldError text={errors.body} />
              <small>
                {t('notify.rule.placeholders', {
                  names: state.placeholders.map((name) => `{${name}}`).join(' '),
                })}
              </small>
            </label>
            <FieldSwitch
              name="include_log"
              defaultChecked={start.include_log}
              label={
                <>
                  {t('notify.rule.includeLog')}
                  <small>{t('notify.rule.includeLogHint')}</small>
                </>
              }
            />
            <FieldSwitch
              name="agent"
              defaultChecked={start.agent}
              disabled={!state.ai_ready && !start.agent}
              label={
                <>
                  {t('notify.rule.agent')}
                  <small>
                    {state.ai_ready ? t('notify.rule.agentHint') : t('notify.rule.agentSetup')}{' '}
                    {!state.ai_ready && (
                      <a className="link" href={routeHash('toolbox')}>
                        {t('nav.toolbox')}
                      </a>
                    )}
                  </small>
                </>
              }
            />
            <label>
              <span>
                {t('notify.rule.instructions')}{' '}
                <small className="optional">{t('common.optional')}</small>
              </span>
              <textarea
                name="instructions"
                rows={3}
                defaultValue={start.instructions}
                placeholder={t('notify.rule.instructionsPlaceholder')}
              />
            </label>
          </div>
        </details>
      </div>
      {preview && (
        <div className="preview">
          <strong>{preview.subject}</strong>
          <pre>{preview.body}</pre>
          {preview.example && <small>{t('notify.preview.example')}</small>}
          {preview.agent && <small>{t('notify.preview.plain')}</small>}
        </div>
      )}
      {rest && (
        <p className="form-error" role="alert">
          {rest}
        </p>
      )}
      <footer>
        <button
          type="button"
          className="button"
          onClick={(event) => void showPreview(event.currentTarget.form)}
        >
          {t('notify.preview')}
        </button>
        <span className="grow" />
        <button type="button" className="button" onClick={() => onDone(false)}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="button primary" disabled={!state.channels.length}>
          {t('common.save')}
        </button>
      </footer>
    </form>
  );
}
