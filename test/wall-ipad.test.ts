/**
 * The kitchen wall's iPad 7th gen edition: a 4:3 stage of the same 1920 width
 * and 1440 height (size.ts) that fills a 7th gen iPad's 1080 by 810 points at
 * 0.5625, with the wide 1920 by 1080 board unchanged. The boxes are
 * home/places.ts's WALL_IPAD_*; wall-ipad.css draws them and this holds the
 * two to each other. Fit inside the cards is measured in a real browser, not
 * here (the live check at 1080 by 810).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed } from '../client/src/api.ts';
import { WALL_H, WALL_W } from '../client/src/wall/contract.ts';
import { WALL_IPAD_BELOW, WALL_IPAD_H, WALL_IPAD_W, wallSizeFor, WallSizeShown } from '../client/src/wall/size.ts';
import {
  DINNER_IPAD, PINNED_ACTIONS_IPAD, TODAY_BUDGET_WITH_DINNER_IPAD, WALL_CARDS, WALL_IPAD_CARDS,
} from '../client/src/wall/home/places.ts';
import { TODAY_BUDGET, TODAY_BUDGET_IPAD, TODAY_ROW_PX } from '../client/src/wall/home/today.ts';
import { VERSE_SIZES, VERSE_SIZES_IPAD } from '../client/src/wall/home/fit.ts';
import { TodayCard } from '../client/src/wall/home/TodayCard.tsx';
import { fitPhoto, PHOTO_MAX_H, PHOTO_MAX_H_IPAD } from '../client/src/wall/memories/model.ts';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const IPAD_CSS = source('client/src/wall/wall-ipad.css').replace(/\/\*[\s\S]*?\*\//g, '');
const BASE_CSS = source('client/src/wall/wall.css').replace(/\/\*[\s\S]*?\*\//g, '');
const BASE = '.app.panel.wall[data-wall-size="ipad"]';

type Rule = { selectors: string[]; props: Record<string, string> };
/** Splits a selector list on its top-level commas only, so :is([data-rows="3"], [data-rows="4"]) stays one selector. */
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
const RULES = rules(IPAD_CSS);
function ruleIn(all: Rule[], selector: string): Record<string, string> {
  const found = all.filter((one) => one.selectors.includes(selector));
  expect(found.length, selector).toBeGreaterThan(0);
  return Object.assign({}, ...found.map((one) => one.props)) as Record<string, string>;
}
const rule = (selector: string) => ruleIn(RULES, selector);
const baseRule = (selector: string) => ruleIn(rules(BASE_CSS), selector);
const px = (value: string | undefined, what: string): number => {
  expect(value, what).toMatch(/^-?\d+px$/);
  return Number.parseFloat(value!);
};

/** The stage's scale as WallPage.tsx computes it: the 1920 by 1440 board on the iPad edition. */
const scale = (width: number, height: number, size: 'wide' | 'ipad') => (size === 'ipad'
  ? Math.min(width / WALL_IPAD_W, height / WALL_IPAD_H) || 1
  : Math.min(width / WALL_W, height / WALL_H) || 1);

