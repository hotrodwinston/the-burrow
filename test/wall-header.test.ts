/**
 * The wall's header (run ISA burrow-wall-command-center, F1: ISC-27, ISC-92):
 * the house's own date and time whatever zone the device is in, and a plain
 * line when the Burrow has not answered for five minutes.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { houseClock, houseLostLine, HOUSE_TZ, LOST_AFTER_MS, CLOCK_TICK_MS } from '../client/src/wall/home/header.ts';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import { HomeBoard } from '../client/src/wall/home/HomeBoard.tsx';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { createPanelReader } from '../client/src/wall/home/reader.ts';
import { stampHouseName } from '../server/app.ts';

describe('wall header · clock', () => {
  test('the clock and the date are the house\'s, America/Chicago, whatever zone the device is in', () => {
    expect(HOUSE_TZ).toBe('America/Chicago');
    // 20:34 UTC is 2:34 PM in Pine Ridge in November (CST, UTC-6).
    expect(houseClock(new Date('2026-11-21T20:34:10Z'))).toEqual({ time: '2:34', half: 'PM', date: 'Saturday 21 November' });
    // Just past midnight UTC is still Saturday evening at the house.
    expect(houseClock(new Date('2026-11-22T01:05:00Z'))).toEqual({ time: '7:05', half: 'PM', date: 'Saturday 21 November' });
    // Summer time: 13:00 UTC is 8 AM CDT.
    expect(houseClock(new Date('2026-07-04T13:00:00Z')).time).toBe('8:00');
  });

  test('the clock is read again often enough to be never more than 60 seconds behind', () => {
    expect(CLOCK_TICK_MS).toBeLessThanOrEqual(15_000);
    const html = renderToStaticMarkup(createElement(WallHeader, { now: new Date('2026-11-21T20:34:10Z'), lost: null }));
    expect(html).toContain('data-wall-card="header"');
    expect(html).toContain('The Burrow');
    expect(html).toContain('2:34');
    expect(html).toContain('Saturday 21 November');
  });

  test('the header shows the house name set in the admin section', () => {
    const now = new Date('2026-11-21T20:34:10Z');
    const custom = renderToStaticMarkup(createElement(WallHeader, { now, lost: null, houseName: 'The Oak House' }));
    expect(custom).toContain('The Oak House');
    expect(custom).not.toContain('The Burrow');
    const blank = renderToStaticMarkup(createElement(WallHeader, { now, lost: null, houseName: '   ' }));
    expect(blank).toContain('The Burrow');
    const board = renderToStaticMarkup(createElement(HomeBoard, {
      panel: { branding: { houseName: 'The Oak House', dailyTitle: 'The Daily Oak', coinName: 'Oak Koin' }, blocks: {} } as unknown as WallPanel,
      now, lost: null, onDoor: () => {}, onRing: () => {}, pat: null,
    }));
    expect(board).toContain('The Oak House');
    expect(board).not.toContain('The Burrow');
  });
});

describe('served page title and home-screen name', () => {
  test('the served page title and home-screen name carry the saved house name, escaped', () => {
    const html = '<html><head><meta name="apple-mobile-web-app-title" content="The Burrow" /><title>The Burrow</title></head></html>';
    const named = stampHouseName(html, '  The Oak & <House>  ');
    expect(named).toContain('<title>The Oak &amp; &lt;House&gt;</title>');
    expect(named).toContain('content="The Oak &amp; &lt;House&gt;"');
    const blank = stampHouseName(html, '   ');
    expect(blank).toContain('<title>The Burrow</title>');
    expect(blank).toContain('content="The Burrow"');
  });
});

describe('wall header · lost', () => {
  test('five minutes with no answer: a line in words, which clears on the next good read', async () => {
    expect(LOST_AFTER_MS).toBe(5 * 60_000);
    const opened = Date.parse('2026-11-21T20:00:00Z');
    let clock = opened;
    let failing = false;
    const reader = createPanelReader({
      load: async () => { if (failing) throw new Error('offline'); return { today: '2026-11-21T20:00:00Z', blocks: {} } as never; },
      apply: () => {},
      now: () => clock,
    });
    await reader.read();
    expect(houseLostLine(reader.heardAt(), opened, clock)).toBeNull();
    failing = true;
    for (let minute = 1; minute <= 4; minute++) {
      clock += 60_000;
      await reader.read();
      expect(houseLostLine(reader.heardAt(), opened, clock), `minute ${minute}`).toBeNull();
    }
    clock += 60_000;
    await reader.read();
    expect(houseLostLine(reader.heardAt(), opened, clock)).toBe('Lost the house · last heard 2:00 PM');
    const html = renderToStaticMarkup(createElement(WallHeader, { now: new Date(clock), lost: houseLostLine(reader.heardAt(), opened, clock) }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Lost the house · last heard 2:00 PM');
    failing = false;
    clock += 60_000;
    await reader.read();
    expect(houseLostLine(reader.heardAt(), opened, clock)).toBeNull();
  });
});
