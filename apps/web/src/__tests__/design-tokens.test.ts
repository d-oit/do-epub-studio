import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const CSS_PATH = path.resolve(__dirname, '../styles/globals.css');

type Oklch = { l: number; c: number; h: number };

/**
 * Read `--color-<token>: oklch(L C H)` from a CSS region, resolving
 * `var(--color-...)` aliases (e.g. the sepia `--color-surface`). Percent and
 * fractional lightness notations are both accepted. Values come straight from
 * globals.css, so the contrast test below fails when a token drifts, not just
 * when this file's expectations drift.
 */
function readOklch(region: string, token: string, fallbackRegion?: string): Oklch {
  const declaration = new RegExp(`--color-${token}\\s*:\\s*(oklch\\([^)]*\\)|var\\(--[\\w-]+\\))`);
  const value = region.match(declaration)?.[1];
  if (!value) {
    if (fallbackRegion) return readOklch(fallbackRegion, token);
    throw new Error(`--color-${token} not found in region`);
  }
  if (value.startsWith('var(')) {
    const ref = value.slice(4, -1).replace(/^--color-/, '');
    return readOklch(region, ref, fallbackRegion);
  }
  const [lightness, chroma, hue] = value.slice(6, -1).trim().split(/\s+/);
  if (!lightness || !chroma || !hue) throw new Error(`bad oklch() for --color-${token}`);
  const l = Number.parseFloat(lightness);
  return {
    l: lightness.endsWith('%') ? l / 100 : l,
    c: Number.parseFloat(chroma),
    h: Number.parseFloat(hue),
  };
}

