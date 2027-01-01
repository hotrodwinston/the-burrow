/**
 * The kitchen wall's small edition: a 1024 by 600 stage drawn 1:1 for a
 * 1024 by 600 touchscreen (size.ts), with the wide 1920 by 1080 board and
 * the iPad 1920 by 1440 one unchanged. The boxes are home/places.ts's
 * WALL_SMALL_CARDS; wall-small.css draws them and this holds the two to
 * each other. Fit inside the cards is measured in a real browser, not here
 * (the live check at 1024 by 600).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  WALL_H, WALL_W,
} from '../client/src/wall/contract.ts';
import {
  WALL_IPAD_H, WALL_IPAD_W, WALL_SMALL_H, WALL_SMALL_MAX_H, WALL_SMALL_MAX_W, WALL_SMALL_W, wallSizeFor,
} from '../client/src/wall/size.ts';
import {
  DINNER_SMALL, PINNED_ACTIONS_SMALL, TODAY_BUDGET_WITH_DINNER_SMALL, WALL_SMALL_CARDS,
} from '../client/src/wall/home/places.ts';
import {
  TODAY_BUDGET_SMALL, TODAY_MORE_PX_SMALL, TODAY_NOTICE_PX_SMALL, TODAY_ROW_PX_SMALL, TODAY_ROW_PX_WITH_PEOPLE_SMALL,
} from '../client/src/wall/home/today.ts';
import { VERSE_SIZES_SMALL } from '../client/src/wall/home/fit.ts';
import { DAY_CARD_STEPS_SMALL } from '../client/src/wall/views/month.ts';
import { NAME_SIZES_SMALL } from '../client/src/wall/countdowns/countdowns.ts';
import { DISH_SIZES_SMALL } from '../client/src/wall/dinner/dinner.ts';
import { fitPhoto, PHOTO_MAX_H_SMALL, PHOTO_MAX_W_SMALL } from '../client/src/wall/memories/model.ts';
import { wallDayPages } from '../client/src/wall/views/WallDayDoor.tsx';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const SMALL_CSS = source('client/src/wall/wall-small.css').replace(/\/\*[\s\S]*?\*\//g, '');
const BASE = '.app.panel.wall[data-wall-size="small"]';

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
const RULES = rules(SMALL_CSS);
function ruleIn(all: Rule[], selector: string): Record<string, string> {
  const found = all.filter((one) => one.selectors.includes(selector));
  expect(found.length, selector).toBeGreaterThan(0);
  return Object.assign({}, ...found.map((one) => one.props)) as Record<string, string>;
}
const rule = (selector: string) => ruleIn(RULES, selector);
const px = (value: string | undefined, what: string): number => {
  expect(value, what).toMatch(/^-?\d+px$/);
  return Number.parseFloat(value!);
};

describe('the small stage: 1024 by 600, drawn 1:1', () => {
  test('the stage is 1024 by 600 and the wide and iPad stages are unchanged', () => {
    expect(WALL_SMALL_W).toBe(1024);
    expect(WALL_SMALL_H).toBe(600);
    expect([WALL_W, WALL_H]).toEqual([1920, 1080]);
    expect([WALL_IPAD_W, WALL_IPAD_H]).toEqual([1920, 1440]);
    expect(rule(BASE)!.width).toBe('1024px');
    expect(rule(BASE)!.height).toBe('600px');
  });

  test('a 1024 by 600 screen gets the small stage; TV and iPad windows keep theirs', () => {
    expect(wallSizeFor(1024, 600)).toBe('small');
    expect(wallSizeFor(1024, 560)).toBe('small'); // with the browser's bars
    expect(wallSizeFor(800, 480)).toBe('small');
    expect(wallSizeFor(1100, 640)).toBe('small');
    expect(wallSizeFor(1024, 768)).toBe('ipad'); // 4:3 still gets the iPad stage
    expect(wallSizeFor(1080, 810)).toBe('ipad');
    expect(wallSizeFor(1280, 800)).toBe('wide'); // 16:10 laptop keeps the wide board
    expect(wallSizeFor(1920, 1080)).toBe('wide');
    expect(wallSizeFor(1920, 1080, '/panel/small')).toBe('small');
    expect(wallSizeFor(1024, 600, '/panel', '?size=small')).toBe('small');
    expect(wallSizeFor(1024, 600, '/panel', '?size=ipad')).toBe('ipad');
    expect(wallSizeFor(1024, 600, '/panel', '?size=tv')).toBe('wide');
    expect(wallSizeFor(1920, 1080, '/panel', '?size=small')).toBe('small');
    expect(WALL_SMALL_MAX_W).toBeGreaterThanOrEqual(1024);
    expect(WALL_SMALL_MAX_H).toBeGreaterThanOrEqual(600);
  });

  test('the wall page scales the 1024 by 600 stage and /panel/small opens the panel', () => {
    const page = source('client/src/wall/WallPage.tsx');
    expect(page).toContain('Math.min(window.innerWidth / WALL_SMALL_W, window.innerHeight / WALL_SMALL_H)');
    expect(page).toContain('data-wall-size={size === \'wide\' ? undefined : size}');
    expect(page).toContain("import './wall-small.css';");
    expect(page.indexOf("import './wall.css';")).toBeLessThan(page.indexOf("import './wall-ipad.css';"));
    expect(page.indexOf("import './wall-ipad.css';")).toBeLessThan(page.indexOf("import './wall-small.css';"));
    expect(source('client/src/App.tsx')).toContain("path === '/panel/small'");
  });
});

describe('the small board: the cards match wall-small.css and WALL_SMALL_CARDS', () => {
  test('every card sits inside 1024 by 600 without overlapping, with the dock 64 tall and 12 above the foot', () => {
    for (const [name, box] of Object.entries(WALL_SMALL_CARDS)) {
      const css = rule(`${BASE} .wall-${name}`);
      expect(px(css.top, `${name} top`)).toBe(box.top);
      expect(px(css.height, `${name} height`)).toBe(box.height);
      expect(px(css.left, `${name} left`)).toBe(box.left);
      if (name === 'dock' || name === 'header') {
        expect(String(px(css.right, `${name} right`))).toBe(String(WALL_SMALL_W - box.left - box.width));
      } else {
        expect(px(css.width, `${name} width`)).toBe(box.width);
      }
      expect(box.left, name).toBeGreaterThanOrEqual(0);
      expect(box.top, name).toBeGreaterThanOrEqual(0);
      expect(box.left + box.width, name).toBeLessThanOrEqual(WALL_SMALL_W);
      expect(box.top + box.height, name).toBeLessThanOrEqual(WALL_SMALL_H);
    }
    expect(WALL_SMALL_CARDS.dock.height).toBe(64);
    expect(WALL_SMALL_CARDS.dock.left).toBe(16);
    expect(String(WALL_SMALL_CARDS.dock.width)).toBe(String(WALL_SMALL_W - 32));
    expect(WALL_SMALL_CARDS.dock.top + WALL_SMALL_CARDS.dock.height).toBe(WALL_SMALL_H - 12);
    const list = Object.entries(WALL_SMALL_CARDS);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [aName, a] = list[i]!;
        const [bName, b] = list[j]!;
        const apart = a.left + a.width <= b.left || b.left + b.width <= a.left || a.top + a.height <= b.top || b.top + b.height <= a.top;
        expect(apart, `${aName} and ${bName} overlap`).toBe(true);
      }
    }
  });

  test('the pinned strip and the dinner match their boxes and leave their gaps', () => {
    const card = WALL_SMALL_CARDS;
    const pinned = rule(`${BASE} .wall-home > .wall-place[data-place="pinned"]`);
    expect([px(pinned.left, 'pinned left'), px(pinned.top, 'pinned top'), px(pinned.width, 'pinned width'), px(pinned.height, 'pinned height')])
      .toEqual([PINNED_ACTIONS_SMALL.left, PINNED_ACTIONS_SMALL.top, PINNED_ACTIONS_SMALL.width, PINNED_ACTIONS_SMALL.height]);
    // The right column runs Memories button, then the verse (or the pinned strip then the verse) down to Today's foot, with 8 px gaps.
    expect(card.photo.top + card.photo.height + 8).toBe(card.verse.top);
    expect(card.verse.top + card.verse.height).toBe(card.today.top + card.today.height);
    expect(PINNED_ACTIONS_SMALL.top - (card.photo.top + 96)).toBe(8);
    const pinnedVerse = rule(`${BASE} .wall-home:has(> .wall-place[data-place="pinned"]) .wall-verse`);
    expect(px(pinnedVerse.top, 'pinned verse top')).toBe(PINNED_ACTIONS_SMALL.top + PINNED_ACTIONS_SMALL.height + 8);
    expect(px(pinnedVerse.height, 'pinned verse height')).toBe(card.today.top + card.today.height - (PINNED_ACTIONS_SMALL.top + PINNED_ACTIONS_SMALL.height + 8));
    expect([PINNED_ACTIONS_SMALL.left, PINNED_ACTIONS_SMALL.width]).toEqual([card.photo.left, card.photo.width]);

    const dinner = rule(`${BASE} .wall-home > .wall-place[data-place="dinner"]`);
    expect([px(dinner.left, 'dinner left'), px(dinner.top, 'dinner top'), px(dinner.width, 'dinner width'), px(dinner.height, 'dinner height')])
      .toEqual([DINNER_SMALL.left, DINNER_SMALL.top, DINNER_SMALL.width, DINNER_SMALL.height]);
    // Inside Today's foot: the card's bottom less its 12 px padding is the line's bottom.
    expect(DINNER_SMALL.top + DINNER_SMALL.height).toBe(card.today.top + card.today.height - 12);
    expect(DINNER_SMALL.left).toBe(card.today.left + 16);
    expect(DINNER_SMALL.left + DINNER_SMALL.width).toBe(card.today.left + card.today.width - 16);
    // With a dinner set, Today's rows end above it: the padding reaches the dinner's top on the stage's own data-places.
    const withDinner = rule(`${BASE}[data-places~="dinner"] .wall-today`);
    expect(withDinner['padding-bottom']).toBe('56px');
    expect(DINNER_SMALL.top).toBe(card.today.top + card.today.height - 56);
  });

  test('tasks: the small tasks board puts four children in one row of four, with compact rows and a 64 px tap line', () => {
    const grid = rule(`${BASE} .tasks-wall-hosted .tasks-board-grid`);
    expect(grid['grid-template-columns']).toBe('repeat(4, minmax(0, 1fr))');
    expect(grid['grid-template-rows']).toBe('minmax(0, 1fr)');
    expect(rule(`${BASE} .tasks-wall-hosted .tasks-board-row .tasks-name`)['font-size']).toBe('20px');
    expect(rule(`${BASE} .tasks-wall-hosted .tasks-tap.btn`)['min-height']).toBe('64px');
  });

  test('the home verse fits again when the pinned quick actions toggle', () => {
    const board = source('client/src/wall/home/HomeBoard.tsx');
    expect(board).toContain('const pinnedOn = pinned.length > 0 || announceText !== null;');
    expect(board).toContain('<VerseCard verse={blocks?.verse} bread={blocks?.devotions} pinned={pinnedOn} />');
    const card = source('client/src/wall/home/VerseCard.tsx');
    expect(card).toContain('pinned = false');
    expect(card).toContain("const layout = `${breadLayoutKey(bread)}${pinned ? '|pinned' : ''}`;");
  });

  test('Today: the small budget is the 176 px card less its 12 px padding and 25 px label; rows and verse keep the 20 px floor', () => {
    const small = rule(`${BASE} .wall-card`);
    const padY = Number(/^(\d+)px/.exec(small.padding!)![1]);
    expect(padY).toBe(12);
    expect(TODAY_BUDGET_SMALL).toBe(WALL_SMALL_CARDS.today.height - 2 * padY - 25);
    expect(TODAY_BUDGET_WITH_DINNER_SMALL).toBe(TODAY_BUDGET_SMALL - DINNER_SMALL.height);
    expect(TODAY_BUDGET_WITH_DINNER_SMALL).toBeGreaterThanOrEqual(TODAY_ROW_PX_SMALL.next);
    for (const value of [...Object.values(TODAY_ROW_PX_SMALL), ...Object.values(TODAY_ROW_PX_WITH_PEOPLE_SMALL), TODAY_MORE_PX_SMALL, TODAY_NOTICE_PX_SMALL]) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(WALL_SMALL_CARDS.today.height);
    }
    const code = source('client/src/wall/home/TodayCard.tsx');
    expect(code).toContain('TODAY_BUDGET_SMALL');
    expect(code).toContain('TODAY_BUDGET_WITH_DINNER_SMALL');
    expect(code).toContain('TODAY_ROW_PX_WITH_PEOPLE_SMALL');
    expect(Math.min(...VERSE_SIZES_SMALL)).toBe(20);
    expect(Math.max(...VERSE_SIZES_SMALL)).toBeLessThanOrEqual(24);
    for (let i = 1; i < VERSE_SIZES_SMALL.length; i += 1) expect(VERSE_SIZES_SMALL[i]!).toBeLessThan(VERSE_SIZES_SMALL[i - 1]!);
    expect(source('client/src/wall/home/VerseCard.tsx')).toContain('VERSE_SIZES_SMALL');
  });

  test('the small edition keeps every word at 20 px or more and every control at 64 px or more', () => {
    for (const match of SMALL_CSS.matchAll(/font-size:\s*([\d.]+)px/g)) expect(Number(match[1])).toBeGreaterThanOrEqual(20);
    // The header, the doors' bars and THE DAY's month controls keep the 64 px floor too.
    expect(rule(`${BASE} .wall-header`)['height']).toBe('64px');
    expect(rule(`${BASE} .wall-header > .wall-place[data-place="timer"]`)['height']).toBe('64px');
    expect(rule(`${BASE} .wall-ts-button`)['height']).toBe('64px');
    expect(rule(`${BASE} .wall-view-bar`)['height']).toBe('64px');
    expect(rule(`${BASE} .wall-home-btn`)['min-height']).toBe('64px');
    expect(rule(`${BASE} .wall-page-btn`)['min-height']).toBe('64px');
    expect(rule(`${BASE} .wall-month-step`)['min-height']).toBe('64px');
    expect(rule(`${BASE} .wall-pane-more`)['height']).toBe('64px');
    expect(rule(`${BASE} .wall-ts-close`)['min-height']).toBe('64px');
    expect(rule(`${BASE} .wall-ts-name`)['height']).toBe('72px');
    expect(rule(`${BASE} .wall-mem-year`)['height']).toBe('72px');
    expect(rule(`${BASE} .wall-month-close`)['height']).toBe('64px');
  });
});

describe('the small edition: doors, sheets and viewers keep their fit', () => {
  test('the day sheet and countdown use small type steps that never go under 20 px', () => {
    expect(DAY_CARD_STEPS_SMALL.map((step) => step.columns)).toEqual([1, 1, 2, 2, 3]);
    for (const step of DAY_CARD_STEPS_SMALL) expect(step.title).toBeGreaterThanOrEqual(20);
    expect(Math.min(...DAY_CARD_STEPS_SMALL.map((step) => step.title))).toBe(20);
    expect(Math.min(...NAME_SIZES_SMALL)).toBe(20);
    expect(Math.min(...DISH_SIZES_SMALL)).toBe(20);
    expect(source('client/src/wall/views/WallMonth.tsx')).toContain('DAY_CARD_STEPS_SMALL');
    expect(source('client/src/wall/views/WallMonth.tsx')).toContain('probeSheet(at, steps)');
    expect(source('client/src/wall/countdowns/CountdownLine.tsx')).toContain('NAME_SIZES_SMALL');
    expect(source('client/src/wall/dinner/DinnerLine.tsx')).toContain('DISH_SIZES_SMALL');
  });

  test('THE DAY leaves the 1920-px Week page off the small bar, keeping Today and Month', () => {
    expect(wallDayPages(false).map((one) => one.id)).toEqual(['today', 'month']);
    expect(wallDayPages(true).map((one) => one.id)).toEqual(['today', 'week', 'month']);
    expect(source('client/src/wall/views/WallDayDoor.tsx')).toContain('wallDayPages(!small)');
  });

  test('memories: a small photo fits its 562 by 504 view, and the viewer reads the small bounds', () => {
    expect(PHOTO_MAX_W_SMALL).toBeLessThanOrEqual(562 - 128);
    expect(PHOTO_MAX_H_SMALL).toBeLessThanOrEqual(504);
    expect(fitPhoto(0, 0, PHOTO_MAX_H_SMALL, PHOTO_MAX_W_SMALL)).toEqual({ width: PHOTO_MAX_W_SMALL, height: PHOTO_MAX_H_SMALL });
    expect(fitPhoto(3000, 4000, PHOTO_MAX_H_SMALL, PHOTO_MAX_W_SMALL)).toEqual({ width: 285, height: 380 });
    expect(fitPhoto(3000, 2000, PHOTO_MAX_H_SMALL, PHOTO_MAX_W_SMALL)).toEqual({ width: 420, height: 280 });
    const code = source('client/src/wall/memories/Memories.tsx');
    expect(code).toContain("size === 'small' ? PHOTO_MAX_H_SMALL : PHOTO_MAX_H");
    expect(code).toContain('photoMaxW={size === \'small\' ? PHOTO_MAX_W_SMALL : PHOTO_MAX_W}');
  });

  test('every rule in wall-small.css is scoped to the small stage, and the sheet stays token-only', () => {
    for (const rule of RULES) for (const selector of rule.selectors) expect(selector.startsWith(BASE), selector).toBe(true);
    expect(SMALL_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(SMALL_CSS).not.toMatch(/transition[^;]*background/);
    expect(SMALL_CSS).not.toMatch(/@import/);
  });
});
