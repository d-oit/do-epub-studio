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
function readOklch(region: string, token: string): Oklch {
  const declaration = new RegExp(`--color-${token}\\s*:\\s*(oklch\\([^)]*\\)|var\\(--[\\w-]+\\))`);
  const value = region.match(declaration)?.[1];
  if (!value) throw new Error(`--color-${token} not found in region`);
  if (value.startsWith('var(')) {
    const ref = value.slice(4, -1).replace(/^--color-/, '');
    return readOklch(region, ref);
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

/* WCAG 2.x relative luminance of one linear sRGB channel: gamma-encode, clip
   to the sRGB gamut (the worst-case rendering axe-core measures), linearize. */
function channelLuminance(channel: number): number {
  const gamma = channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
  const clipped = Math.min(1, Math.max(0, gamma));
  return clipped <= 0.04045 ? clipped / 12.92 : ((clipped + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const red = channelLuminance(r);
  const green = channelLuminance(g);
  const blue = channelLuminance(b);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first: number, second: number): number {
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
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

  it('pins the text-safe semantic success/error tokens and their @theme exposure', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');

    // Light and P3-light share the first two values (the P3 block re-declares
    // them, mirroring --color-semantic-info-text); sepia and dark differ.
    expect(cssContent).toContain('--color-semantic-success-text: oklch(52% 0.11 162.5)');
    expect(cssContent).toContain('--color-semantic-error-text: oklch(53% 0.208 25.3)');
    expect(cssContent).toContain('--color-semantic-success-text: oklch(45% 0.12 150)');
    expect(cssContent).toContain('--color-semantic-error-text: oklch(50% 0.2 25)');
    expect(cssContent).toContain('--color-semantic-success-text: oklch(75% 0.18 162.5)');
    expect(cssContent).toContain('--color-semantic-error-text: oklch(70% 0.22 25.3)');
    expect(cssContent).toContain(
      '--color-semantic-success-text: var(--color-semantic-success-text)',
    );
    expect(cssContent).toContain('--color-semantic-error-text: var(--color-semantic-error-text)');

    // The raw P3 error override must keep the base 53% lightness: the previous
    // 63.7% value measured 3.81:1 on the light surface (WCAG 1.4.3 failure).
    expect(cssContent).toContain('--color-semantic-error: oklch(53% 0.22 25.3)');
  });

  it('computes >= 4.5:1 contrast for semantic -text tokens on each theme surface', () => {
    const cssContent = fs.readFileSync(CSS_PATH, 'utf-8');
    const p3Start = cssContent.indexOf('@media (color-gamut: p3)');
    const darkStart = cssContent.search(/\[data-theme=['"]?dark['"]?\]/);
    const sepiaStart = cssContent.search(/\[data-theme=['"]?sepia['"]?\]/);
    const light = cssContent.slice(0, p3Start);
    const p3 = cssContent.slice(p3Start, darkStart);
    const dark = cssContent.slice(darkStart, sepiaStart);
    const sepia = cssContent.slice(sepiaStart, cssContent.indexOf('@theme'));

    // P3-light re-declares the light values, so the light cases cover it; pin
    // that the re-declaration exists so a future edit cannot silently drop it.
    expect(p3).toContain('--color-semantic-success-text: oklch(52% 0.11 162.5)');
    expect(p3).toContain('--color-semantic-error-text: oklch(53% 0.208 25.3)');

    const cases: Array<[string, string, string]> = [
      ['light success-text', light, 'semantic-success-text'],
      ['light error-text', light, 'semantic-error-text'],
      ['sepia success-text', sepia, 'semantic-success-text'],
      ['sepia error-text', sepia, 'semantic-error-text'],
      ['dark success-text', dark, 'semantic-success-text'],
      ['dark error-text', dark, 'semantic-error-text'],
    ];
    for (const [label, region, token] of cases) {
      const foreground = relativeLuminance(oklchToLinearSrgb(readOklch(region, token)));
      const surface = relativeLuminance(oklchToLinearSrgb(readOklch(region, 'surface')));
      const ratio = contrastRatio(foreground, surface);
      expect(ratio, `${label} contrast on surface`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
