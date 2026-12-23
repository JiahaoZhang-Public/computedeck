import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ref, RefObject } from 'react';
import { Search } from 'lucide-react';
import { t } from '../i18n';
import { useLayer } from '../layers/stack';
import { allJobsRow, paletteItems } from './items';
import type { PaletteHost, PaletteItem } from './items';
import { highlight } from './match';
import { readRecent, rememberRecent, searchItems } from './search';

/**
 * One field that opens any page, job, machine, source or cluster and runs the app's actions.
 * A combobox over a grouped list: focus stays in the field, arrows move the active row.
 */
export function Palette({
  close,
  typedRef,
  ...host
}: PaletteHost & {
  close: () => void;
  /** What was typed, and where the focus was, while this code was still loading. */
  typedRef?: RefObject<{ text: string; from: HTMLElement | null }>;
}) {
  const opener = useRef<HTMLElement>(null);
  const ref = useLayer({
    modal: true,
    close,
    outside: true,
    initial: 'input',
    returnFocus: () => opener.current,
  });
  const [query, setQuery] = useState('');
  const takeTyped = useCallback(
    (field: HTMLInputElement | null) => {
      if (!field || !typedRef) return;
      opener.current = typedRef.current.from;
      setQuery(typedRef.current.text.slice(0, 120));
    },
    [typedRef, setQuery],
  );
  const [active, setActive] = useState(0);
  const [recent] = useState(readRecent);
  const list = useRef<HTMLDivElement>(null);
  // The palette is short-lived: what it offers is fixed when it opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(() => paletteItems(host), []);
  const groups = useMemo(
    () => searchItems(items, query, recent, (query) => allJobsRow(host, query)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, query, recent],
  );
  const rows = groups.flatMap((group) => group.results);
  const position = Math.min(active, rows.length - 1);
  const current = rows[position];

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, query]);
  // Back leaves the palette, as it leaves any other sheet.
  useEffect(() => {
    window.addEventListener('popstate', close);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('hashchange', close);
    };
  }, [close]);

  const run = (item: PaletteItem) => {
    rememberRecent(item.id);
    close();
    item.run();
  };
  const move = (to: number) => {
    if (rows.length) setActive((to + rows.length) % rows.length);
  };
  // Where each group's rows start in the flat list the arrows walk.
  const starts = groups.map((_, at) =>
    groups.slice(0, at).reduce((sum, group) => sum + group.results.length, 0),
  );
  return (
    <dialog
      ref={ref as Ref<HTMLDialogElement>}
      role="dialog"
      aria-modal="true"
      aria-label={t('palette.title')}
      tabIndex={-1}
      className="layer-sheet palette"
    >
      <label className="palette-field">
        <Search size={16} aria-hidden="true" />
        <input
          ref={takeTyped}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={current ? `palette-${position}` : undefined}
          aria-label={t('palette.title')}
          placeholder={t('palette.placeholder')}
          autoComplete="off"
          spellCheck={false}
          maxLength={120}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown') move(position + 1);
            else if (event.key === 'ArrowUp') move(position - 1);
            else if (event.key === 'Home' && !query) move(0);
            else if (event.key === 'End' && !query) move(rows.length - 1);
            else if (event.key === 'Enter' && current) run(current.item);
            else return;
            event.preventDefault();
          }}
        />
        <kbd>Esc</kbd>
        {/* Shown where there is no Escape key to press. */}
        <button type="button" className="palette-cancel" onClick={close}>
          {t('common.cancel')}
        </button>
      </label>
      <div
        className="palette-list"
        id="palette-list"
        role="listbox"
        aria-label={t('palette.results')}
        ref={list}
      >
        {groups.map(({ group, results }, section) => (
          <div role="group" aria-labelledby={`palette-group-${group}`} key={group}>
            <div className="palette-group" id={`palette-group-${group}`}>
              {t(`palette.group.${group}`)}
            </div>
            {results.map(({ item, ranges }, row) => {
              const at = starts[section] + row;
              const Icon = item.icon;
              return (
                <div
                  key={`${group}:${item.id}`}
                  id={`palette-${at}`}
                  role="option"
                  aria-selected={at === position}
                  className="palette-row"
                  // Keep focus in the field; the click still arrives.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(at)}
                  onClick={() => run(item)}
                >
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="palette-label">
                    {highlight(item.label, ranges).map((part, key) =>
                      part.hit ? <mark key={key}>{part.text}</mark> : part.text,
                    )}
                  </span>
                  {item.meta && <span className="palette-meta">{item.meta}</span>}
                  {item.keys && (
                    <span className="palette-keys" aria-hidden="true">
                      {item.keys.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {!rows.length && <p className="palette-empty">{t('palette.empty', { query })}</p>}
      </div>
      <p className="sr-only" role="status">
        {query && t('palette.count', { count: rows.length })}
      </p>
      <footer className="palette-foot" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          {t('palette.hint.move')}
        </span>
        <span>
          <kbd>↵</kbd>
          {t('palette.hint.open')}
        </span>
        <span>
          <kbd>?</kbd>
          {t('shortcuts.title')}
        </span>
      </footer>
    </dialog>
  );
}
