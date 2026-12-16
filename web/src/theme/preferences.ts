export type Theme = 'system' | 'light' | 'dark';
export type Density = 'comfortable' | 'compact';

export function readTheme(): Theme {
  try {
    const value = localStorage.getItem('computedeck.theme');
    if (value === 'light' || value === 'dark') return value;
  } catch {
    /* Device storage may be blocked. */
  }
  return 'system';
}
export function readDensity(): Density {
  try {
    if (localStorage.getItem('computedeck.density') === 'compact') return 'compact';
  } catch {
    /* Device storage may be blocked. */
  }
  return 'comfortable';
}
export function applyTheme(theme: Theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.dataset.theme;
    meta.media =
      theme === 'system'
        ? `(prefers-color-scheme: ${scheme})`
        : theme === scheme
          ? 'all'
          : 'not all';
  }
}
/** Fired on the window after the theme changes, so every control that shows it agrees. */
export const THEME_EVENT = 'computedeck:theme';
export function saveTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem('computedeck.theme', theme);
  } catch {
    /* Keep the choice for this page even without storage. */
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}
export function saveDensity(density: Density) {
  document.documentElement.dataset.density = density;
  try {
    localStorage.setItem('computedeck.density', density);
  } catch {
    /* Keep the choice for this page even without storage. */
  }
}
export function initializeAppearance() {
  applyTheme(readTheme());
  document.documentElement.dataset.density = readDensity();
  document.documentElement.dataset.sidebar = readSidebarCollapsed() ? 'collapsed' : 'expanded';
  // Another tab changed the look: follow it, so what is shown is what is stored.
  window.addEventListener('storage', (event) => {
    if (event.key === 'computedeck.theme') {
      applyTheme(readTheme());
      window.dispatchEvent(new Event(THEME_EVENT));
    } else if (event.key === 'computedeck.density')
      document.documentElement.dataset.density = readDensity();
  });
}

/** The desktop sidebar: full, or a rail of icons that leaves the tables more room. */
export function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem('computedeck.sidebar') === 'collapsed';
  } catch {
    return false;
  }
}
export function saveSidebarCollapsed(collapsed: boolean) {
  document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  try {
    localStorage.setItem('computedeck.sidebar', collapsed ? 'collapsed' : 'expanded');
  } catch {
    /* Keep the choice for this page even without storage. */
  }
}

/**
 * Shortcuts made of one plain key (G then J, R, ?). They can be switched off on a device where
 * speech input or another tool types characters; shortcuts with a modifier always work.
 */
export function readKeyShortcuts(): boolean {
  try {
    return localStorage.getItem('computedeck.shortcuts') !== 'off';
  } catch {
    return true;
  }
}
export const SHORTCUTS_EVENT = 'computedeck:shortcuts';
export function saveKeyShortcuts(enabled: boolean) {
  try {
    localStorage.setItem('computedeck.shortcuts', enabled ? 'on' : 'off');
  } catch {
    /* Without storage the default applies again on the next visit. */
  }
  window.dispatchEvent(new Event(SHORTCUTS_EVENT));
}
