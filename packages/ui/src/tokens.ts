export const designTokens = {
  spacing: {
    1: '4px',
    2: '8px',
    3: '12px',
    4: '16px',
    6: '24px',
    8: '32px',
  },
  typeScale: {
    sm: '0.833rem',
    base: '1rem',
    md: '1.2rem',
    lg: '1.44rem',
    xl: '1.728rem',
  },
  radii: {
    sm: '6px',
    md: '10px',
    lg: '16px',
  },
  zIndex: {
    base: 0,
    sticky: 20,
    sheet: 40,
    toast: 60,
  },
  motionMs: {
    fast: 150,
    normal: 200,
  },
} as const;