describe('the iPad 7th gen stage: 4:3, the same width as the TV stage, 1440 tall', () => {
  test('a 7th gen iPad is 4:3 (2160 by 1620 px, 1080 by 810 points), and so is the iPad stage', () => {
    // 2160 x 1620 and 1080 x 810 are both 4:3.
    expect(2160 * 3).toBe(1620 * 4);
    expect(1080 * 3).toBe(810 * 4);
    expect(WALL_IPAD_W).toBe(1920);
    expect(WALL_IPAD_H).toBe(1440);
    expect(WALL_IPAD_W * 3).toBe(WALL_IPAD_H * 4);
    // The TV's 1920 by 1080 stage is untouched.
    expect([WALL_W, WALL_H]).toEqual([1920, 1080]);
  });

  test('at 1080 by 810 the iPad edition fills the screen at 0.5625 with no bands; the wide board would letterbox', () => {
    const ipad = scale(1080, 810, 'ipad');
    expect(ipad).toBe(0.5625);
    expect(WALL_IPAD_W * ipad).toBe(1080);
    expect(WALL_IPAD_H * ipad).toBe(810);
    const wide = scale(1080, 810, 'wide');
    expect(wide).toBe(0.5625);
    expect(WALL_H * wide).toBe(607.5);
    // The iPad with the browser's bars showing (1080 by 745) still gets the iPad stage and fills it.
    const barred = scale(1080, 745, 'ipad');
    expect(Math.abs(WALL_IPAD_W * barred - 1080)).toBeLessThan(WALL_IPAD_H * barred);
    expect(WALL_IPAD_H * barred).toBeLessThanOrEqual(745 + 0.001);
  });

  test('the iPad edition is chosen by the window shape, /panel/ipad or ?size=ipad; 16:10 and wider keep the wide board', () => {
    expect(WALL_IPAD_BELOW).toBe(1.6);
    expect(wallSizeFor(1080, 810)).toBe('ipad'); // 7th gen iPad, landscape
    expect(wallSizeFor(1080, 745)).toBe('ipad'); // 7th gen iPad, landscape, with browser bars
    expect(wallSizeFor(810, 1080)).toBe('ipad'); // portrait
    expect(wallSizeFor(2160, 1620)).toBe('ipad'); // its pixels
    expect(wallSizeFor(1024, 768)).toBe('ipad'); // an older 4:3 iPad
    expect(wallSizeFor(1920, 1200)).toBe('wide'); // 16:10 monitor
    expect(wallSizeFor(1920, 1080)).toBe('wide'); // TV and laptop
    expect(wallSizeFor(1280, 800)).toBe('wide');
    expect(wallSizeFor(1080, 810, '/panel/ipad')).toBe('ipad');
    expect(wallSizeFor(1920, 1080, '/panel/ipad')).toBe('ipad');
    expect(wallSizeFor(1080, 810, '/panel', '?size=tv')).toBe('wide');
    expect(wallSizeFor(1920, 1080, '/panel', '?size=ipad')).toBe('ipad');
    expect(wallSizeFor(1920, 1080, '/panel', '?size=ipad&x=1')).toBe('ipad');
    expect(wallSizeFor(1920, 1080, '/panel', '?x=1')).toBe('wide');
  });

  test('the wall page draws the stage at 1920 by 1440, scaled for the iPad, and /panel/ipad opens the panel', () => {
    const page = source('client/src/wall/WallPage.tsx');
    // The wide stage's own scale expression is kept word for word (wall-fit.test.ts pins it too).
    expect(page).toContain('Math.min(window.innerWidth / WALL_W, window.innerHeight / WALL_H)');
    expect(page).toContain('Math.min(window.innerWidth / WALL_IPAD_W, window.innerHeight / WALL_IPAD_H)');
    expect(page).toContain('wallSizeFor(window.innerWidth, window.innerHeight, window.location.pathname, window.location.search)');
    expect(page).toContain('data-wall-size={size === \'wide\' ? undefined : size}');
    expect(page).toContain('<WallSizeShown.Provider value={size}>');
    expect(page).toContain("import './wall-ipad.css';");
    expect(page.indexOf("import './wall.css';")).toBeLessThan(page.indexOf("import './wall-ipad.css';"));
    expect(source('client/src/App.tsx')).toContain("if (path === '/panel' || path === '/panel/ipad' || path === '/panel/small') return <Panel />;");
    // The stage itself: the iPad stage's own width and height, under the iPad attribute only.
    expect(rule(BASE)!.width).toBe('1920px');
    expect(rule(BASE)!.height).toBe('1440px');
  });
});

