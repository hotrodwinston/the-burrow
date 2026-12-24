/**
 * Built-in US federal holidays, overlaid on every calendar view.
 *
 * Holidays are not stored and do not need a Google calendar. Each one is an
 * all-day event on its observed date (the day off for a Monday–Friday week:
 * Saturday moves to Friday, Sunday moves to Monday). A calendar event already
 * naming the same holiday on that day wins, so subscribing to a holiday
 * calendar does not print it twice.
 */

import type { CalendarEvent } from './types.ts';
import { shiftDay } from './time.ts';

/** The 11 US federal holidays, in the order every surface lists them. */
export const HOLIDAY_CATALOG = [
  { slug: 'new-years', title: "New Year's Day" },
  { slug: 'mlk', title: 'Martin Luther King Jr. Day' },
  { slug: 'presidents', title: "Presidents' Day" },
  { slug: 'memorial', title: 'Memorial Day' },
  { slug: 'juneteenth', title: 'Juneteenth' },
  { slug: 'independence', title: 'Independence Day' },
  { slug: 'labor', title: 'Labor Day' },
  { slug: 'columbus', title: 'Columbus Day' },
  { slug: 'veterans', title: 'Veterans Day' },
  { slug: 'thanksgiving', title: 'Thanksgiving Day' },
  { slug: 'christmas', title: 'Christmas Day' },
] as const;

export type HolidaySlug = (typeof HOLIDAY_CATALOG)[number]['slug'];
export const HOLIDAY_SLUGS: readonly HolidaySlug[] = HOLIDAY_CATALOG.map((holiday) => holiday.slug);

type Holiday = {
  slug: HolidaySlug;
  title: string;
  date: string;
};

function ymd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function weekday(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
}

/** The nth `wanted` weekday (0 = Sunday) of a month, e.g. the third Monday of January. */
function nthWeekday(year: number, month: number, wanted: number, n: number): string {
  const first = weekday(year, month, 1);
  const day = 1 + ((wanted - first + 7) % 7) + (n - 1) * 7;
  return ymd(year, month, day);
}

/** The last `wanted` weekday (0 = Sunday) of a month, e.g. the last Monday of May. */
function lastWeekday(year: number, month: number, wanted: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
  const last = weekday(year, month, lastDay);
  const day = lastDay - ((last - wanted + 7) % 7);
  return ymd(year, month, day);
}

/** The day a fixed-date holiday is observed: Saturday to Friday, Sunday to Monday. */
function observed(day: string): string {
  const dow = new Date(Date.parse(`${day}T12:00:00Z`)).getUTCDay();
  if (dow === 6) return shiftDay(day, -1);
  if (dow === 0) return shiftDay(day, 1);
  return day;
}

function fixed(year: number, month: number, day: number, slug: HolidaySlug, title: string): Holiday {
  const actual = ymd(year, month, day);
  const date = observed(actual);
  return { slug, title: date === actual ? title : `${title} (observed)`, date };
}

/** The 11 US federal holidays for one year, on the days they are observed. */
export function holidaysForYear(year: number): Holiday[] {
  return [
    fixed(year, 1, 1, 'new-years', "New Year's Day"),
    { slug: 'mlk', title: 'Martin Luther King Jr. Day', date: nthWeekday(year, 1, 1, 3) },
    { slug: 'presidents', title: "Presidents' Day", date: nthWeekday(year, 2, 1, 3) },
    { slug: 'memorial', title: 'Memorial Day', date: lastWeekday(year, 5, 1) },
    fixed(year, 6, 19, 'juneteenth', 'Juneteenth'),
    fixed(year, 7, 4, 'independence', 'Independence Day'),
    { slug: 'labor', title: 'Labor Day', date: nthWeekday(year, 9, 1, 1) },
    { slug: 'columbus', title: 'Columbus Day', date: nthWeekday(year, 10, 1, 2) },
    fixed(year, 11, 11, 'veterans', 'Veterans Day'),
    { slug: 'thanksgiving', title: 'Thanksgiving Day', date: nthWeekday(year, 11, 4, 4) },
    fixed(year, 12, 25, 'christmas', 'Christmas Day'),
  ];
}

/** One holiday's all-day event. */
function holidayEvent(holiday: Holiday): CalendarEvent {
  return {
    id: `holiday:us:${holiday.slug}:${holiday.date}`,
    feed: 'family',
    title: holiday.title,
    location: null,
    all_day: true,
    start: null,
    end: null,
    start_date: holiday.date,
    end_date: shiftDay(holiday.date, 1),
    days: [holiday.date],
    start_label: null,
    end_label: null,
  };
}

/** Every built-in holiday touching `from` to `to`, inclusive; `enabled` limits which show. */
export function holidayEvents(
  from: string,
  to: string,
  enabled?: ReadonlySet<HolidaySlug>,
): CalendarEvent[] {
  if (from > to) return [];
  const firstYear = Number(from.slice(0, 4));
  const lastYear = Math.min(9999, Number(to.slice(0, 4)) + 1);
  const out: CalendarEvent[] = [];
  for (let year = firstYear; year <= lastYear; year += 1) {
    for (const holiday of holidaysForYear(year)) {
      if (holiday.date < from || holiday.date > to) continue;
      if (enabled && !enabled.has(holiday.slug)) continue;
      out.push(holidayEvent(holiday));
    }
  }
  return out;
}

/** Same holiday under another spelling: "Thanksgiving" and "Thanksgiving Day" are one. */
function holidayKey(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/\(observed\)/g, ' ')
    .replace(/\bday\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Add the built-in holidays to a list of calendar events, skipping any holiday
 * the calendar already names on that day. Callers sort the merged list.
 */
export function overlayHolidays(
  events: readonly CalendarEvent[],
  from: string,
  to: string,
  enabled?: ReadonlySet<HolidaySlug>,
): CalendarEvent[] {
  if (from > to) return [...events];
  const taken = new Set<string>();
  for (const event of events) {
    for (const day of event.days) taken.add(`${day}|${holidayKey(event.title)}`);
  }
  const extra = holidayEvents(from, to, enabled).filter(
    (event) => !taken.has(`${event.days[0]}|${holidayKey(event.title)}`),
  );
  return extra.length > 0 ? [...events, ...extra] : [...events];
}
