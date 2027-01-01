/**
 * The small wall's full pages — Add event, the Daily Burrow and the House
 * map — and its compact home pieces are laid out again for 1024 by 600.
 * wall-small-pages.css draws them; every word is 18 px or more and every
 * target 60 px or more, and test/wall-small.test.ts keeps the rest of the
 * edition at 20 px and 64 px.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { HOUR_RADIUS, HOUR_RADIUS_SMALL } from '../client/src/wall/kit/TimePicker.tsx';
import { WMF_PAGE_SIZE, WMF_PAGE_SIZE_SMALL } from '../client/src/wall/map/WallMapFloor.tsx';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const PAGES_CSS = source('client/src/wall/wall-small-pages.css').replace(/\/\*[\s\S]*?\*\//g, '');
const BASE = '.app.panel.wall[data-wall-size="small"]';

type Rule = { selectors: string[]; props: Record<string, string> };
function selectorsOf(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map((one) => one.trim().replace(/\s+/g, ' ')).filter(Boolean);
}
function rules(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => {
    const props: Record<string, string> = {};
    for (const decl of m[2]!.split(';')) {
      const at = decl.indexOf(':');
      if (at > 0) props[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
    }
    return { selectors: selectorsOf(m[1]!), props };
  });
}
const RULES = rules(PAGES_CSS);
const rule = (selector: string): Record<string, string> => {
  const found = RULES.filter((one) => one.selectors.includes(selector));
  expect(found.length, selector).toBeGreaterThan(0);
  return Object.assign({}, ...found.map((one) => one.props)) as Record<string, string>;
};
const px = (value: string | undefined, what: string): number => {
  expect(value, what).toMatch(/^\d+px$/);
  return Number.parseFloat(value!);
};

describe('the small full pages: drawn at 1:1, no zoom', () => {
  test('wall-small-pages.css is loaded after wall-small.css and never zooms', () => {
    const page = source('client/src/wall/WallPage.tsx');
    expect(page).toContain("import './wall-small-pages.css';");
    expect(page.indexOf("import './wall-small.css';")).toBeLessThan(page.indexOf("import './wall-small-pages.css';"));
    expect(PAGES_CSS).not.toMatch(/\bzoom\s*:/);
    expect(source('client/src/wall/wall-small.css')).not.toContain('zoom: 0.5');
    expect(PAGES_CSS).not.toMatch(/scale\(/);
  });

  test('Add event fills the body at its own size, not 1832 px zoomed', () => {
    expect(rule(`${BASE} .wall-add`)!.width).toBe('100%');
    expect(rule(`${BASE} .wall-add`)!.height).toBe('100%');
    expect(rule(`${BASE} .wall-add-card`)!.height).toBe('86px');
    expect(rule(`${BASE} .wall-add-body`)!.height).toBe('auto');
    expect(rule(`${BASE} .wall-add .wall-kit-keyboard`)!.flex).toBe('1');
  });

  test('the Daily Burrow paper is a 1008 by 584 sheet inside the stage', () => {
    const paper = rule(`${BASE} .wall-front-paper`);
    expect([px(paper.left, 'left'), px(paper.top, 'top'), px(paper.width, 'width'), px(paper.height, 'height')]).toEqual([8, 8, 1008, 584]);
    expect(rule(`${BASE} .wall-front-body`)!['grid-template-columns']).toBe('480px minmax(0, 1fr)');
    expect(rule(`${BASE} .wall-front-body::before`)!.left).toBe('486px');
    expect(rule(`${BASE} .wall-front-news::before`)!.left).toBe('196px');
    expect(rule(`${BASE} .wall-front-head`)!.height).toBe('64px');
    expect(rule(`${BASE} .wall-front-title`)!['font-size']).toBe('46px');
    expect(rule(`${BASE} .wall-front-news`)!['grid-template-columns']).toBe('minmax(0, 2fr) minmax(0, 3fr)');
  });

  test('the House map sheet fills the body, shows one floor and no transform', () => {
    expect(rule(`${BASE} .wall-map`)!.width).toBe('100%');
    expect(rule(`${BASE} .wall-map`)!.height).toBe('100%');
    expect(rule(`${BASE} .wall-map-fit`)!.transform).toBe('none');
    const map = source('client/src/wall/map/WallMap.tsx');
    expect(map).toContain('if (small) { setScale(1); return; }');
    expect(map).toContain('className="wall-map-floor-tabs"');
    expect(map).toContain('const shownFloors = small ? state.floors.filter((entry) => entry.floor === floorAt) : state.floors;');
  });
});

describe('the small full pages: every word 18 px or more and every target 60 px or more', () => {
  test('every word in wall-small-pages.css is 18 px or more', () => {
    for (const match of PAGES_CSS.matchAll(/font-size:\s*([\d.]+)px/g)) expect(Number(match[1])).toBeGreaterThanOrEqual(18);
  });

  test('every control in wall-small-pages.css is 60 px or more', () => {
    const targets: [string, string, number][] = [
      [`${BASE} .wall-add-btn`, 'min-height', 60],
      [`${BASE} .wall-add-face`, 'min-height', 60],
      [`${BASE} .wall-add .wall-kit-pad-key`, 'height', 60],
      [`${BASE} .wall-add-chip`, 'height', 60],
      [`${BASE} .wall-add .wall-kit-key`, 'min-height', 60],
      [`${BASE} .wall-add .wall-kit-bar-btn`, 'height', 60],
      [`${BASE} .wall-add .wall-kit-day-grid`, 'grid-auto-rows', 0],
      [`${BASE} .wall-add .wall-kit-hour`, 'width', 60],
      [`${BASE} .wall-add .wall-kit-chip`, 'min-height', 60],
      [`${BASE} .wall-add .wall-kit-all-day`, 'min-height', 60],
      [`${BASE} .wall-map-floor-tab`, 'min-height', 60],
      [`${BASE} .wall-map-replay`, 'min-height', 60],
      [`${BASE} .wall-map-action`, 'min-height', 60],
      [`${BASE} .wmf-page-button`, 'min-height', 60],
      [`${BASE} .wmf-device`, 'min-height', 60],
      [`${BASE} .wall-map-card-action`, 'min-height', 60],
      [`${BASE} .wall-map-card-ctrl`, 'min-height', 60],
      [`${BASE} .wall-remote-key`, 'min-height', 60],
      [`${BASE} .wall-map-floor-tab`, 'min-width', 60],
      [`${BASE} .wmf-page-button`, 'min-width', 60],
    ];
    for (const [selector, prop, floor] of targets) {
      if (floor === 0) { expect(rule(selector)![prop], selector).toBe(`minmax(0, 1fr)`); continue; }
      expect(px(rule(selector)![prop], `${selector} ${prop}`)).toBeGreaterThanOrEqual(floor);
    }
  });

  test('the small clock ring keeps 60 px hour buttons clear of each other on a 320 px face', () => {
    expect(HOUR_RADIUS_SMALL).toBeLessThan(HOUR_RADIUS);
    const chord = 2 * HOUR_RADIUS_SMALL * Math.sin(Math.PI / 12);
    expect(chord).toBeGreaterThanOrEqual(60);
    const dial = px(rule(`${BASE} .wall-add .wall-kit-dial`)!.width, 'dial width');
    const pad = px(rule(`${BASE} .wall-add .wall-kit-dial`)!.padding, 'dial padding');
    const hour = px(rule(`${BASE} .wall-add .wall-kit-hour`)!.width, 'hour width');
    expect(dial).toBe(320);
    expect(HOUR_RADIUS_SMALL + hour / 2).toBeLessThanOrEqual(dial / 2 - pad);
    expect(source('client/src/wall/kit/TimePicker.tsx')).toContain("const radius = useContext(WallSizeShown) === 'small' ? HOUR_RADIUS_SMALL : HOUR_RADIUS;");
  });

  test('the small House map shows three room cards a page and each keeps its floor', () => {
    expect(WMF_PAGE_SIZE_SMALL).toBe(3);
    expect(WMF_PAGE_SIZE).toBe(4);
    const floor = source('client/src/wall/map/WallMapFloor.tsx');
    expect(floor).toContain('const pageSize = props.pageSize ?? WMF_PAGE_SIZE;');
    expect(floor).toContain('rows.slice(shown * pageSize, shown * pageSize + pageSize)');
    const map = source('client/src/wall/map/WallMap.tsx');
    expect(map).toContain('pageSize={small ? WMF_PAGE_SIZE_SMALL : WMF_PAGE_SIZE}');
    expect(rule(`${BASE} .wmf-room-devices`)!['grid-template-columns']).toBe('repeat(auto-fit, minmax(130px, 1fr))');
  });

  test('the Daily Burrow small steps never go under 18 px', () => {
    const view = source('client/src/wall/front/FrontPageView.tsx');
    for (const name of ['TITLE_SIZES_SMALL', 'H2_SIZES_SMALL', 'WHO_SIZES_SMALL', 'STOP_SIZES_SMALL', 'COUNT_NAME_SIZES_SMALL', 'GIRL_SIZES_SMALL', 'FRONT_VERSE_SIZES_SMALL']) {
      const m = new RegExp(`const ${name} = \\[([^\\]]+)\\]`).exec(view);
      expect(m, name).not.toBeNull();
      for (const value of m![1]!.split(',').map((part) => Number(part.trim()))) expect(value, name).toBeGreaterThanOrEqual(18);
    }
    expect(view).toContain("const small = useContext(WallSizeShown) === 'small';");
    expect(view).toContain('const h2Sizes = small ? H2_SIZES_SMALL : H2_SIZES;');
    expect(rule(`${BASE} .wall-front-verse`)!.flex).toBe('1 1 auto');
    expect(rule(`${BASE} .wall-front-verse-kick`)!['font-size']).toBe('18px');
    expect(rule(`${BASE} .wall-front-verse-long`)!.display).toBe('none');
    expect(rule(`${BASE} .wall-front-verse-short`)!.display).toBe('inline');
    expect(rule(`${BASE} .wall-front-vtext`)!['font-size']).toBe('20px');
    expect(view).toContain('data-front-item="verse"');
    expect(view).toContain("const wrapSizes = lines > 1 ? [floor, ...[22, 20].filter((size) => size < floor)] : [floor, ...[22].filter((size) => size < floor)];");
  });
});

describe('the small full pages: the rules stay scoped and token-only', () => {
  test('every rule starts at the small stage, with no raw colours, colour transitions or imports', () => {
    for (const one of RULES) for (const selector of one.selectors) expect(selector.startsWith(BASE), selector).toBe(true);
    expect(PAGES_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(PAGES_CSS).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/);
    expect(PAGES_CSS).not.toMatch(/transition/);
    expect(PAGES_CSS).not.toMatch(/animation/);
    expect(PAGES_CSS).not.toMatch(/@import/);
    expect(PAGES_CSS).not.toMatch(/:[a-z-]+:hover/);
  });
});
