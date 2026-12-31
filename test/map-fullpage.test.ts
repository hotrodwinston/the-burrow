import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readMapFloor,
  writeMapFloor,
  createMapUnfoldGate,
} from '../client/src/screens/map-house.ts';

const source = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

describe('full page map', () => {
  test('floor preference survives switching and storage access failures', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
    expect(readMapFloor(storage)).toBe(1);
    writeMapFloor(storage, 2);
    expect(readMapFloor(storage)).toBe(2);
    writeMapFloor(storage, 3);
    expect(readMapFloor(storage)).toBe(3);
    expect(readMapFloor(storage, 5)).toBe(3);
    const throwing = {
      getItem: (): string => { throw new Error('denied'); },
      setItem: (): void => { throw new Error('denied'); },
    };
    expect(readMapFloor(throwing)).toBe(1);
    expect(readMapFloor(throwing, 4)).toBe(4);
    expect(() => writeMapFloor(throwing, 2)).not.toThrow();
  });

  test('unfold is claimed only once and reduced motion skips it', () => {
    const gate = createMapUnfoldGate();
    expect(gate.claim(true)).toBe(false);
    expect(gate.claim(false)).toBe(false);
    const normal = createMapUnfoldGate();
    expect(normal.claim(false)).toBe(true);
    expect(normal.claim(false)).toBe(false);
  });

  test('unfold overlay stays through panel events, then unmounts at its own animation end', () => {
    const gate = createMapUnfoldGate();
    expect(gate.claim(false)).toBe(true);
    expect(gate.finish('map-unfold-panel', false)).toBe(true);
    expect(gate.finish('map-unfold-clear', false)).toBe(true);
    expect(gate.finish('map-unfold-clear', true)).toBe(false);
    expect(gate.claim(false)).toBe(false);
  });

  test('all floor surfaces use the room grid, and live content is never inside fold panels', () => {
    const map = source('client/src/screens/Map.tsx');
    const panel = source('client/src/screens/PanelMap.tsx');
    const rooms = source('client/src/screens/MapRooms.tsx');
    expect(map).toContain('map-room-grid');
    expect(panel).toContain('map-panel-mini-rooms');
    expect(rooms).toContain('Rooms & floors');
    expect(map).not.toContain('KeeperMap');
    expect(map).not.toContain('houseCanvasStyle(');
    expect(map).not.toContain('className="map-plan-canvas"');
    expect(map).toContain('className="map-unfold"');
    expect(map.indexOf('className="map-unfold"')).toBeGreaterThan(map.indexOf('className="map-floors"'));
    expect(map).not.toMatch(/map-seal|map-oath|press.and.hold/i);
  });

  test('the sheet escapes shell padding and the fold is short, passive, and motion-aware', () => {
    const css = source('client/src/app.css');
    const screen = css.match(/^\.map-screen\s*\{([^}]*)\}/m)?.[1];
    expect(screen).toBeDefined();
    expect(screen).toContain('min-height: 100dvh');
    expect(screen).toContain('background-color: var(--bg)');
    expect(screen).toContain('color: var(--ink)');
    expect(screen).not.toMatch(/border-radius|box-shadow|border:/);
    expect(css).toMatch(/\.main:has\(> \.map-screen\)\s*\{\s*padding:\s*0;/);
    expect(css).toMatch(/\.map-unfold\s*\{[^}]*pointer-events:\s*none;[^}]*\.9s/s);
    expect(css).toMatch(/\.map-unfold\s*\{[^}]*overflow:\s*clip;/s);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.map-unfold/s);
  });

  test('one selected floor fills the sheet at every width and switches gently', () => {
    const css = source('client/src/app.css');
    const map = source('client/src/screens/Map.tsx');
    expect(css).toMatch(/^\.map-floors\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/m);
    expect(css).not.toMatch(/^\.map-floors\s*\{[^}]*repeat\(2,/m);
    expect(css).toMatch(/^\.map-floor-switch\s*\{[^}]*display:\s*flex/m);
    expect(css).toMatch(/^\.map-floor-slot\[data-selected='false'\]\s*\{[^}]*display:\s*none/m);
    expect(css).toMatch(/^\.map-floor-slot\[data-switching='true'\]\s*\{[^}]*\.3s/m);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.map-floor-slot\[data-switching='true'\]\s*\{\s*animation:\s*none/);
    expect(map).toContain('data-switching={');
    expect(map).toContain('writeMapFloor(window.localStorage, floor)');
    expect(map).toContain('state.floors.map((floor, index)');
    expect(source('client/src/screens/PanelMap.tsx')).toContain('<MapPresentation');
  });

  test('the sticky switch has a plain surface and no unintended scroll ancestor', () => {
    const css = source('client/src/app.css');
    const declaration = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const block = css.match(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'm'))?.[1];
      expect(block).toBeDefined();
      return block ?? '';
    };
    expect(declaration('.map-floor-switch')).toMatch(/position:\s*sticky;[^}]*top:\s*0;/);
    expect(declaration('.map-floor-switch')).toMatch(/background(?:-color)?:\s*var\(--surface\)/);
    expect(declaration('.app')).toContain('overflow-x: clip');
    for (const ancestor of ['.map-screen', '.map-parchment']) {
      expect(declaration(ancestor)).not.toMatch(/overflow(?:-[xy])?:\s*(?:auto|scroll|hidden)/);
    }
    expect(declaration('.map-panel-full')).toContain('overflow-y: auto');
  });

  test('the room grid sits on a plain surface: no parchment, no painted plan', () => {
    const css = source('client/src/app.css');
    const screen = css.match(/^\.map-screen\s*\{([^}]*)\}/m)?.[1] ?? '';
    expect(screen).toContain('background-color: var(--bg)');
    expect(screen).not.toContain('parchment');
    expect(screen).not.toMatch(/background-image:\s*url\(/);
    expect(css).toMatch(/^\.map-screen::before\s*\{\s*content:\s*none;\s*\}/m);
  });

  test('above the phone breakpoint the masthead is compact; the phone masthead is untouched', () => {
    const css = source('client/src/app.css').split("/* ---------------- the Marauder's Map ---------------- */")[1] ?? '';
    const blocks = (header: string) => {
      const found: string[] = [];
      for (let at = css.indexOf(header); at >= 0; at = css.indexOf(header, at + 1)) {
        let depth = 0;
        for (let i = css.indexOf('{', at); i < css.length; i++) {
          if (css[i] === '{') depth++;
          else if (css[i] === '}' && --depth === 0) { found.push(css.slice(at, i + 1)); break; }
        }
      }
      return found;
    };
    const desktop = blocks('@media (min-width: 981px)').join('\n');
    expect(desktop).toMatch(/\.map-subtitle\s*\{[^}]*display:\s*none/);
    expect(desktop).toMatch(/\.map-presents br\s*\{[^}]*display:\s*none/);
    expect(desktop).toMatch(/\.map-presents\s*\{[^}]*font-size:\s*11px/);
    expect(desktop).toMatch(/\.map-masthead h1\s*\{[^}]*font-size:/);
    expect(desktop).toMatch(/\.map-floor-switch\s*\{[^}]*min-height:\s*44px/);
    expect(desktop).toMatch(/\.map-floor h2\s*\{[^}]*margin:/);
    const rule = (selector: string) => css.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';
    expect(rule('.map-masthead h1')).toContain('font-size: clamp(28px, 4vw, 46px)');
    expect(rule('.map-subtitle')).toContain('font-size: 15px');
    expect(rule('.map-subtitle')).not.toMatch(/(^|[;\s])display\s*:/);
    expect(rule('.map-presents')).toContain('font-size: 12px');
    expect(rule('.map-floor-switch')).toContain('min-height: 56px');
    for (const phone of [...blocks('@media (max-width: 980px)'), ...blocks('@media (max-width: 520px)')])
      expect(phone).not.toMatch(/\.map-subtitle\s*\{[^}]*display:\s*none/);
    const small = blocks('@media (max-width: 520px)').join('\n');
    expect(small).toMatch(/\.map-masthead h1\s*\{\s*font-size:\s*clamp\(23px, 6\.5vw, 27px\);\s*\}/);
    expect(small).toMatch(/\.map-subtitle\s*\{\s*font-size:\s*12px;\s*line-height:\s*1\.25;\s*\}/);
  });

  test('phone masthead saves height and clears the owl badge', () => {
    const css = source('client/src/app.css').split("/* ---------------- the Marauder's Map ---------------- */")[1] ?? '';
    expect(css.length).toBeGreaterThan(2_000);
    const phone = css.match(/@media \(max-width: 520px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(phone).toMatch(/\.map-masthead\s*\{[^}]*padding-right:/);
    expect(phone).toMatch(/\.map-masthead h1\s*\{[^}]*font-size:/);
    expect(phone).toMatch(/\.map-presents\s*\{[^}]*font-size:/);
  });
});
