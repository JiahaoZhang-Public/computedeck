/**
 * For the `ref` of a heading whose step replaces the one that held the focus. A stable function,
 * so it takes the focus once.
 */
export const takeFocus = (node: HTMLElement | null) => node?.focus();
