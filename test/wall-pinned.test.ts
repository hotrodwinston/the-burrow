import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PINNED_ACTIONS, WALL_CARDS } from '../client/src/wall/home/places.ts';
import {
  PINNED_MAX,
  PinnedActions,
  castPinned,
  pinnedSpells,
} from '../client/src/wall/home/pinned.tsx';
import type { MapSpell } from '../client/src/api.ts';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = source('client/src/wall/home/pinned.css');
const wallCss = source('client/src/wall/wall.css');

const spell = (id: number, entity: string, name: string, sort = id): MapSpell => ({
  id,
  entity_id: entity,
  display_name: name,
  glyph: '☾',
  sort,
  cast_by: 'all',
  zone: null,
});

describe('the pinned row takes only what the wall can cast', () => {
  test('no spells, no row', () => {
    expect(pinnedSpells(undefined)).toEqual([]);
    expect(pinnedSpells(null)).toEqual([]);
    expect(pinnedSpells([])).toEqual([]);
    expect(renderToStaticMarkup(createElement(PinnedActions, { spells: [] }))).toBe('');
  });

  test('scenes, scripts and automations are castable; a light is not a spell', () => {
    const cast = pinnedSpells([
      spell(1, 'scene.goodnight', 'Goodnight'),
      spell(2, 'light.kitchen', 'Kitchen light'),
      spell(3, 'script.all_off', 'All off'),
      spell(4, 'automation.evening', 'Evening'),
    ]);
    expect(cast.map((entry) => entry.spell.entity_id)).toEqual([
      'scene.goodnight',
      'script.all_off',
      'automation.evening',
    ]);
    expect(cast.map((entry) => entry.verb)).toEqual([
      'scene.turn_on',
      'script.turn_on',
      'automation.trigger',
    ]);
  });

  test('the house order is kept, and only the first four are pinned', () => {
    const many = Array.from({ length: 7 }, (_, i) => spell(i + 1, `scene.s${i + 1}`, `Scene ${i + 1}`));
    const cast = pinnedSpells(many);
    expect(cast).toHaveLength(PINNED_MAX);
    expect(cast.map((entry) => entry.spell.display_name)).toEqual(['Scene 1', 'Scene 2', 'Scene 3', 'Scene 4']);
  });
});

describe('the pinned row draws four finger-sized buttons', () => {
  const spells = [
    spell(1, 'scene.goodnight', 'Goodnight'),
    spell(2, 'scene.morning', 'Good morning'),
    spell(3, 'script.all_off', 'All lights off'),
    spell(4, 'script.dinner', 'Dinner ready'),
  ];

  test('one button per castable spell, with its name and the house route', () => {
    const html = renderToStaticMarkup(createElement(PinnedActions, { spells }));
    expect(html.match(/data-wall-pinned="/g)).toHaveLength(4);
    for (const entry of spells) expect(html).toContain(`data-wall-pinned="${entry.entity_id}"`);
    expect(html).toContain('Goodnight');
    expect(html).toContain('Dinner ready');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Quick actions"');
  });

  test('a spell outside the four does not appear', () => {
    const five = [...spells, spell(5, 'scene.fifth', 'Fifth scene')];
    const html = renderToStaticMarkup(createElement(PinnedActions, { spells: five }));
    expect(html).not.toContain('Fifth scene');
  });
});

describe('the row can also say dinner is ready', () => {
  const spells = [
    spell(1, 'scene.goodnight', 'Goodnight'),
    spell(2, 'scene.morning', 'Good morning'),
    spell(3, 'script.all_off', 'All lights off'),
    spell(4, 'script.dinner', 'Dinner ready'),
  ];

  test('a configured house reserves one of the four slots for the announcement', () => {
    const html = renderToStaticMarkup(createElement(PinnedActions, { spells, announceText: 'Dinner is ready: Soup' }));
    expect(html.match(/data-wall-pinned="/g)).toHaveLength(3);
    expect(html).toContain('data-wall-announce="dinner"');
    expect(html).toContain('Say dinner');
    expect(html).toContain('data-wall-pinned-count="4"');
    expect(html).not.toContain('Dinner ready');
  });

  test('it still says dinner when the house has no scenes left to pin', () => {
    const html = renderToStaticMarkup(createElement(PinnedActions, { spells: [], announceText: 'Dinner is ready: Soup' }));
    expect(html).toContain('data-wall-announce="dinner"');
    expect(html.match(/data-wall-pinned="/g)).toBeNull();
  });

  test('without a sentence the row stays scenes only', () => {
    const html = renderToStaticMarkup(createElement(PinnedActions, { spells }));
    expect(html).not.toContain('data-wall-announce');
  });
});

describe('a cast says plainly what happened', () => {
  test('the house taking it is success', async () => {
    const calls: [string, string][] = [];
    const outcome = await castPinned(spell(1, 'scene.goodnight', 'Goodnight'), 'scene.turn_on', async (entity, verb) => {
      calls.push([entity, verb]);
      return { ok: true };
    });
    expect(outcome).toEqual({ ok: true });
    expect(calls).toEqual([['scene.goodnight', 'scene.turn_on']]);
  });

  test('a refusal keeps the house word and never throws', async () => {
    const outcome = await castPinned(spell(1, 'scene.goodnight', 'Goodnight'), 'scene.turn_on', async () => {
      throw new Error('the house did not take that');
    });
    expect(outcome).toEqual({ ok: false, said: 'the house did not take that' });
  });
});

describe('the strip has its own box and moves nothing else', () => {
  test('the strip is the place the board takes', () => {
    expect(PINNED_ACTIONS).toEqual({ left: 1340, top: 828, width: 536, height: 64 });
    expect(css).toContain(`left: ${PINNED_ACTIONS.left}px; top: ${PINNED_ACTIONS.top}px;`);
    expect(css).toContain(`width: ${PINNED_ACTIONS.width}px; height: ${PINNED_ACTIONS.height}px;`);
    expect(css).toMatch(/\.wall-home > \.wall-place\[data-place="pinned"\]/);
  });

  test('the photo fills the right column, and gives up exactly the room the strip takes', () => {
    // Without the strip, the photo runs down to the bottom of Today and This week (892).
    expect(WALL_CARDS.photo.height).toBe(740);
    expect(wallCss).toMatch(/\.wall-photo \{[^}]*height: 740px/);
    expect(WALL_CARDS.photo.top + WALL_CARDS.photo.height).toBe(892);
    // With the strip, the photo ends 12 px above it, and the strip lines up with the left cards' foot.
    expect(css).toMatch(/\.wall-home:has\(> \.wall-place\[data-place="pinned"\]\) \.wall-photo \{[^}]*height: 664px/);
    expect(PINNED_ACTIONS.top - (WALL_CARDS.photo.top + 664)).toBe(12);
    expect(PINNED_ACTIONS.top + PINNED_ACTIONS.height).toBe(WALL_CARDS.verse.top + WALL_CARDS.verse.height);
  });

  test('tokens only, no transitioned colour, and a 64 px target with 20 px words', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).toMatch(/\.wall-pinned-action \{[^}]*height: 64px/);
    expect(css).toMatch(/\.wall-pinned-action \{[^}]*font-size: 20px/);
  });

  test('the board actually draws the row', () => {
    const board = source('client/src/wall/home/HomeBoard.tsx');
    expect(board).toContain('PinnedActions');
    expect(board).toContain('data-place="pinned"');
  });
});
