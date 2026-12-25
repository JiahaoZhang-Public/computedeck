import { useMemo, useRef, useState } from 'react';
import { groupArrays, listedJobs } from '../domain';
import { FieldError, useFieldErrors, useKeepEdits } from '../formParts';
import { schedulerId } from '../failures';
import { groupLabel, sourceLabel } from '../groups';
import { t } from '../i18n';
import { ownership } from '../jobFacts';
import {
  countSubmitted,
  jobMatcher,
  jobScope,
  missingMembers,
  viewKey,
  newViewId,
} from '../jobViews';
import type { JobScope, JobView } from '../jobViews';
import { statusLabel } from '../labels';
import { FocusView } from '../layers/Surface';
import { useConfirm } from '../layers/useConfirm';
import { routeParams } from '../useRouteParam';
import { MoreJobs, type Ctx } from './shared';

export function JobViewEditor({
  ctx,
  state,
  view,
  views,
  close,
  save,
}: {
  ctx: Ctx;
  state: string;
  view?: JobView;
  views: JobView[];
  close: () => void;
  save: (next: JobView[], selected?: JobView) => boolean;
}) {
  const { data, groups } = ctx;
  const sources = data.sources.filter((source) => source.enabled && source.kind === 'cluster');
  const initial = view?.scope;
  const [name, setName] = useState(view?.name ?? '');
  const [pinned, setPinned] = useState(view?.pinned ?? true);
  const [kind, setKind] = useState<JobScope['kind']>(initial?.kind ?? 'filter');
  const [group, setGroup] = useState(initial?.kind === 'filter' ? initial.group : ctx.group);
  const [query, setQuery] = useState(initial?.kind === 'filter' ? initial.query : ctx.query);
  // A new view keeps "Mine" as the list shows it.
  const [mine, setMine] = useState(
    initial?.kind === 'filter' ? !!initial.mine : routeParams().get('mine') === '1',
  );
  const [source, setSource] = useState(
    initial?.kind === 'prefix'
      ? initial.source
      : (sources.find((s) => s.cluster_id === ctx.group)?.id ?? ''),
  );
  const [prefix, setPrefix] = useState(initial?.kind === 'prefix' ? initial.prefix : '');
  const [members, setMembers] = useState<[string, string][]>(
    initial?.kind === 'selection' ? initial.members : [],
  );
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(50);
  const list = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [confirm, confirmation] = useConfirm();
  const form = useRef<HTMLFormElement>(null);
  // Escape asks before it drops the typed name.
  const kept = useKeepEdits(form, close);
  const { errors, form: fields } = useFieldErrors();
  const scope: JobScope =
    kind === 'prefix'
      ? { kind, source, prefix: prefix.trim() }
      : kind === 'selection'
        ? { kind, members }
        : { kind, query: query.trim(), group, ...(mine && { mine }) };
  const { choices, stale } = useMemo(() => {
    const { jobs, stale } = listedJobs(data);
    // A requeued job can also appear in recent failures. Select its identity only once.
    const live = new Set(jobs.map((job) => JSON.stringify([job.source_id, job.id])));
    const history = (data.recent_failures ?? []).filter(
      (job) => !live.has(JSON.stringify([job.source_id, job.id])),
    );
    return { choices: [...jobs, ...history], stale };
  }, [data]);
  const match = jobScope(scope, groups, data.sources, choices).job;
  const unavailable = missingMembers(scope, choices);
  const { others } = ownership(data.sources, choices);
  const visible =
    kind === 'selection'
      ? choices.filter(jobMatcher(search, groups, choices))
      : choices.filter(match);
  // A run is one job here as in the list; only a choice of members takes its tasks one by one.
  const rows = kind === 'selection' ? visible : groupArrays(visible);
  const key = name.trim();
  const duplicate = views.some((item) => item !== view && item.name === key);
  const validScope =
    kind === 'selection'
      ? members.length > 0
      : kind === 'prefix'
        ? !!prefix.trim() && sources.some((item) => item.id === source)
        : group === 'all' || sources.some((item) => item.cluster_id === group);
  /** A login that was removed leaves only what its members recorded. */
  const sourceName = (id: string) => {
    const login = data.sources.find((item) => item.id === id);
    return login ? sourceLabel(groups, login) : t('views.removedSource');
  };
  function submit() {
    if (!key || duplicate) return;
    if (!validScope) {
      if (kind === 'selection') setError(t('views.chooseJob'));
      return;
    }
    const updated = {
      // Kept through a rename, so that Back still leads to the view.
      id: view ? viewKey(view) : newViewId(),
      name: key,
      pinned,
      scope,
      state: view?.state ?? state,
      sort: view?.sort ?? routeParams().get('sort') ?? '',
    };
    const next = view ? views.map((item) => (item === view ? updated : item)) : [...views, updated];
    if (!save(next, updated)) setError(t('views.storageError'));
  }
  async function remove() {
    if (
      view &&
      (await confirm(t('views.removeQuestion', { name: view.name }), t('common.remove')))
    ) {
      if (!save(views.filter((item) => item !== view))) return setError(t('views.storageError'));
      ctx.notify(t('views.removed', { name: view.name }), 'ok', {
        label: t('layer.undo'),
        undo: true,
        run: () => void save(views, view),
      });
    }
  }
  const tab = view?.state ?? state;
  const opensOn =
    tab === 'failed' ? t('jobs.failed24h') : tab && tab !== 'all' && statusLabel(tab.toUpperCase());
  return (
    <>
      <FocusView labelledBy="view-title" close={close} initial="#view-name">
        {kept}
        <form
          ref={form}
          {...fields}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <header className="modal-header">
            <h2 id="view-title">{t(view ? 'views.edit' : 'views.save')}</h2>
            <p>{t('views.local')}</p>
          </header>
          <div className="form-grid">
            <label>
              {t('views.name')}
              <input
                id="view-name"
                name="name"
                aria-invalid={!!errors.name || undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                pattern=".*\S.*"
                required
              />
              <FieldError text={errors.name} />
            </label>
            <label>
              {t('views.match')}
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value as JobScope['kind'])}
              >
                <option value="filter">{t('views.filter')}</option>
                <option value="prefix">{t('views.prefix')}</option>
                <option value="selection">{t('views.selected')}</option>
              </select>
            </label>
            {kind === 'filter' && (
              <>
                <label>
                  {t('job.cluster')}
                  <select value={group} onChange={(event) => setGroup(event.target.value)}>
                    <option value="all">{t('jobs.allClusters')}</option>
                    {groups
                      .filter((item) => item.kind === 'cluster')
                      .map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {t('views.query')}
                  <input value={query} onChange={(event) => setQuery(event.target.value)} />
                </label>
                {(others || mine) && (
                  <label className="checkbox span-two">
                    <input
                      type="checkbox"
                      checked={mine}
                      onChange={(event) => setMine(event.target.checked)}
                    />
                    {t('views.mine')}
                  </label>
                )}
              </>
            )}
            {kind === 'prefix' && (
              <>
                <label>
                  {t('views.source')}
                  <select
                    name="source"
                    aria-invalid={!!errors.source || undefined}
                    required
                    value={source}
                    onChange={(event) => setSource(event.target.value)}
                  >
                    <option value="">{t('views.chooseSource')}</option>
                    {sources.map((item) => (
                      <option key={item.id} value={item.id}>
                        {sourceLabel(groups, item)}
                      </option>
                    ))}
                  </select>
                  <FieldError text={errors.source} />
                </label>
                <label>
                  {t('views.prefix')}
                  <input
                    name="prefix"
                    aria-invalid={!!errors.prefix || undefined}
                    required
                    pattern=".*\S.*"
                    value={prefix}
                    onChange={(event) => setPrefix(event.target.value)}
                  />
                  <FieldError text={errors.prefix} />
                </label>
              </>
            )}
            {kind === 'selection' && (
              <label className="span-two">
                {t('views.find')}
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
            )}
            <label className="checkbox span-two">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(event) => setPinned(event.target.checked)}
              />
              {t('views.pin')}
            </label>
            <strong className="span-two" aria-live="polite">
              {kind === 'selection'
                ? t('views.selectedCount', { count: members.length })
                : t('views.preview', { count: countSubmitted(visible) })}
            </strong>
            {opensOn && <p className="span-two muted">{t('views.opensOn', { state: opensOn })}</p>}
            <div
              ref={list}
              className="span-two view-members"
              tabIndex={0}
              role="region"
              aria-label={t('views.members')}
            >
              {rows.slice(0, limit).map((row) => {
                const run = 'jobs' in row;
                const job = run ? row.jobs[0] : row;
                const checked = match(job);
                const id = [job.source_id, job.id] as [string, string];
                const label = (
                  <span>
                    <strong>{job.name}</strong> · {groupLabel(groups, job.cluster_id)} · {job.user}{' '}
                    ·{' '}
                    {run
                      ? `${row.array_id} · ${t('jobs.run.tasks', { count: row.jobs.length })}`
                      : `${schedulerId(job) ?? job.id} · ${
                          stale.has(job.source_id) && !job.end
                            ? t('display.lastKnown')
                            : statusLabel(job.state)
                        }`}
                  </span>
                );
                return kind === 'selection' ? (
                  <label className="checkbox" key={JSON.stringify(id)}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setMembers(
                          checked
                            ? members.filter(([s, j]) => s !== id[0] || j !== id[1])
                            : [...members, id],
                        )
                      }
                    />
                    {label}
                  </label>
                ) : (
                  <div key={JSON.stringify(id)}>{label}</div>
                );
              })}
              {rows.length > limit && (
                <div className="toolbar bare">
                  <MoreJobs list={list} limit={limit} setLimit={setLimit} total={rows.length} />
                </div>
              )}
              {kind === 'selection' &&
                unavailable.map(([s, id]) => (
                  <label key={JSON.stringify([s, id])} className="checkbox">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => setMembers(members.filter(([a, b]) => a !== s || b !== id))}
                    />
                    {sourceName(s)} · {id.slice(id.lastIndexOf(':') + 1)} · {t('views.unseen')}
                  </label>
                ))}
              {!visible.length && !unavailable.length && (
                <span className="muted">{t('views.noMatches')}</span>
              )}
            </div>
          </div>
          {(error || duplicate) && (
            <p className="form-error" role="alert">
              {duplicate ? t('views.duplicate') : error}
            </p>
          )}
          <footer className="modal-footer">
            {view && (
              <button type="button" className="button danger-text" onClick={() => void remove()}>
                {t('common.remove')}
              </button>
            )}
            <span className="grow" />
            <button type="button" className="button" onClick={close}>
              {t('common.cancel')}
            </button>
            <button className="button primary">{t('common.save')}</button>
          </footer>
        </form>
      </FocusView>
      {confirmation}
    </>
  );
}
