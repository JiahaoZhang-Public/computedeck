// Source of truth for generated CSS. Values are [L, C, h, optional alpha], the hue in whole degrees.
export const tokens: Record<string, { light: number[]; dark: number[] }> = {
  'bg-canvas': {
    light: [0.968, 0.002, 286],
    dark: [0.201, 0.003, 286],
  },
  'bg-surface': {
    light: [1.0, 0, 0],
    dark: [0.253, 0.005, 286],
  },
  'bg-sunken': {
    light: [0.941, 0.004, 286],
    dark: [0.227, 0.003, 286],
  },
  'bg-raised': {
    light: [1.0, 0, 0],
    dark: [0.287, 0.007, 286],
  },
  'bg-overlay': {
    light: [1.0, 0, 0],
    dark: [0.287, 0.007, 286],
  },
  'bg-hover': {
    light: [0.947, 0.004, 286],
    dark: [0.295, 0.007, 286],
  },
  'bg-selected': {
    light: [0.923, 0.005, 286],
    dark: [0.331, 0.008, 286],
  },
  // Neutral surfaces and text keep status and identity colours distinct.
  'fg-default': {
    light: [0.227, 0.003, 286],
    dark: [0.962, 0.002, 286],
  },
  'fg-muted': {
    light: [0.477, 0.009, 286],
    dark: [0.737, 0.011, 286],
  },
  'fg-subtle': {
    light: [0.477, 0.009, 286],
    dark: [0.737, 0.011, 286],
  },
  ink: {
    light: [0.227, 0.003, 286],
    dark: [0.962, 0.002, 286],
  },
  'border-muted': {
    light: [0.929, 0.004, 286],
    dark: [0.319, 0.008, 286],
  },
  'border-default': {
    light: [0.899, 0.005, 286],
    dark: [0.355, 0.01, 286],
  },
  // Field edges need 3:1 contrast against the surrounding surface.
  'border-strong': {
    light: [0.589, 0.012, 286],
    dark: [0.62, 0.013, 286],
  },
  'status-ok-fg': {
    light: [0.481, 0.122, 149],
    dark: [0.756, 0.156, 150],
  },
  'status-ok-bg': {
    light: [0.965, 0.025, 150],
    dark: [0.315, 0.04, 150],
  },
  'status-warn-fg': {
    light: [0.493, 0.105, 71],
    dark: [0.774, 0.132, 81],
  },
  'status-warn-bg': {
    light: [0.97, 0.028, 85],
    dark: [0.325, 0.04, 75],
  },
  // Chroma .13 clips blue by -0.00002774 in linear sRGB; .1299 stays in gamut.
  'status-warn-shape': {
    light: [0.569, 0.122, 70],
    dark: [0.774, 0.132, 81],
  },
  'status-error-fg': {
    light: [0.514, 0.179, 29],
    dark: [0.735, 0.148, 24],
  },
  'status-error-bg': {
    light: [0.965, 0.016, 25],
    dark: [0.325, 0.055, 25],
  },
  'status-unknown-bg': {
    light: [0.95, 0, 0],
    dark: [0.348, 0, 0],
  },
  'id-1': {
    light: [0.56, 0.09, 195],
    dark: [0.75, 0.085, 195],
  },
  'id-2': {
    light: [0.52, 0.13, 288],
    dark: [0.72, 0.12, 290],
  },
  'id-3': {
    light: [0.57, 0.15, 350],
    dark: [0.75, 0.12, 345],
  },
  'id-4': {
    light: [0.56, 0.095, 112],
    dark: [0.74, 0.1, 124],
  },
  'id-5': {
    light: [0.42, 0.075, 25],
    dark: [0.66, 0.07, 42],
  },
  'id-6': {
    light: [0.42, 0.14, 330],
    dark: [0.62, 0.126, 330],
  },
  'chart-area': {
    light: [0.25, 0, 0, 0.05],
    dark: [0.9, 0, 0, 0.07],
  },
  scrim: {
    light: [0.2, 0.01, 260, 0.32],
    dark: [0.0, 0.0, 0, 0.56],
  },
  'status-ok-shape': {
    light: [0.551, 0.139, 148],
    dark: [0.726, 0.164, 149],
  },
  'status-wait-shape': {
    light: [0.5, 0.15, 255],
    dark: [0.79, 0.1, 255],
  },
  'status-error-shape': {
    light: [0.56, 0.187, 28],
    dark: [0.735, 0.148, 24],
  },
  'status-unknown-shape': {
    light: [0.5, 0.01, 260],
    dark: [0.74, 0.01, 260],
  },
  'status-off-shape': {
    light: [0.5, 0.01, 260],
    dark: [0.74, 0.01, 260],
  },
  // Use the same blue focus ring for fields, buttons, rows and links.
  'focus-ring': {
    light: [0.522, 0.193, 259],
    dark: [0.745, 0.134, 253],
  },
  // One accent for everything that acts or is chosen: the main button, links, switches, focus.
  'accent-fill': {
    light: [0.522, 0.193, 259],
    dark: [0.568, 0.184, 260],
  },
  'fg-on-accent': {
    light: [1.0, 0, 0],
    dark: [1.0, 0, 0],
  },
  'accent-fg': {
    light: [0.493, 0.182, 259],
    dark: [0.745, 0.134, 253],
  },
  'accent-bg': {
    light: [0.949, 0.018, 256],
    dark: [0.307, 0.052, 258],
  },
  'chart-line': {
    light: [0.35, 0.008, 286],
    dark: [0.878, 0.006, 286],
  },
  'chart-grid': {
    light: [0.929, 0.004, 286],
    dark: [0.319, 0.008, 286],
  },
  // One GPU, one cell: free is the answer people look for; in use stays quiet.
  'gpu-free': {
    light: [0.619, 0.152, 149],
    dark: [0.726, 0.164, 149],
  },
  'gpu-used': {
    light: [0.78, 0.008, 286],
    dark: [0.5, 0.012, 286],
  },
  // The one fill of buttons, fields and segments, on a card and on the page.
  'bg-control': {
    light: [0.2, 0, 0, 0.06],
    dark: [1, 0, 0, 0.09],
  },
  // The chosen segment stands out from its track in both themes.
  'bg-segment': {
    light: [1, 0, 0],
    dark: [0.45, 0.01, 286],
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
};
