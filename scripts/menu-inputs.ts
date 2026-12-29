export const fonts = {
  heavy: ['geist', 900],
  script: ['yellowtail', 400],
  serif: ['playfair-display', 700],
  sans: ['geist', 500],
  mono: ['geist-mono', 600],
} as const;

export const fontPath = (family: string, weight: number) =>
  `node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`;

export const licenses = ['geist', 'geist-mono', 'yellowtail', 'playfair-display'];
export const licensePath = (name: string) => `node_modules/@fontsource/${name}/LICENSE`;
