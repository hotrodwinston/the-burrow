import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed, CalendarRange } from '../client/src/api.ts';
import { CalendarDayBody } from '../client/src/screens/CalendarToday.tsx';
import { buildMonth, type WallCalendarMonth } from '../client/src/wall/views/month.ts';
import { buildWeek, type WallCalendarWeek } from '../client/src/wall/views/week/week.ts';
import { WallMonth } from '../client/src/wall/views/WallMonth.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { holidaysForYear, holidayEvents, overlayHolidays } from '../server/modules/calendar/holidays.ts';
import { dayView, rangeView } from '../server/modules/calendar/view.ts';
import { wallMonth } from '../server/modules/calendar/wall.ts';
import { wallWeek } from '../server/modules/calendar/week.ts';
import { seedUsers, userId } from '../server/seed.ts';

const tmp = mkdtempSync(join(tmpdir(), 'burrow-holidays-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

function sessionCookie(app: ReturnType<typeof createApp>, name: string): string {
  const raw = `${rid('holiday-sess')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'holiday-test');
  return `${COOKIE}=${raw}`;
}

const FAMILY = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'family:existing',
  feed: 'family',
  title: 'Existing',
  location: null,
  all_day: true,
  start: null,
  end: null,
  start_date: '2026-11-26',
  end_date: '2026-11-27',
  days: ['2026-11-26'],
  start_label: null,
  end_label: null,
  ...over,
});

describe('US federal holidays', () => {
  test('2026 has the 11 federal holidays on their observed weekdays', () => {
    expect(holidaysForYear(2026)).toEqual([
      { slug: 'new-years', title: "New Year's Day", date: '2026-01-01' },
      { slug: 'mlk', title: 'Martin Luther King Jr. Day', date: '2026-01-19' },
      { slug: 'presidents', title: "Presidents' Day", date: '2026-02-16' },
      { slug: 'memorial', title: 'Memorial Day', date: '2026-05-25' },
      { slug: 'juneteenth', title: 'Juneteenth', date: '2026-06-19' },
      { slug: 'independence', title: 'Independence Day (observed)', date: '2026-07-03' },
      { slug: 'labor', title: 'Labor Day', date: '2026-09-07' },
      { slug: 'columbus', title: 'Columbus Day', date: '2026-10-12' },
      { slug: 'veterans', title: 'Veterans Day', date: '2026-11-11' },
      { slug: 'thanksgiving', title: 'Thanksgiving Day', date: '2026-11-26' },
      { slug: 'christmas', title: 'Christmas Day', date: '2026-12-25' },
    ]);
  });

  test('a weekend fixed holiday moves to Friday or Monday, even across a year', () => {
    const newYears = holidaysForYear(2028).find((h) => h.slug === 'new-years')!;
    expect(newYears).toEqual({
      slug: 'new-years',
      title: "New Year's Day (observed)",
      date: '2027-12-31',
    });
    const independence = holidaysForYear(2027).find((h) => h.slug === 'independence')!;
    expect(independence).toEqual({ slug: 'independence', title: 'Independence Day (observed)', date: '2027-07-05' });
    const christmas = holidaysForYear(2027).find((h) => h.slug === 'christmas')!;
    expect(christmas).toEqual({ slug: 'christmas', title: 'Christmas Day (observed)', date: '2027-12-24' });
    expect(holidayEvents('2027-12-31', '2027-12-31').map((e) => [e.title, e.start_date, e.end_date]))
      .toEqual([["New Year's Day (observed)", '2027-12-31', '2028-01-01']]);
  });

  test('holiday events are all-day family events with stable ids', () => {
    const november = holidayEvents('2026-11-01', '2026-11-30');
    expect(november.map((e) => [e.id, e.title, e.start_date, e.feed, e.all_day])).toEqual([
      ['holiday:us:veterans:2026-11-11', 'Veterans Day', '2026-11-11', 'family', true],
      ['holiday:us:thanksgiving:2026-11-26', 'Thanksgiving Day', '2026-11-26', 'family', true],
    ]);
    expect(november[0]!.days).toEqual(['2026-11-11']);
    expect(november[0]!.end_date).toBe('2026-11-12');
    expect(november[0]!.start).toBeNull();
    expect(november[0]!.location).toBeNull();
  });

  test('a holiday already on the calendar is not printed twice', () => {
    const existing = [
      FAMILY({ title: 'Thanksgiving' }),
      FAMILY({ id: 'family:xmas', title: 'Christmas', days: ['2026-12-25'], start_date: '2026-12-25', end_date: '2026-12-26' }),
      FAMILY({ id: 'family:dinner', title: 'Thanksgiving dinner', days: ['2026-11-26'] }),
    ];
    const merged = overlayHolidays(existing, '2026-01-01', '2026-12-31');
    expect(merged.map((e) => e.title).filter((t) => t === 'Thanksgiving Day')).toEqual([]);
    expect(merged.map((e) => e.title).filter((t) => t === 'Christmas Day')).toEqual([]);
    expect(merged.filter((e) => e.title === 'Thanksgiving dinner')).toHaveLength(1);
    expect(merged.filter((e) => e.title === 'Veterans Day')).toHaveLength(1);
    expect(merged.filter((e) => e.title === 'Independence Day (observed)')).toHaveLength(1);
    expect(overlayHolidays([existing[0]!], '2026-11-26', '2026-11-26')).toHaveLength(1);
  });

  test('range and day views include holidays, and the day view includes a holiday alone', () => {
    const db = openDb(join(tmp, 'views.sqlite'), allMigrations());
    try {
      seedUsers(db);
      const range = rangeView(db, '2026-12-24', '2026-12-26', Date.parse('2026-12-24T18:00:00Z'), null);
      expect(range.events.map((e) => e.title)).toEqual(['Christmas Day']);
      const day = dayView(db, '2026-12-25', Date.parse('2026-12-25T18:00:00Z'), null);
      expect(day.events.map((e) => [e.title, e.id, e.feed])).toEqual([
        ['Christmas Day', 'holiday:us:christmas:2026-12-25', 'family'],
      ]);
    } finally {
      db.close();
    }
  });

  test('the phone range route returns a holiday even with no calendar connected', async () => {
    const app = createApp(join(tmp, 'route.sqlite'));
    seedUsers(app.db);
    try {
      const cookie = sessionCookie(app, 'Alex');
      const res = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/events?from=2026-12-24&to=2026-12-26', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as CalendarRange;
      expect(body.feeds.map((f) => f.state)).toEqual(['not_connected', 'not_connected']);
      expect(body.events.map((e) => e.title)).toEqual(['Christmas Day']);
    } finally {
      app.db.close();
    }
  });

  test('the wall month and week show a holiday when no calendar is connected', () => {
    const app = createApp(join(tmp, 'wall.sqlite'));
    seedUsers(app.db);
    try {
      const at = Date.parse('2026-12-24T18:00:00Z');
      const month = wallMonth(app.db, '2026-12', at);
      expect(month.feeds.map((f) => f.state)).toEqual(['not_connected', 'not_connected']);
      expect(month.events.map((e) => e.title)).toEqual(['Christmas Day', "New Year's Day"]);
      const monthData = month as unknown as WallCalendarMonth;
      const monthModel = buildMonth({ cursor: { year: 2026, month: 11 }, data: monthData, kept: monthData.kept, now: at, failed: false });
      expect(monthModel.blind).toBeNull();
      expect(monthModel.weeks.flatMap((w) => w.bars.map((b) => b.title))).toContain('Christmas Day');
      const monthHtml = renderToStaticMarkup(
        createElement(WallMonth, { model: monthModel, data: monthData, kept: monthData.kept, failed: false, now: at, visible: false }),
      );
      expect(monthHtml).toContain('Christmas Day');
      expect(monthHtml).not.toContain('<b>The calendar is not connected yet</b>');

      const week = wallWeek(app.db, '2026-12-20', at);
      expect(week.feeds.map((f) => f.state)).toEqual(['not_connected', 'not_connected']);
      expect(week.events.map((e) => e.title)).toEqual(['Christmas Day']);
      const weekData = week as unknown as WallCalendarWeek;
      const weekModel = buildWeek({ from: '2026-12-20', data: weekData, now: at, failed: false, person: null, people: [] });
      expect(weekModel.cover).toBeNull();
      expect(weekModel.bars.map((b) => b.title)).toContain('Christmas Day');
    } finally {
      app.db.close();
    }
  });

  test('the Today body shows a holiday under the quiet not-connected line', () => {
    const feeds: CalendarFeed[] = [
      { id: 'family', label: 'Family', person: null, state: 'not_connected', account_email: null, last_synced_at: null, last_error: null, stale: true },
      { id: 'work', label: 'Work', person: null, state: 'not_connected', account_email: null, last_synced_at: null, last_error: null, stale: true },
    ];
    const view: CalendarDayView = {
      date: '2026-12-25',
      events: [FAMILY({
        id: 'holiday:us:christmas:2026-12-25',
        title: 'Christmas Day',
        days: ['2026-12-25'],
        start_date: '2026-12-25',
        end_date: '2026-12-26',
      })],
      feeds,
      pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: 'Not sure about Dad — not connected' },
      synced_at: null,
      stale: true,
    };
    const html = renderToStaticMarkup(
      createElement(CalendarDayBody, { view, surface: 'card', now: new Date('2026-12-25T18:00:00.000Z') }),
    );
    expect(html).toContain('Christmas Day');
    expect(html).toContain('The Calendar isn&#x27;t connected yet');
    expect(html).not.toContain('Nothing on the calendar today');
  });
});
