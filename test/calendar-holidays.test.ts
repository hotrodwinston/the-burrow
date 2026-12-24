import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed, CalendarRange } from '../client/src/api.ts';
import { CalendarDayBody } from '../client/src/screens/CalendarToday.tsx';
import { CalendarKeeperView, HolidaysSection } from '../client/src/screens/CalendarKeeper.tsx';
import { buildMonth, type WallCalendarMonth } from '../client/src/wall/views/month.ts';
import { buildWeek, type WallCalendarWeek } from '../client/src/wall/views/week/week.ts';
import { WallMonth } from '../client/src/wall/views/WallMonth.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { holidaysForYear, holidayEvents, overlayHolidays } from '../server/modules/calendar/holidays.ts';
import {
  enabledHolidays,
  holidaySettingsView,
  saveHolidaySettings,
} from '../server/modules/calendar/holiday-settings.ts';
import { dayView, rangeView } from '../server/modules/calendar/view.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { peopleInDb } from '../server/lib/restore.ts';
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

  test('only the enabled holidays are overlaid, and none is overlaid when all are off', () => {
    const onlyChristmas = new Set(['christmas' as const]);
    expect(holidayEvents('2026-01-01', '2026-12-31', onlyChristmas).map((e) => e.title))
      .toEqual(['Christmas Day']);
    expect(overlayHolidays([], '2026-11-01', '2026-11-30', onlyChristmas)).toEqual([]);
    expect(overlayHolidays([], '2026-11-01', '2026-11-30', new Set())).toEqual([]);
    expect(holidayEvents('2026-11-01', '2026-11-30', new Set())).toEqual([]);
  });

  test('the Keeper chooses the holidays and every view follows the choice', async () => {
    const app = createApp(join(tmp, 'holiday-route.sqlite'));
    seedUsers(app.db);
    try {
      const alex = sessionCookie(app, 'Alex');
      const nora = sessionCookie(app, 'Nora');
      const post = (cookie: string, body: unknown) => app.fetch(
        new Request('http://burrow.local/api/m/calendar/holidays', {
          method: 'POST',
          headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      const initial = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/holidays', { headers: { host: 'burrow.local', cookie: alex } }),
      ).then((res) => res.json());
      expect(initial.holidays).toHaveLength(11);
      expect(initial.holidays.every((holiday: { enabled: boolean }) => holiday.enabled)).toBe(true);

      expect((await app.fetch(new Request('http://burrow.local/api/m/calendar/holidays', { headers: { host: 'burrow.local', cookie: nora } }))).status).toBe(403);
      expect((await post(nora, { enabled: [] })).status).toBe(403);
      expect((await post(alex, { enabled: ['not-a-holiday'] })).status).toBe(400);
      expect((await post(alex, { enabled: ['christmas', 'christmas'] })).status).toBe(400);

      const saved = await post(alex, { enabled: ['christmas'] });
      expect(saved.status).toBe(200);
      expect((await saved.json()).holidays.filter((holiday: { enabled: boolean }) => holiday.enabled).map((holiday: { slug: string }) => holiday.slug)).toEqual(['christmas']);
      const audit = app.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action = 'calendar.holidays.save'").all();
      expect(audit).toHaveLength(1);

      const range = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/events?from=2026-11-20&to=2026-12-31', { headers: { host: 'burrow.local', cookie: alex } }),
      ).then((res) => res.json()) as CalendarRange;
      expect(range.events.map((event) => event.title)).toEqual(['Christmas Day']);

      const at = Date.parse('2026-12-24T18:00:00Z');
      expect(wallMonth(app.db, '2026-12', at).events.map((event) => event.title)).toEqual(['Christmas Day']);
      expect(dayView(app.db, '2026-11-26', at, null).events).toEqual([]);

      expect((await post(alex, { enabled: [] })).status).toBe(200);
      expect(wallMonth(app.db, '2026-12', at).events).toEqual([]);
      expect(dayView(app.db, '2026-12-25', at, null).events).toEqual([]);
    } finally {
      app.db.close();
    }
  });

  test('the Keeper desk renders the holiday checkboxes; the master is off when none are on', () => {
    const enabled = saveHolidaySettings(openDb(join(tmp, 'holiday-ui.sqlite'), allMigrations()), { enabled: ['christmas'] });
    const html = renderToStaticMarkup(createElement(HolidaysSection, {
      settings: enabled,
      busy: false,
      notice: 'Holiday choices saved.',
      onSave: () => undefined,
    }));
    expect(html).toContain('data-cal-holidays="true"');
    expect(html).toContain('data-cal-holiday="all"');
    expect(html.match(/data-cal-holiday="/g) ?? []).toHaveLength(12);
    expect(html).toContain('Martin Luther King Jr. Day');
    expect(html).toContain('data-cal-holiday="christmas"');
    expect(html).toContain('Holiday choices saved.');
    const none = renderToStaticMarkup(createElement(HolidaysSection, {
      settings: { holidays: enabled.holidays.map((holiday) => ({ ...holiday, enabled: false })) },
      busy: false,
      notice: null,
      onSave: () => undefined,
    }));
    expect(none).not.toContain('checked=""');
    expect(none).toMatch(/disabled=""[^>]*data-cal-holiday="christmas"|data-cal-holiday="christmas"[^>]*disabled=""/);
    const keeper = renderToStaticMarkup(createElement(CalendarKeeperView, {
      state: {
        feeds: [
          { id: 'family', label: 'Family', person: null, state: 'not_connected', account_email: null, last_synced_at: null, last_error: null, stale: true },
          { id: 'work', label: 'Work', person: null, state: 'not_connected', account_email: null, last_synced_at: null, last_error: null, stale: true },
        ],
        now: '2026-11-05T15:00:00.000Z',
        tz: 'America/Chicago',
        synced_at: null,
        stale: true,
        stale_after_ms: 7_200_000,
      },
      now: new Date('2026-11-05T15:00:00.000Z'),
      pending: null,
      notice: null,
      onAction: () => undefined,
      holidays: holidaySettingsView(openDb(join(tmp, 'holiday-ui-2.sqlite'), allMigrations())),
      onHolidays: () => undefined,
    }));
    expect(keeper).toContain('data-cal-holidays="true"');
  });

  test('a changed holiday choice exports to calendar/holidays.json and restores; the default writes no file', () => {
    const live = openDb(join(tmp, 'holiday-export-live.sqlite'), allMigrations());
    seedUsers(live);
    expect(calendar.exportContent(live)!.filter(({ path }) => path === 'calendar/holidays.json')).toEqual([]);
    saveHolidaySettings(live, { enabled: ['christmas', 'thanksgiving'] });
    const files = calendar.exportContent(live)!.filter(({ path }) => path.startsWith('calendar/holidays'));
    expect(files.map(({ path }) => path)).toEqual(['calendar/holidays.json']);
    expect(JSON.parse(files[0]!.content!)).toEqual({ version: 1, enabled: ['thanksgiving', 'christmas'] });

    const restored = openDb(join(tmp, 'holiday-export-restored.sqlite'), allMigrations());
    seedUsers(restored);
    calendar.restore!(restored, files, peopleInDb(restored), new TextNormalization());
    expect(enabledHolidays(restored)).toEqual(['thanksgiving', 'christmas']);
    const before = holidaySettingsView(restored);
    expect(before.holidays.filter((holiday) => holiday.enabled).map((holiday) => holiday.slug))
      .toEqual(['thanksgiving', 'christmas']);

    expect(() => calendar.restore!(restored, [{ path: 'calendar/holidays.json', content: JSON.stringify({ version: 1, enabled: ['bad'] }) }], peopleInDb(restored), new TextNormalization()))
      .toThrow(/unknown holiday/);
    expect(() => calendar.restore!(restored, [{ path: 'calendar/holidays.json', content: JSON.stringify({ version: 1, enabled: [], extra: true }) }], peopleInDb(restored), new TextNormalization()))
      .toThrow(/exactly version, enabled/);
    live.close();
    restored.close();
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
