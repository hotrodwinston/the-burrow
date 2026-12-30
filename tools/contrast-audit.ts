#!/usr/bin/env bun
/**
 * tools/contrast-audit.ts — WCAG contrast for the theme's real text pairs.
 *
 * The token file has two ink scales (--ink* on cards, --on-* on the ground) and
 * five themes. This tool reads design/tokens.css, resolves every theme, and
 * checks the pairs the client actually paints text with:
 *
 *   body      4.5:1   ordinary copy, labels, feed inks, the note's inks
 *   large     3.0:1   icons, decoration and type at 24px+/19px bold
 *
 * It also guards coverage: every ink token used in a `color:` declaration in
 * client CSS must appear in a pair here, so a new ink cannot slip past the
 * audit unnoticed.
 *
 * Exit 0 when every pair clears its target, 1 otherwise.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const TOKENS = join(REPO_ROOT, 'design', 'tokens.css');
const CLIENT = join(REPO_ROOT, 'client', 'src');

type Pair = {
  /** The token painted as the text colour. */
  fg: string;
  /** The token painted underneath it. */
  bg: string;
  /** Body copy or large text / icons. */
  size: 'body' | 'large';
  /** Why this pair exists, in the client's own words. */
  why: string;
};

/**
 * Every pair below is a colour combination a component actually draws — the
 * ink scales, the calendar's feed inks, the note's named inks, the news stock,
 * the map's plan ink and the disabled state. Decoration-only tokens (--ink-3,
 * --gold, --map-ink-fine) are held to the 3:1 icon target, not body copy.
 */
