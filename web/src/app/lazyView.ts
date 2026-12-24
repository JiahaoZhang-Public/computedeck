import { createElement, lazy } from 'react';
import type { FunctionComponent } from 'react';
import { loadPageWords } from '../i18n';
import { LoadError } from './LoadState';

/** A failed import needs a fresh module request; resetting a React error boundary cannot retry it. */
export function lazyPart<Props>(
  load: () => Promise<{ default: FunctionComponent<Props> }>,
  titleId?: string,
) {
  return lazy<FunctionComponent<Props>>(() =>
    load().catch(() => ({
      default: () => createElement(LoadError, { id: titleId }),
    })),
  );
}

/** A view beyond the start page; it comes with the words that only such views use. */
export function lazyView<Props>(
  load: () => Promise<{ default: FunctionComponent<Props> }>,
  titleId?: string,
) {
  return lazyPart(async () => {
    const [view] = await Promise.all([load(), loadPageWords()]);
    return view;
  }, titleId);
}
