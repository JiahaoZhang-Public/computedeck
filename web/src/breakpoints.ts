/**
 * Layout bands, in em so that larger browser text gets the roomier layout sooner. The edges in
 * styles.css and layers.css are the same.
 */
/** Below 600px: bottom tabs, and layers that rise as sheets. */
export const phoneMedia = '(max-width: 37.49em)';
/** From 864px the sidebar shows names beside icons; between the two it is a narrow rail. */
export const desktopSidebarMedia = '(min-width: 54em)';
/** From 1280px a pane stands beside its list; narrower, that would squeeze it, so it lies over. */
export const besideMedia = '(min-width: 80em)';