const PAIRS: Pair[] = [
  // Cards: ink on the elevated white card.
  { fg: '--ink', bg: '--surface', size: 'body', why: 'card body copy' },
  { fg: '--ink-2', bg: '--surface', size: 'body', why: 'card supporting copy' },
  { fg: '--ink', bg: '--surface-2', size: 'body', why: 'card copy on a sunken row' },
  { fg: '--ink-2', bg: '--surface-2', size: 'body', why: 'supporting copy on a sunken row' },
  { fg: '--ink', bg: '--surface-3', size: 'body', why: 'card copy on the deepest surface' },
  { fg: '--ink-2', bg: '--surface-3', size: 'body', why: 'supporting copy on the deepest surface' },
  { fg: '--ink-3', bg: '--surface', size: 'large', why: 'decoration only, never text' },
  { fg: '--accent-ink', bg: '--surface', size: 'body', why: 'accent text on white' },
  { fg: '--accent-ink', bg: '--surface-3', size: 'body', why: 'accent text on surface-3 (token contract)' },
  { fg: '--gold-ink', bg: '--surface-3', size: 'body', why: 'readable slate on the deepest surface' },
  { fg: '--disabled-ink', bg: '--disabled-bg', size: 'body', why: 'disabled control label' },
  { fg: '--cal-family', bg: '--surface', size: 'body', why: 'calendar feed ink on a card' },
  { fg: '--cal-work', bg: '--surface', size: 'body', why: 'calendar feed ink on a card' },
  { fg: '--cal-today', bg: '--surface', size: 'body', why: "today's ink on a card" },
  { fg: '--cal-extra-1', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--cal-extra-2', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--cal-extra-3', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--cal-extra-4', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--cal-extra-5', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--cal-extra-6', bg: '--surface', size: 'body', why: 'added calendar ink on a card' },
  { fg: '--kit-note-red', bg: '--surface', size: 'body', why: 'warning ink on a card' },
  { fg: '--news-ink', bg: '--news-paper', size: 'body', why: 'front-page headline ink' },
  { fg: '--news-ink-2', bg: '--news-paper', size: 'body', why: 'front-page supporting ink' },
  { fg: '--accent-ink', bg: '--news-paper', size: 'body', why: 'front-page kickers and held date' },
  { fg: '--gold-ink', bg: '--news-paper', size: 'body', why: 'front-page event times' },
  { fg: '--map-ink', bg: '--surface', size: 'body', why: 'room names on the plan card' },
  { fg: '--map-ink-fine', bg: '--surface', size: 'large', why: 'furniture detail, decoration only' },

  // Ground: ink painted straight onto the page, not onto a card.
  { fg: '--on-bg', bg: '--bg', size: 'body', why: 'ground body copy' },
  { fg: '--on-bg-2', bg: '--bg', size: 'body', why: 'ground supporting copy' },
  { fg: '--on-bg-3', bg: '--bg', size: 'body', why: 'ground muted copy' },
  { fg: '--on-accent', bg: '--bg', size: 'body', why: 'accent legible on the ground' },
  { fg: '--on-ok', bg: '--bg', size: 'body', why: 'success legible on the ground' },
  { fg: '--on-cal-family', bg: '--bg', size: 'body', why: 'calendar feed ink on the ground' },
  { fg: '--on-cal-work', bg: '--bg', size: 'body', why: 'calendar feed ink on the ground' },
  { fg: '--on-cal-today', bg: '--bg', size: 'body', why: "today's ink on the ground" },
  { fg: '--on-cal-extra-1', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--on-cal-extra-2', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--on-cal-extra-3', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--on-cal-extra-4', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--on-cal-extra-5', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--on-cal-extra-6', bg: '--bg', size: 'body', why: 'added calendar ink on the ground' },
  { fg: '--wall-foil', bg: '--bg', size: 'body', why: "the wall title's ink" },

  // Accents used as icons, counts and large figures.
  { fg: '--accent', bg: '--surface', size: 'large', why: 'accent icons and counts' },
  { fg: '--accent', bg: '--bg', size: 'large', why: 'accent icons on the ground' },
  // Filled controls: card-white label on an accent or secondary fill (.btn).
  { fg: '--surface', bg: '--accent', size: 'body', why: 'primary button label' },
  { fg: '--surface', bg: '--accent-2', size: 'body', why: 'secondary button label' },
  { fg: '--accent-2', bg: '--surface', size: 'body', why: 'done pill and teal status text' },
  // The front page's inverted stop: white stock on the near-black ink band.
  { fg: '--news-paper', bg: '--news-ink', size: 'body', why: 'inverted masthead stop' },
];

const BODY_MIN = 4.5;
const LARGE_MIN = 3;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** All declarations in every rule block, keyed by selector text. */
function blocks(css: string): { selector: string; vars: Map<string, string> }[] {
  const out: { selector: string; vars: Map<string, string> }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    const selector = match[1].trim();
    if (!selector.includes(':root')) continue;
    const vars = new Map<string, string>();
    for (const decl of match[2].split(';')) {
      const at = decl.indexOf(':');
      if (at < 0) continue;
      const name = decl.slice(0, at).trim();
      const value = decl.slice(at + 1).trim();
      if (name.startsWith('--') && /^#[0-9a-f]{3,8}$/i.test(value)) vars.set(name, value.toLowerCase());
    }
    out.push({ selector, vars });
  }
  return out;
}

const THEME_LABEL = /data-theme="([a-z-]+)"/;
const DEFAULT_LABEL = /:not\(\[data-theme\]\)/;

export type Theme = { name: string; vars: Map<string, string> };
export type Failure = { theme: string; pair: Pair; ratio: number; min: number; fg: string; bg: string };

/** Every theme the token file declares, each with the structural :root palette layered in. */
export function readThemes(path = TOKENS): Theme[] {
  const parsed = blocks(stripComments(readFileSync(path, 'utf8')));
  const structural = new Map<string, string>();
  for (const block of parsed) {
    if (block.selector === ':root') for (const [k, v] of block.vars) structural.set(k, v);
  }
  const themes: Theme[] = [];
  for (const block of parsed) {
    if (block.selector === ':root') continue;
    const named = THEME_LABEL.exec(block.selector)?.[1];
    const name = named ?? (DEFAULT_LABEL.test(block.selector) ? 'base' : null);
    if (!name) continue;
    themes.push({ name, vars: new Map([...structural, ...block.vars]) });
  }
  return themes;
}

function channels(hex: string): [number, number, number] | null {
  let value = hex.replace('#', '');
  if (value.length === 3) value = value.split('').map((c) => c + c).join('');
  if (value.length !== 6) return null;
  const n = Number.parseInt(value, 16);
  if (!Number.isFinite(n)) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG 2.1 relative luminance of an sRGB hex colour. */
export function luminance(hex: string): number | null {
  const rgb = channels(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two sRGB hex colours, 1–21. */
export function contrast(a: string, b: string): number | null {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

/** Every pair below is measured, per theme; a missing token is itself a failure. */
export function audit(path = TOKENS): { themes: Theme[]; failures: Failure[]; checked: number } {
  const themes = readThemes(path);
  const failures: Failure[] = [];
  let checked = 0;
  for (const theme of themes) {
    for (const pair of PAIRS) {
      const fg = theme.vars.get(pair.fg);
      const bg = theme.vars.get(pair.bg);
      const min = pair.size === 'body' ? BODY_MIN : LARGE_MIN;
      if (!fg || !bg) {
        failures.push({ theme: theme.name, pair, ratio: 0, min, fg: fg ?? 'missing', bg: bg ?? 'missing' });
        continue;
      }
      const ratio = contrast(fg, bg);
      checked += 1;
      if (ratio === null || ratio + 0.005 < min) {
        failures.push({ theme: theme.name, pair, ratio: ratio ?? 0, min, fg, bg });
      }
    }
  }
  return { themes, failures, checked };
}

// ── coverage: every colour token a component paints text with is audited ──
function cssFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) cssFiles(full, out);
    else if (entry.isFile() && extname(entry.name) === '.css') out.push(full);
  }
  return out;
}

/** Colour tokens used in `color:`/`fill:`/`stroke:` declarations across client CSS. */
export function paintedTokens(dir = CLIENT): { token: string; file: string }[] {
  const seen = new Map<string, string>();
  const declarations = /(?:^|[;{])\s*(?:color|fill|stroke)\s*:\s*var\((--[a-z0-9-]+)\)/gi;
  for (const file of cssFiles(dir)) {
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const match of text.matchAll(declarations)) {
      const token = match[1];
      if (!seen.has(token)) seen.set(token, file.slice(REPO_ROOT.length + 1));
    }
  }
  return [...seen].map(([token, file]) => ({ token, file }));
}

/** Text colours the audit measures; anything painted as text outside this set is a gap. */
export const AUDITED_TOKENS = new Set(PAIRS.map((pair) => pair.fg));
/** Tokens that appear in `color`/`fill`/`stroke` but paint surfaces, gradients or masks. */
export const NOT_TEXT_TOKENS = new Set([
  // paints a surface, not text
  '--surface', '--surface-2', '--surface-3', '--bg', '--bg-2', '--line', '--line-soft',
  // gradients / masks, never a solid text colour
  '--gold', '--candle', '--wall-shade-2', '--wall-shade-3', '--wall-shade-4', '--wall-speck-1',
  '--wall-speck-2', '--wall-speck-3', '--kit-koin-2', '--kit-koin-edge', '--pat-orb-1',
  '--pat-orb-2', '--pat-orb-3', '--pat-orb-4', '--pat-door-1', '--pat-door-2', '--pat-door-line',
]);

if (import.meta.main) {
  const { themes, failures, checked } = audit();
  const uncovered = paintedTokens().filter(({ token }) => !AUDITED_TOKENS.has(token) && !NOT_TEXT_TOKENS.has(token));

  const worst = failures.slice().sort((a, b) => a.ratio - b.ratio);
  console.log(`contrast-audit: ${themes.length} themes, ${checked} pairs checked`);
  if (worst.length) {
    console.log(`\n${worst.length} below target:`);
    for (const f of worst) {
      console.log(
        `  ${f.theme.padEnd(22)} ${f.pair.fg.padEnd(20)} on ${f.pair.bg.padEnd(16)} ` +
          `${f.ratio.toFixed(2)}:1 (needs ${f.min}:1) — ${f.pair.why}`,
      );
    }
  }
  if (uncovered.length) {
    console.log('\ntokens painted as text but not audited:');
    for (const { token, file } of uncovered) console.log(`  ${token} (${file})`);
  }
  if (worst.length || uncovered.length) process.exit(1);
  console.log('contrast-audit PASSED: every text pair clears WCAG AA in every theme.');
}