/** OKLCH -> linear sRGB (CSS Color 4 / Björn Ottosson matrices). */
function oklchToLinearSrgb({ l, c, h }: Oklch): [number, number, number] {
  const radians = (h * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);
  const lRoot = l + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = l - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = lRoot ** 3;
  const m3 = mRoot ** 3;
  const s3 = sRoot ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

/** Gamma-encode and clip one linear sRGB channel to the rendered sRGB gamut. */
function gammaClipChannel(channel: number): number {
  const gamma = channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
  return Math.min(1, Math.max(0, gamma));
}

/** Linearize one gamma-encoded sRGB channel for WCAG relative luminance. */
function linearizeGammaChannel(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** Convert OKLCH to the clipped, gamma-encoded sRGB channels a browser renders. */
function oklchToGammaSrgb(color: Oklch): [number, number, number] {
  const [red, green, blue] = oklchToLinearSrgb(color);
  return [gammaClipChannel(red), gammaClipChannel(green), gammaClipChannel(blue)];
}

/** Composite two gamma-encoded sRGB colors, matching CSS alpha rendering. */
function compositeGammaSrgb(
  foreground: [number, number, number],
  background: [number, number, number],
  alpha: number,
): [number, number, number] {
  return [
    alpha * foreground[0] + (1 - alpha) * background[0],
    alpha * foreground[1] + (1 - alpha) * background[1],
    alpha * foreground[2] + (1 - alpha) * background[2],
  ];
}

/** WCAG 2.x relative luminance of clipped gamma-encoded sRGB channels. */
function relativeLuminance([r, g, b]: [number, number, number]): number {
  const red = linearizeGammaChannel(r);
  const green = linearizeGammaChannel(g);
  const blue = linearizeGammaChannel(b);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first: number, second: number): number {
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

function readThemeRegions(cssContent: string) {
  const p3Start = cssContent.indexOf('@media (color-gamut: p3)');
  const darkStart = cssContent.search(/\[data-theme=['"]?dark['"]?\]/);
  const sepiaStart = cssContent.search(/\[data-theme=['"]?sepia['"]?\]/);
  const themeEnd = cssContent.indexOf('@theme');
  if (p3Start < 0 || darkStart < 0 || sepiaStart < 0 || themeEnd < 0) {
    throw new Error('Could not isolate all theme regions in globals.css');
  }
  return {
    light: cssContent.slice(0, p3Start),
    p3: cssContent.slice(p3Start, darkStart),
    dark: cssContent.slice(darkStart, sepiaStart),
    sepia: cssContent.slice(sepiaStart, themeEnd),
  };
}

describe('Design Tokens', () => {
  it('uses OKLCH for color tokens in globals.css', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    // Check if OKLCH is present
    expect(cssContent).toContain('oklch(');

    // Check for some specific tokens
    expect(cssContent).toContain('--color-background: oklch(97.6% 0.011 84)');
    // Adjusted during a11y audits (WCAG 2 AA contrast as TEXT: 52% lightness
    // keeps >= 4.5:1 on the page surface, the 55% value measured 3.72:1 once
    // the P3 wide-gamut override mapped it).
    expect(cssContent).toContain('--color-accent: oklch(52% 0.15 52)');
  });

  it('implements wide-gamut P3 overrides', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    expect(cssContent).toContain('@media (color-gamut: p3)');
    expect(cssContent).toContain('--color-accent: oklch(52% 0.17 52)');
  });

  it('follows Tailwind v4 @layer architecture', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    expect(cssContent).toContain('@layer base');
    expect(cssContent).toContain('@layer components');
    expect(cssContent).toContain('@layer utilities');
  });

  it('exposes named inline-size containers for ADR-105 components', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    for (const name of [
      'toc-panel',
      'search-panel',
      'bookmarks-panel',
      'annotation-toolbar',
      'reader-toolbar',
      'catalog-grid',
      'admin-books-grid',
      'admin-audit-table',
    ]) {
      expect(cssContent).toContain(`container-name: ${name}`);
    }
    expect(cssContent).toMatch(/container-type:\s*inline-size/);
  });

  it('ships at least one @container rule per refactored component', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    const matches = cssContent.match(/@container\s+[a-z-]+\s+\(min-width:/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(5);
  });

  it('exposes the sparkle editorial utilities (GOAP-255)', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    expect(cssContent).toContain('.paper-grain');
    expect(cssContent).toContain('.eyebrow');
    expect(cssContent).toContain('--shadow-page:');
    expect(cssContent).toContain('--shadow-spine:');
  });

  it('keeps the sepia theme block intact', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    // Quote-agnostic on purpose: `prettier --write` normalises CSS attribute
    // selectors from [data-theme="sepia"] to [data-theme='sepia'], so pinning
    // the exact quoting made this assertion a formatting canary rather than a
    // test of the theme block. What matters is that a sepia block exists.
    expect(cssContent).toMatch(/\[data-theme=["']?sepia["']?\]/);
  });

  it('pins every text-safe semantic token per region and its @theme exposure', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');
    const { light, p3, dark, sepia } = readThemeRegions(cssContent);
    const lightTokens: Record<string, string> = {
      'semantic-info-text': 'oklch(47% 0.1 215.2)',
      'semantic-success-text': 'oklch(47% 0.11 162.5)',
      'semantic-error-text': 'oklch(45% 0.208 25.3)',
      'semantic-warning-text': 'oklch(48% 0.12 70.1)',
    };
    const cases: Array<[string, string, Record<string, string>]> = [
      ['light', light, lightTokens],
      ['p3', p3, lightTokens],
      [
        'dark',
        dark,
        {
          'semantic-info-text': 'oklch(80% 0.13 215.2)',
          'semantic-success-text': 'oklch(75% 0.18 162.5)',
          'semantic-error-text': 'oklch(81% 0.22 25.3)',
          'semantic-warning-text': 'oklch(80% 0.18 70.1)',
        },
      ],
      [
        'sepia',
        sepia,
        {
          'semantic-info-text': 'oklch(44% 0.1 215)',
          'semantic-success-text': 'oklch(45% 0.12 150)',
          'semantic-error-text': 'oklch(46% 0.2 25)',
          'semantic-warning-text': 'oklch(43% 0.12 85)',
        },
      ],
    ];

    for (const [theme, region, tokens] of cases) {
      for (const [token, value] of Object.entries(tokens)) {
        expect(region, `${theme} ${token}`).toContain(`--color-${token}: ${value}`);
      }
    }
    for (const kind of ['info', 'success', 'error', 'warning']) {
      expect(cssContent).toContain(
        `--color-semantic-${kind}-text: var(--color-semantic-${kind}-text)`,
      );
    }

    // The raw P3 error override must keep the base 53% lightness: the previous
    // 63.7% value measured 3.81:1 on the light surface (WCAG 1.4.3 failure).
    expect(cssContent).toContain('--color-semantic-error: oklch(53% 0.22 25.3)');
  });

  it('computes >= 4.5:1 for every semantic text token on bases and raw tints', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');
    const { light, p3, dark, sepia } = readThemeRegions(cssContent);
    const cases: Array<[string, string, string | undefined]> = [
      ['light', light, undefined],
      // P3 redeclares semantic colors but inherits all three light bases.
      ['p3', p3, light],
      ['dark', dark, undefined],
      ['sepia', sepia, undefined],
    ];
    const kinds = ['success', 'error', 'info', 'warning'] as const;
    const bases = ['background', 'surface', 'background-tertiary'] as const;

    for (const [theme, region, fallback] of cases) {
      for (const kind of kinds) {
        const foreground = oklchToGammaSrgb(readOklch(region, `semantic-${kind}-text`, fallback));
        const raw = oklchToGammaSrgb(readOklch(region, `semantic-${kind}`, fallback));
        for (const base of bases) {
          const background = oklchToGammaSrgb(readOklch(region, base, fallback));
          const surfaces: Array<[string, [number, number, number]]> = [
            ['base', background],
            ['/10', compositeGammaSrgb(raw, background, 0.1)],
            ['/20', compositeGammaSrgb(raw, background, 0.2)],
          ];
          for (const [tint, surface] of surfaces) {
            const ratio = contrastRatio(relativeLuminance(foreground), relativeLuminance(surface));
            expect(ratio, `${theme} ${kind}-text on ${base} ${tint}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });
});
