import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WallSettings } from '../client/src/screens/wall-settings/WallSettings.tsx';
import { WALL_SETTINGS_SECTIONS } from '../client/src/screens/wall-settings/sections.ts';
import { setCoinName } from '../client/src/coin-name.ts';

const source = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

describe("the kitchen wall hub", () => {
  test('each section is a real button, not a link', () => {
    const html = renderToStaticMarkup(createElement(WallSettings, {
      me: { id: 'u-hal', role: 'admin' } as never,
      page: 'hub',
      go: () => undefined,
    }));
    const on = WALL_SETTINGS_SECTIONS.filter((section) => section.ready);
    expect(html).toContain('<h1>The kitchen wall</h1>');
    expect(html).not.toContain('<a ');
    expect(html.match(/<button type="button" class="wall-hub-button"/g)).toHaveLength(on.length);
    for (const section of on) {
      expect(html).toContain(`data-wall-setting="${section.id}"`);
    }
    expect(html).toContain('Faces');
    expect(html).toContain('Countdowns');
    expect(html).toContain('Give or take Coin');
  });

  test('the two coin buttons wear the coin name saved on the settings page', () => {
    try {
      setCoinName('Acorns');
      const html = renderToStaticMarkup(createElement(WallSettings, {
        me: { id: 'u-hal', role: 'admin' } as never,
        page: 'hub',
        go: () => undefined,
      }));
      expect(html).toContain('>Give or take Acorns<');
      expect(html).toContain('>Who earns Acorns<');
      expect(html).not.toContain('Give or take Coin');
    } finally {
      setCoinName(undefined);
    }
  });

  test('saving the settings page reads the session again so the new coin name shows without a reload', () => {
    const app = source('client/src/App.tsx');
    expect(app).toContain("if (detail?.path === '/api/admin/integrations') void loadSession();");
    expect(app).toContain('window.addEventListener(WRITE_EVENT, onWrite)');
    expect(app).toContain('window.removeEventListener(WRITE_EVENT, onWrite)');
    expect(app).toContain('setCoinName(s.branding?.coinName)');
  });

  test('a button opens its section through the app router', () => {
    const hub = source('client/src/screens/wall-settings/WallSettings.tsx');
    expect(hub).toContain('onClick={() => go(`${WALL_SETTINGS_PATH}/${section.id}`)}');
    expect(hub).toContain("import './wall-settings.css'");
    const css = source('client/src/screens/wall-settings/wall-settings.css');
    expect(css).toContain('.wall-hub-button');
    expect(css).toContain('min-height: 72px');
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
