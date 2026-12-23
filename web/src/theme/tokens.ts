// Source of truth for generated CSS. Values are [L, C, h, optional alpha].
export const tokens: Record<string, { light: number[]; dark: number[] }> = {
  'bg-canvas': {
    light: [0.986, 0, 0],
    dark: [0.221, 0, 0],
  },
  'bg-surface': {
    light: [1, 0, 0],
    dark: [0.256, 0, 0],
  },
  'bg-sunken': {
    light: [0.971, 0, 0],
    dark: [0.198, 0, 0],
  },
  'bg-raised': {
    light: [1, 0, 0],
    dark: [0.278, 0, 0],
  },
  'bg-overlay': {
    light: [1, 0, 0],
    dark: [0.278, 0, 0],
  },
  'bg-hover': {
    light: [0.958, 0, 0],
    dark: [0.295, 0, 0],
  },
  'bg-selected': {
    light: [0.936, 0, 0],
    dark: [0.318, 0, 0],
  },
  // Neutral surfaces and text keep status and identity colours distinct.
  'fg-default': {
    light: [0.222, 0, 0],
    dark: [0.963, 0, 0],
  },
  'fg-muted': {
    light: [0.41, 0, 0],
    dark: [0.786, 0, 0],
  },
  'fg-subtle': {
    light: [0.491, 0, 0],
    dark: [0.7, 0, 0],
  },
  'fg-on-ink': {
    light: [1, 0, 0],
    dark: [0.19, 0, 0],
  },
  ink: {
    light: [0.222, 0, 0],
    dark: [0.963, 0, 0],
  },
  'border-muted': {
    light: [0.916, 0, 0],
    dark: [0.333, 0, 0],
  },
  'border-default': {
    light: [0.884, 0, 0],
    dark: [0.372, 0, 0],
  },
  // Field edges need 3:1 contrast against the surrounding surface.
  'border-strong': {
    light: [0.61, 0, 0],
    dark: [0.6, 0, 0],
  },
  'status-ok-fg': {
    light: [0.5, 0.13, 150.0],
    dark: [0.78, 0.14, 150.0],
  },
  'status-ok-bg': {
    light: [0.965, 0.025, 150.0],
    dark: [0.315, 0.04, 150.0],
  },
  'status-wait-fg': {
    light: [0.5, 0.15, 255.0],
    dark: [0.79, 0.1, 255.0],
  },
  'status-wait-bg': {
    light: [0.965, 0.014, 255.0],
    dark: [0.315, 0.045, 255.0],
  },
  'status-warn-fg': {
    light: [0.52, 0.115, 65.0],
    dark: [0.82, 0.13, 80.0],
  },
  'status-warn-bg': {
    light: [0.97, 0.028, 85.0],
    dark: [0.325, 0.04, 75.0],
  },
  // Chroma .13 clips blue by -0.00002774 in linear sRGB; .1299 stays in gamut.
  'status-warn-shape': {
    light: [0.6, 0.1299, 70.0],
    dark: [0.82, 0.13, 80.0],
  },
  'status-error-fg': {
    light: [0.52, 0.185, 27.0],
    dark: [0.78, 0.115, 25.0],
  },
  'status-error-bg': {
    light: [0.965, 0.016, 25.0],
    dark: [0.325, 0.055, 25.0],
  },
  'status-unknown-fg': {
    light: [0.5, 0.01, 260.0],
    dark: [0.74, 0.01, 260.0],
  },
  'status-unknown-bg': {
    light: [0.95, 0, 0],
    dark: [0.348, 0, 0],
  },
  'id-1': {
    light: [0.56, 0.09, 195.0],
    dark: [0.75, 0.085, 195.0],
  },
  'id-2': {
    light: [0.52, 0.13, 288.0],
    dark: [0.72, 0.12, 290.0],
  },
  'id-3': {
    light: [0.57, 0.15, 350.0],
    dark: [0.75, 0.12, 345.0],
  },
  'id-4': {
    light: [0.56, 0.095, 112.0],
    dark: [0.76, 0.095, 112.0],
  },
  'id-5': {
    light: [0.46, 0.07, 42.0],
    dark: [0.66, 0.07, 42.0],
  },
  'id-6': {
    light: [0.42, 0.14, 330.0],
    dark: [0.62, 0.126, 330.0],
  },
  'id-tint-1': {
    light: [0.955, 0.02, 195.0],
    dark: [0.315, 0.032, 195.0],
  },
  'id-tint-2': {
    light: [0.955, 0.02, 288.0],
    dark: [0.315, 0.032, 288.0],
  },
  'id-tint-3': {
    light: [0.955, 0.02, 350.0],
    dark: [0.315, 0.032, 350.0],
  },
  'id-tint-4': {
    light: [0.955, 0.02, 112.0],
    dark: [0.315, 0.032, 112.0],
  },
  'id-tint-5': {
    light: [0.955, 0.02, 42.0],
    dark: [0.315, 0.032, 42.0],
  },
  'id-tint-6': {
    light: [0.955, 0.02, 330.0],
    dark: [0.315, 0.032, 330.0],
  },
  hatch: {
    light: [0.51, 0.01, 260.0, 0.55],
    dark: [0.74, 0.008, 260.0, 0.45],
  },
  'hatch-strong': {
    light: [0.32, 0.01, 260.0, 0.72],
    dark: [0.84, 0.005, 260.0, 0.52],
  },
  'grid-others': {
    light: [0.66, 0.006, 260.0],
    dark: [0.58, 0.007, 260.0],
  },
  'chart-bar': {
    light: [0.477, 0.17, 258, 0.85],
    dark: [0.796, 0.094, 248, 0.84],
  },
  'chart-area': {
    light: [0.54, 0.157, 252, 0.085],
    dark: [0.77, 0.11, 250, 0.14],
  },
  scrim: {
    light: [0.2, 0.01, 260.0, 0.32],
    dark: [0.0, 0.0, 0.0, 0.56],
  },
  'status-ok-shape': {
    light: [0.5, 0.13, 150.0],
    dark: [0.78, 0.14, 150.0],
  },
  'status-wait-shape': {
    light: [0.5, 0.15, 255.0],
    dark: [0.79, 0.1, 255.0],
  },
  'status-error-shape': {
    light: [0.52, 0.185, 27.0],
    dark: [0.78, 0.115, 25.0],
  },
  'status-unknown-shape': {
    light: [0.5, 0.01, 260.0],
    dark: [0.74, 0.01, 260.0],
  },
  'status-off-fg': {
    light: [0.5, 0.01, 260.0],
    dark: [0.74, 0.01, 260.0],
  },
  'status-off-bg': {
    light: [0.95, 0, 0],
    dark: [0.26, 0, 0],
  },
  'status-off-shape': {
    light: [0.5, 0.01, 260.0],
    dark: [0.74, 0.01, 260.0],
  },
  // Use the same blue focus ring for fields, buttons, rows and links.
  'focus-ring': {
    light: [0.554, 0.18, 255],
    dark: [0.754, 0.118, 249],
  },
  // One accent for everything that acts or is chosen: the main button, links, switches, focus.
  'accent-fill': {
    light: [0.53, 0.17, 257],
    dark: [0.754, 0.118, 249],
  },
  'fg-on-accent': {
    light: [1, 0, 0],
    dark: [0.19, 0, 0],
  },
  'accent-fg': {
    light: [0.48, 0.158, 255],
    dark: [0.803, 0.098, 249],
  },
  'accent-bg': {
    light: [0.956, 0.019, 246],
    dark: [0.329, 0.048, 252],
  },
  'chart-line': {
    light: [0.533, 0.163, 255],
    dark: [0.754, 0.118, 249],
  },
  'chart-grid': {
    light: [0.91, 0, 0],
    dark: [0.345, 0, 0],
  },
  'hatch-edge': {
    light: [0.215, 0.01, 260.0],
    dark: [0.955, 0.003, 260.0],
  },
  'brand-top': {
    light: [0.769, 0.128, 221],
    dark: [0.861, 0.109, 211],
  },
  'brand-middle': {
    light: [0.574, 0.172, 253],
    dark: [0.724, 0.137, 251],
  },
  'brand-base': {
    light: [0.468, 0.204, 269],
    dark: [0.626, 0.174, 268],
  },
};

export const contrastMore: Record<string, string> = {
  'fg-muted': 'fg-default',
  'fg-subtle': 'fg-default',
  'border-muted': 'border-strong',
  'border-default': 'border-strong',
  'chart-grid': 'border-strong',
  hatch: 'hatch-strong',
};