describe('the wide board: the cards match wall.css and WALL_CARDS', () => {
  test('every wide card sits inside the 1920 by 1080 stage, with the dock 120 px tall and 40 px above the foot', () => {
    for (const [name, box] of Object.entries(WALL_CARDS)) {
      const base = baseRule(`.wall-${name}`);
      expect(px(base.top, `${name} top`)).toBe(box.top);
      expect(px(base.height, `${name} height`)).toBe(box.height);
      if (base.left !== undefined) {
        expect(px(base.left, `${name} left`)).toBe(box.left);
      } else {
        expect(px(base.right, `${name} right`)).toBe(WALL_W - box.left - box.width);
      }
      if (base.width !== undefined) expect(px(base.width, `${name} width`)).toBe(box.width);
      expect(box.left + box.width, name).toBeLessThanOrEqual(WALL_W);
      expect(box.top + box.height, name).toBeLessThanOrEqual(WALL_H);
    }
    expect(WALL_CARDS.dock.height).toBe(120);
    expect(WALL_CARDS.dock.top + WALL_CARDS.dock.height).toBe(WALL_H - 40);
  });
});

describe('the iPad board: the same cards, 360 px more room down the stage', () => {
  test('the home cards match the stylesheet, and every card sits inside the 1920 by 1440 stage without overlapping', () => {
    const cards = WALL_IPAD_CARDS;
    for (const [name, box] of Object.entries(cards)) {
      expect(box.left, name).toBeGreaterThanOrEqual(0);
      expect(box.top, name).toBeGreaterThanOrEqual(0);
      expect(box.left + box.width, name).toBeLessThanOrEqual(WALL_IPAD_W);
      expect(box.top + box.height, name).toBeLessThanOrEqual(WALL_IPAD_H);
      // The header is the wide board's own box (wall.css, untouched); every other card has its iPad rule.
      const wide: { left: number; top: number; width: number; height: number } = WALL_CARDS[name as keyof typeof WALL_CARDS];
      const mine: { left: number; top: number; width: number; height: number } = box;
      if (name === 'header') {
        expect([mine.left, mine.top, mine.width, mine.height]).toEqual([wide.left, wide.top, wide.width, wide.height]);
        continue;
      }
      // The columns (left, width) stay the wide board's own; the iPad sheet sets at least the vertical numbers.
      const css = rule(`${BASE} .wall-${name}`);
      const base = baseRule(`.wall-${name}`);
      expect(css.top !== undefined || css.height !== undefined, `${name} vertical override`).toBe(true);
      expect(px(css.top ?? base.top, `${name} top`)).toBe(mine.top);
      expect(px(css.height ?? base.height, `${name} height`)).toBe(mine.height);
      // The dock is placed by left and right (44 px each side), the other cards by left and width.
      if (base.left !== undefined) expect(px(css.left ?? base.left, `${name} left`)).toBe(mine.left);
      else expect(px(base.right, `${name} right`)).toBe(WALL_IPAD_W - mine.left - mine.width);
      if (base.width !== undefined) expect(px(css.width ?? base.width, `${name} width`)).toBe(mine.width);
      // The same columns and the same width as the wide board: only the vertical numbers move.
      expect([mine.left, mine.width], name).toEqual([wide.left, wide.width]);
      expect(mine.height, name).toBeGreaterThanOrEqual(wide.height);
      expect(mine.height > wide.height || mine.top > wide.top, `${name} moves down the stage`).toBe(true);
    }
    const list = Object.entries(cards);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [aName, a] = list[i]!;
        const [bName, b] = list[j]!;
        const apart = a.left + a.width <= b.left || b.left + b.width <= a.left || a.top + a.height <= b.top || b.top + b.height <= a.top;
        expect(apart, `${aName} and ${bName} overlap`).toBe(true);
      }
    }
    // The dock keeps its 40 px foot below it, and the header stays at the top.
    expect(cards.dock.top + cards.dock.height).toBe(WALL_IPAD_H - 40);
    expect(cards.header).toEqual(WALL_CARDS.header);
  });

  test('the dinner line and the pinned actions match their boxes and leave their gaps', () => {
    const dinner = rule(`${BASE} .wall-home > .wall-place[data-place="dinner"]`);
    expect(px(dinner.top, 'dinner top')).toBe(DINNER_IPAD.top);
    // Inside Today's foot: the card's bottom less its 26 px padding is the line's bottom.
    expect(DINNER_IPAD.top + DINNER_IPAD.height).toBe(WALL_IPAD_CARDS.today.top + WALL_IPAD_CARDS.today.height - 26);
    expect([DINNER_IPAD.left, DINNER_IPAD.width, DINNER_IPAD.height]).toEqual([76, 640, 66]);

    const pinned = rule(`${BASE} .wall-home > .wall-place[data-place="pinned"]`);
    expect(px(pinned.top, 'pinned top')).toBe(PINNED_ACTIONS_IPAD.top);
    const photo = WALL_IPAD_CARDS.photo;
    // Without the strip the photo fills the right column down to 1252.
    expect(photo.top + photo.height).toBe(WALL_IPAD_CARDS.verse.top + WALL_IPAD_CARDS.verse.height);
    // With the strip, the photo gives up its 64 px and the 12 px gap above it.
    const pinnedPhoto = rule(`${BASE} .wall-home:has(> .wall-place[data-place="pinned"]) .wall-photo`);
    expect(px(pinnedPhoto.height, 'pinned photo height')).toBe(1024);
    expect(PINNED_ACTIONS_IPAD.top - (photo.top + 1024)).toBe(12);
    expect(PINNED_ACTIONS_IPAD.top + PINNED_ACTIONS_IPAD.height).toBe(WALL_IPAD_CARDS.verse.top + WALL_IPAD_CARDS.verse.height);

    // The home board no longer draws a note section.
    expect(
      RULES.some((one) => one.selectors.includes(`${BASE} .wall-home > .wall-place[data-place="note"]`)),
    ).toBe(false);
    expect(source('client/src/wall/wall-places.css')).not.toMatch(/data-place="note"/);
  });

  test('Today: the iPad budget is the 512 px card less its padding and label, and fits at least one more row', () => {
    const card = WALL_IPAD_CARDS.today;
    const padY = Number(/\.wall-card \{[^}]*padding:\s*(\d+)px \d+px/.exec(source('client/src/wall/wall.css'))![1]);
    expect(padY).toBe(26);
    expect(TODAY_BUDGET_IPAD).toBe(card.height - 2 * padY - 26);
    expect(TODAY_BUDGET).toBe(WALL_CARDS.today.height - 2 * padY - 26);
    expect(TODAY_BUDGET_IPAD - TODAY_BUDGET).toBe(card.height - WALL_CARDS.today.height);
    expect(TODAY_BUDGET_IPAD - TODAY_BUDGET).toBeGreaterThanOrEqual(TODAY_ROW_PX.later);
    expect(TODAY_BUDGET_WITH_DINNER_IPAD).toBe(TODAY_BUDGET_IPAD - DINNER_IPAD.height);
    expect(TODAY_BUDGET_WITH_DINNER_IPAD).toBeGreaterThan(TODAY_BUDGET_IPAD - 92);
    // The component takes the iPad budget from the stage it is on.
    const code = source('client/src/wall/home/TodayCard.tsx');
    expect(code).toContain("const size = useContext(WallSizeShown)");
    expect(code).toContain("size === 'ipad'");
    expect(code).toContain('TODAY_BUDGET_IPAD');
    expect(code).toContain('TODAY_BUDGET_WITH_DINNER_IPAD');
  });

  test('Today shows more of the day on the iPad card than on the wide one', () => {
    const NOW = new Date('2026-11-21T20:30:00Z'); // 2:30 PM in the house's zone
    const feed: CalendarFeed = {
      id: 'family', label: 'Family', person: null, state: 'connected', account_email: null,
      last_synced_at: '2026-11-21T20:25:00Z', last_error: null, stale: false,
    };
    const hours = ['22', '23', '00', '01', '02', '03', '04', '05', '06', '07'];
    const events: CalendarEvent[] = hours.map((hour, at) => ({
      id: `family:e${at}`, feed: 'family', title: `Event ${at + 1}`, location: null, all_day: false,
      start: at < 2 ? `2026-11-21T${hour}:00:00Z` : `2026-11-22T${hour}:00:00Z`,
      end: at < 2 ? `2026-11-21T${hour}:30:00Z` : `2026-11-22T${hour}:30:00Z`,
      start_date: null, end_date: null, days: ['2026-11-21'], start_label: `H${at}`, end_label: null,
    }));
    const calendar: CalendarDayView = {
      date: '2026-11-21', events, stale: false, feeds: [feed], synced_at: feed.last_synced_at,
      pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: 'Not sure about Dad' },
    };
    const draw = (value: 'wide' | 'ipad') => renderToStaticMarkup(
      createElement(WallSizeShown.Provider, { value }, createElement(TodayCard, { calendar, now: NOW })),
    );
    const rows = (html: string) => (html.match(/data-today-row=/g) ?? []).length;
    const wide = rows(draw('wide'));
    const ipad = rows(draw('ipad'));
    expect(ipad).toBeGreaterThan(wide);
  });

  test('Tasks: a 160 px ring fits a third of the 540 px card in both layouts, and the dense rows a quarter', () => {
    const base = rule(`${BASE} .wall-tasks`);
    const padLeft = px(base['padding-left'], 'tasks padding-left');
    const padRight = px(base['padding-right'], 'tasks padding-right');
    expect([padLeft, padRight]).toEqual([22, 22]);
    const contentW = WALL_IPAD_CARDS.tasks.width - padLeft - padRight;
    const girls = rule(`${BASE} .wall-girls`);
    const [, columnGap] = girls.gap!.split(/\s+/).map((one) => Number.parseFloat(one)) as [number, number];
    // Scoped to the Tasks card so the Daily Burrow's smaller chore rings are not enlarged and clipped.
    const ring = rule(`${BASE} .wall-tasks .wall-ring`);
    expect(px(ring.width, 'ring width')).toBe(160);
    expect(px(ring.height, 'ring height')).toBe(160);
    expect((contentW - 2 * columnGap) / 3).toBeGreaterThanOrEqual(160);
    // With Koin on the columns have no gap and the same 160 px ring.
    const koin = rule(`${BASE} .wall-tasks[data-koin="true"] .wall-ring`);
    expect([px(koin.width, 'koin ring width'), px(koin.height, 'koin ring height')]).toEqual([160, 160]);
    expect(contentW / 3).toBeGreaterThanOrEqual(160);
    // Dense rows: four across.
    const dense = rule(`${BASE} .wall-tasks:is([data-rows="3"], [data-rows="4"]) .wall-ring`);
    expect(px(dense.width, 'dense ring width')).toBe(112);
    expect((contentW - 3 * columnGap) / 4).toBeGreaterThanOrEqual(112);
    // ISC-3 and ISC-4: no text under 20 px, every ring a 64 px target or more.
    expect(px(rule(`${BASE} .wall-girl b`)['font-size'], 'name size')).toBeGreaterThanOrEqual(32);
    expect(px(rule(`${BASE} .wall-girl-count`)['font-size'], 'count size')).toBeGreaterThanOrEqual(20);
  });

  test('This week: the iPad verse may start larger and still steps down to the 20 px floor', () => {
    expect(Math.max(...VERSE_SIZES_IPAD)).toBeGreaterThan(Math.max(...VERSE_SIZES));
    expect(Math.min(...VERSE_SIZES_IPAD)).toBe(20);
    expect(Math.min(...VERSE_SIZES)).toBe(20);
    for (let i = 1; i < VERSE_SIZES_IPAD.length; i += 1) expect(VERSE_SIZES_IPAD[i]!).toBeLessThan(VERSE_SIZES_IPAD[i - 1]!);
    expect(source('client/src/wall/home/VerseCard.tsx')).toContain("size === 'ipad' ? VERSE_SIZES_IPAD");
    expect(WALL_IPAD_CARDS.verse.height).toBeGreaterThan(WALL_CARDS.verse.height);
  });

  test('memories: a portrait photo may stand 1220 px tall in the iPad viewer, inside its 1248 px view', () => {
    expect(fitPhoto(3000, 4000)).toEqual({ width: 645, height: 860 });
    expect(fitPhoto(3000, 4000, PHOTO_MAX_H_IPAD)).toEqual({ width: 915, height: 1220 });
    expect(fitPhoto(0, 0, PHOTO_MAX_H_IPAD)).toEqual({ width: 1148, height: 1220 });
    expect(PHOTO_MAX_H_IPAD).toBeLessThan(1248);
    expect(PHOTO_MAX_H_IPAD).toBeGreaterThan(PHOTO_MAX_H);
    expect(source('client/src/wall/memories/Memories.tsx')).toContain("size === 'ipad' ? PHOTO_MAX_H_IPAD : size === 'small' ? PHOTO_MAX_H_SMALL : PHOTO_MAX_H");
    expect(source('client/src/wall/memories/Memories.tsx')).toContain('fitPhoto(size?.w ?? 0, size?.h ?? 0, photoMaxH, photoMaxW)');
  });
});

