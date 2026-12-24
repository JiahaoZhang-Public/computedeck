/** Focus a stable reading target before removing the control that currently owns focus. */
export function focusReadingTarget(
  preferred?: HTMLElement | null,
  host?: HTMLElement | null,
  preventScroll?: boolean,
) {
  const target =
    preferred?.isConnected && !preferred.closest('[inert]') && (!host || host.contains(preferred))
      ? preferred
      : (host?.querySelector<HTMLElement>('h1, h2, [tabindex]') ??
        host ??
        document.querySelector<HTMLElement>('main h1, header h1'));
  if (!target) return;
  if (!target.matches('button, input, a[href], [tabindex]')) target.tabIndex = -1;
  target.focus({ preventScroll });
}
