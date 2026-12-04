import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { panelHealth } from '../server/health.ts';
import { openDb } from '../server/db.ts';
import { WallHealthChip } from '../client/src/wall/home/health.tsx';

const ENV_KEYS = [
  'BURROW_DEMO_MODE',
  'BURROW_OPENHAB_URL',
  'BURROW_OPENHAB_TOKEN',
  'BURROW_HASS_URL',
  'BURROW_HASS_TOKEN',
  'BURROW_HA_URL',
  'BURROW_HA_TOKEN',
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_IMMICH_URL',
  'BURROW_IMMICH_KEY',
  'BURROW_MUSIC_ASSISTANT_URL',
];

const saved = new Map<string, string | undefined>();
for (const key of ENV_KEYS) saved.set(key, process.env[key]);

function env(values: Record<string, string>): void {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const chip = (health?: { mode: 'live' | 'demo' | 'off'; note?: string }) =>
  renderToStaticMarkup(createElement(WallHealthChip, { health, what: 'calendar' }));

describe('the wall knows whether its data is live, sample, or missing', () => {
  test('demo mode with nothing configured says sample data on every card', () => {
    env({ BURROW_DEMO_MODE: 'on' });
    const health = panelHealth(openDb(':memory:'));
    expect(health).toEqual({
      home: { mode: 'demo', note: 'sample data' },
      calendar: { mode: 'demo', note: 'sample data' },
      photos: { mode: 'demo', note: 'sample data' },
      music: { mode: 'demo', note: 'sample data' },
    });
  });

  test('demo off with nothing configured says not connected, and never pretends', () => {
    env({ BURROW_DEMO_MODE: 'off' });
    const health = panelHealth(openDb(':memory:'));
    expect(health.home.mode).toBe('off');
    expect(health.calendar.mode).toBe('off');
    expect(health.photos.mode).toBe('off');
    expect(health.music.mode).toBe('off');
  });

  test('a configured house and calendar read as live', () => {
    env({
      BURROW_DEMO_MODE: 'off',
      BURROW_OPENHAB_URL: 'http://openhab.local:8080',
      BURROW_CAL_FAMILY_REFRESH_TOKEN: 'refresh',
    });
    const health = panelHealth(openDb(':memory:'));
    expect(health.home).toEqual({ mode: 'live' });
    expect(health.calendar).toEqual({ mode: 'live' });
    expect(health.photos.mode).toBe('off');
    expect(health.music.mode).toBe('off');
  });

  test('no secret or base URL ever reaches the panel', () => {
    env({
      BURROW_DEMO_MODE: 'off',
      BURROW_OPENHAB_URL: 'http://openhab.local:8080',
      BURROW_OPENHAB_TOKEN: 's3cret-token',
      BURROW_IMMICH_URL: 'http://immich.local:2283',
      BURROW_IMMICH_KEY: 'immich-key',
    });
    const shown = JSON.stringify(panelHealth(openDb(':memory:')));
    expect(shown).not.toContain('s3cret-token');
    expect(shown).not.toContain('immich-key');
    expect(shown).not.toContain('openhab.local');
    expect(shown).not.toContain('immich.local');
  });
});

describe('the chip says only what the data is', () => {
  test('live data draws no chip at all', () => {
    expect(chip({ mode: 'live' })).toBe('');
    expect(chip(undefined)).toBe('');
  });

  test('sample data is named as sample data', () => {
    const html = chip({ mode: 'demo', note: 'sample data' });
    expect(html).toContain('demo data');
    expect(html).toContain('data-wall-health="demo"');
  });

  test('a missing provider names itself', () => {
    const html = chip({ mode: 'off', note: 'the calendar is not connected' });
    expect(html).toContain('calendar not connected');
    expect(html).toContain('data-wall-health="off"');
  });
});