describe('the iPad overlays: inside the 1440 px stage, and only under the iPad attribute', () => {
  test('every rule in wall-ipad.css is scoped to the iPad stage, and the sheet stays token-only', () => {
    for (const rule of RULES) for (const selector of rule.selectors) expect(selector.startsWith(BASE), selector).toBe(true);
    expect(IPAD_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(IPAD_CSS).not.toMatch(/transition[^;]*background/);
    for (const match of IPAD_CSS.matchAll(/font-size:\s*([\d.]+)px/g)) expect(Number(match[1])).toBeGreaterThanOrEqual(20);
  });

  test('the overlays reach the taller stage and stay off its edges', () => {
    // Memories: years, view and label card end at the dock's old foot (1400).
    for (const selector of [`${BASE} .wall-mem-years`, `${BASE} .wall-mem-view`, `${BASE} .wall-card.wall-mem-side`]) {
      expect(px(rule(selector).height, selector)).toBe(1248);
      expect(152 + 1248).toBeLessThanOrEqual(WALL_IPAD_H);
    }
    // The Daily Burrow: the paper at top 16 and bottom 16 of the stage.
    const paper = rule(`${BASE} .wall-front-paper`);
    expect(px(paper.height, 'front paper')).toBe(1408);
    expect(16 + 1408 + 16).toBe(WALL_IPAD_H);
    // The timer start sheet keeps its 878 px height and is centred: equal above and below.
    const sheet = rule(`${BASE} .wall-ts-sheet`);
    const sheetTop = px(sheet.top, 'timer sheet top');
    expect(2 * sheetTop + 878).toBe(WALL_IPAD_H);
    // The day's sheet: 20 px above the body (top 160 on the stage: bar 104 + 26 + 30), ending inside the stage.
    const month = rule(`${BASE} .wall-month-sheet`);
    expect(px(month['max-height'], 'month max-height')).toBe(1252);
    expect(rule(`${BASE} .wall-month-sheet.is-paged`).height).toBe('1252px');
    const bodyTop = 104 + 26 + 30;
    expect(bodyTop - 20 + 1252).toBeLessThanOrEqual(WALL_IPAD_H);
    // Pat's glow covers the 4:3 stage's corners: its width is at least the diagonal.
    const spin = rule(`${BASE} .wall-pat-spin`);
    expect(px(spin.width, 'pat spin width')).toBe(2560);
    expect(px(spin.height, 'pat spin height')).toBe(2560);
    expect(2560).toBeGreaterThanOrEqual(Math.hypot(WALL_IPAD_W, WALL_IPAD_H));
    expect(spin.margin).toBe('-1280px 0 0 -1280px');
  });
});
