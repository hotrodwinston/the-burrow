/**
 * THE CALENDAR — a read-only mirror of two Google calendars.
 *
 * Machine id `calendar`, family name "The Calendar". Two feeds: `family` (the
 * shared house calendar) and `work` (Alex's business primary, bound to one
 * person, whom the family calls Dad). Work titles are shown as they are — the
 * decision was that a redacted 'Busy' block is less useful to a family than the
 * truth, and the pill is the only place the distinction matters.
 *
 * THE SHAPE OF THIS MODULE, against the house rule that shared content carries
 * per-person interaction: the mirror has NO per-person interaction. Its two
 * feeds only read (`google.ts`), and both mirror tables are named in
 * `NOT_IN_THE_EXPORT` — the mirror is transient by construction, and a durable
 * copy of Alex's work day committed to a git repository nightly would be a
 * genuine harm rather than a durability win.
 *
 * The one write, on Alex's decision of 2026-11-22 (run ISA
 * wall-kit F7): the kitchen wall adds events to the FAMILY
 * calendar through a third key on a wall-only Google account, and only
 * `write/writer.ts` sends it. Which events the wall added is kept by id alone
 * (`wall-events.ts`), the only durable calendar rows, and the only export file
 * besides the countdowns'. The work calendar is never written to.
 *
 * THE SEAMS (run ISA wall-kit, foundation A-R1). Countdowns
 * (`countdowns.ts`), the week (`week.ts`) and the wall's own adds
 * (`wall-events.ts`, `write/`) are lane stubs, each off until its lane sets
 * `READY` (`server/lib/lane-seams.ts`). Off, they add no migration, route,
 * panel field, wall route or export file, and everything above holds as
 * written. The mirror tables stay out of the export whatever the lanes do: the
 * only calendar files an export may ever hold are the ones those lanes name.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import { actorPerson } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { laneFiles, laneList, unclaimedFiles, withLaneFields } from '../../lib/lane-seams.ts';
import type { TextNormalization } from '../../lib/text.ts';
import type { BurrowModule, Ctx, ExportFile, RestorePeople, ViewCtx } from '../../module.ts';
import * as countdowns from './countdowns.ts';
import * as holidaySettings from './holiday-settings.ts';
import * as wallEvents from './wall-events.ts';
import * as wallWrite from './write/index.ts';
import { ensureFeeds, feedRow, icalUrlFor, seedFeeds, viewFeed } from './feeds.ts';
import { GoogleError, fetchIcal } from './google.ts';
import { ICAL_URL_HELP, PUBLIC_ICAL_URL_HELP, googleIcalUrl, icalEvents, publicIcalUrl } from './ical.ts';
import {
  addPublicFeedRow,
  nextExtraFeedId,
  publicFeedRow,
  publicFeedRows,
  removePublicFeedRow,
} from './public-feeds.ts';
import { WINDOW_BACK_DAYS, WINDOW_FORWARD_DAYS, restartCalendar, startCalendar, syncFeed, syncWindow } from './sync.ts';
import { dayOf, daySpan, tz } from './time.ts';
import { EXTRA_FEED_IDS, FEED_IDS, isExtraFeedId, type CalendarFeed, type CalendarFeedId } from './types.ts';
import {
  MAX_RANGE_DAYS,
  dayView,
  rangeView,
  sortEvents,
  stateView,
  toEvent,
  todayView,
  validDay,
} from './view.ts';
import { calendarPanelApi } from './wall.ts';
import { demoCalendarEventRecords, isCalendarDemo } from '../../demo/index.ts';
import type { CalendarEvent } from './types.ts';

export { STALE_AFTER_MS } from './feeds.ts';
export { MAX_RANGE_DAYS } from './view.ts';

function feedIdOf(value: string | undefined): CalendarFeedId {
  if (isExtraFeedId(value ?? '')) return value as CalendarFeedId;
  const id = FEED_IDS.find((feed) => feed === value);
  if (!id) throw notFound('no such calendar feed');
  return id;
}

const MAX_CALENDAR_NAME = 60;

function calendarName(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('Give the calendar a name.');
  const label = raw.trim().replace(/\s+/g, ' ');
  if (label === '') throw badRequest('Give the calendar a name.');
  if (label.length > MAX_CALENDAR_NAME) {
    throw badRequest(`Keep the calendar name to ${MAX_CALENDAR_NAME} characters or fewer.`);
  }
  return label;
}

/** Add one public-link calendar, up to six, and wake the mirroring lane for it. */
async function addFeed(ctx: Ctx) {
  const input = await ctx.body<unknown>();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say what calendar to add');
  }
  const { label: rawLabel, url: rawUrl } = input as { label?: unknown; url?: unknown };
  const label = calendarName(rawLabel);
  const url = publicIcalUrl(typeof rawUrl === 'string' ? rawUrl : null);
  if (!url) throw badRequest(PUBLIC_ICAL_URL_HELP);
  if (publicFeedRows(ctx.db).some((row) => row.url === url)) {
    throw badRequest('That calendar is already added.');
  }
  const id = nextExtraFeedId(ctx.db);
  if (!id) {
    throw badRequest(`You can add up to ${EXTRA_FEED_IDS.length} calendars. Remove one first.`);
  }
  const at = nowMs();
  ctx.db.transaction(() => {
    addPublicFeedRow(ctx.db, { id, label, url }, at);
    audit(ctx.db, ctx.actor, 'calendar.feed.add', id, { label });
  }).immediate();
  seedFeeds(ctx.db, at);
  restartCalendar(ctx.db);
  return feedView(ctx.db, id, nowMs());
}

/**
 * Test a public iCal link before it takes a slot: one fetch and count, nothing
 * saved, and no link in the answer or an audit row.
 */
async function testPublicFeed(ctx: Ctx) {
  const input = await ctx.body<unknown>();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('Give the public iCal link to test.');
  }
  const { url: rawUrl } = input as { url?: unknown };
  const url = publicIcalUrl(typeof rawUrl === 'string' ? rawUrl : null);
  if (!url) throw badRequest(PUBLIC_ICAL_URL_HELP);
  const at = nowMs();
  try {
    const text = await fetchIcal(url);
    const count = icalEvents(text, syncWindow(at)).length;
    audit(ctx.db, ctx.actor, 'calendar.feed.test', 'public', { outcome: 'ok', events: count });
    return {
      ok: true,
      events: count,
      message:
        count === 0
          ? `The link works. No events fall in the last ${WINDOW_BACK_DAYS} or next ${WINDOW_FORWARD_DAYS} days.`
          : `The link works. ${count} event${count === 1 ? '' : 's'} in the last ${WINDOW_BACK_DAYS} and next ${WINDOW_FORWARD_DAYS} days.`,
    };
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    audit(ctx.db, ctx.actor, 'calendar.feed.test', 'public', { outcome: 'failed' });
    return { ok: false, events: 0, message: error.message };
  }
}

/**
 * Rename an added calendar, or replace its public link. A new link clears the
 * old mirror and starts fresh; a rename keeps the events and the slot.
 */
async function editFeed(ctx: Ctx) {
  const raw = ctx.params.id ?? '';
  if (FEED_IDS.some((id) => id === raw)) {
    throw badRequest('The built-in calendars are changed in the environment.');
  }
  if (!isExtraFeedId(raw)) throw notFound('no such calendar');
  const link = publicFeedRow(ctx.db, raw);
  if (!link) throw notFound('no such calendar');
  const input = await ctx.body<unknown>();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say what to change');
  }
  const { label: rawLabel, url: rawUrl } = input as { label?: unknown; url?: unknown };
  const label = rawLabel === undefined ? link.label : calendarName(rawLabel);
  if (rawUrl !== undefined && rawUrl !== null && typeof rawUrl !== 'string') {
    throw badRequest('the link must be text');
  }
  let nextUrl = link.url;
  if (typeof rawUrl === 'string' && rawUrl.trim() !== '') {
    const url = publicIcalUrl(rawUrl);
    if (!url) throw badRequest(PUBLIC_ICAL_URL_HELP);
    if (url !== link.url) {
      if (publicFeedRows(ctx.db).some((row) => row.id !== raw && row.url === url)) {
        throw badRequest('That calendar is already added.');
      }
      nextUrl = url;
    }
  }
  const urlChanged = nextUrl !== link.url;
  const at = nowMs();
  const stamp = new Date(at).toISOString();
  ctx.db.transaction(() => {
    ctx.db
      .query('UPDATE calendar_public_feeds SET label = ?, url = ? WHERE id = ?')
      .run(label, nextUrl, raw);
    if (urlChanged) {
      ctx.db.query('DELETE FROM calendar_events WHERE feed_id = ?').run(raw);
      ctx.db
        .query(
          `UPDATE calendar_feeds
              SET state = 'not_connected', last_error = NULL, note = NULL, last_synced_at = NULL,
                  paused_at = NULL, attempts = 0, next_attempt_at = NULL, updated_at = ?
            WHERE id = ?`,
        )
        .run(stamp, raw);
    }
    audit(ctx.db, ctx.actor, 'calendar.feed.edit', raw, { label, link_changed: urlChanged });
  }).immediate();
  seedFeeds(ctx.db, at);
  if (urlChanged) restartCalendar(ctx.db);
  return feedView(ctx.db, raw, nowMs());
}

/** Remove one added calendar and its mirrored events; the built-in two stay. */
function removeFeed(ctx: Ctx) {
  const raw = ctx.params.id ?? '';
  if (FEED_IDS.some((id) => id === raw)) {
    throw badRequest('Remove the saved link or pause this calendar instead.');
  }
  if (!isExtraFeedId(raw)) throw notFound('no such calendar');
  const link = publicFeedRow(ctx.db, raw);
  if (!link) throw notFound('no such calendar');
  ctx.db.transaction(() => {
    ctx.db.query('DELETE FROM calendar_events WHERE feed_id = ?').run(raw);
    ctx.db.query('DELETE FROM calendar_feeds WHERE id = ?').run(raw);
    removePublicFeedRow(ctx.db, raw);
    audit(ctx.db, ctx.actor, 'calendar.feed.remove', raw, { label: link.label });
  }).immediate();
  restartCalendar(ctx.db);
  return { ok: true, id: raw };
}

/** The moment a request is answered. One read, so a handler cannot disagree with itself. */
function nowMs(): number {
  return Date.now();
}

async function saveHolidays(ctx: Ctx) {
  const input = await ctx.body<unknown>();
  const before = holidaySettings.enabledHolidays(ctx.db);
  const saved = holidaySettings.saveHolidaySettings(ctx.db, input);
  const enabled = saved.holidays.filter((holiday) => holiday.enabled).map((holiday) => holiday.slug);
  audit(ctx.db, ctx.actor, 'calendar.holidays.save', 'holidays', { enabled, changed: before.join(',') !== enabled.join(',') });
  return saved;
}

function feedView(db: DB, id: CalendarFeedId, at: number): CalendarFeed {
  const row = feedRow(db, id);
  if (!row) throw notFound('no such calendar feed');
  return viewFeed(db, row, at);
}

function mergeDemoEvents<T extends { events: CalendarEvent[] }>(
  db: DB,
  view: T,
  from: string,
  to: string,
  at = Date.now(),
): T {
  if (!isCalendarDemo(db)) return view;
  const zone = tz();
  const existingIds = new Set(view.events.map((e) => e.id));
  const demoEvents = demoCalendarEventRecords(at, zone)
    .map((row) => toEvent(row, zone))
    .filter((event) => !existingIds.has(event.id) && event.days.some((d) => d >= from && d <= to));
  if (demoEvents.length === 0) return view;
  return { ...view, events: sortEvents([...view.events, ...demoEvents]) };
}

function rangeHandler(ctx: Ctx) {
  const at = nowMs();
  const from = validDay(ctx.url.searchParams.get('from') ?? undefined, 'from');
  const to = validDay(ctx.url.searchParams.get('to') ?? undefined, 'to');
  if (to < from) throw badRequest('from must not be after to');
  const span = daySpan(from, to);
  if (span > MAX_RANGE_DAYS) {
    throw badRequest(`that is ${span} days; ask for ${MAX_RANGE_DAYS} or fewer`);
  }
  return mergeDemoEvents(ctx.db, rangeView(ctx.db, from, to, at, actorPerson(ctx.actor)), from, to, at);
}

/**
 * Pause is not a soft switch: it CLEARS the feed's events.
 *
 * A paused feed that kept showing yesterday's mirror would be the stale-pill
 * failure with no pill to warn about it, so pausing empties the mirror and
 * every surface honestly reports that it does not know.
 */
function pauseFeed(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.params.id);
  ensureFeeds(ctx.db, at);
  const stamp = new Date(at).toISOString();
  ctx.db.transaction(() => {
    ctx.db.query('DELETE FROM calendar_events WHERE feed_id = ?').run(id);
    ctx.db.query(
      `UPDATE calendar_feeds
          SET state = 'paused', paused_at = ?, last_synced_at = NULL,
              attempts = 0, next_attempt_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(stamp, stamp, id);
    audit(ctx.db, ctx.actor, 'calendar.feed.pause', id, { feed: id });
  }).immediate();
  return feedView(ctx.db, id, at);
}

async function resumeFeed(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.params.id);
  ensureFeeds(ctx.db, at);
  const stamp = new Date(at).toISOString();
  ctx.db.transaction(() => {
    ctx.db.query(
      `UPDATE calendar_feeds
          SET state = 'not_connected', paused_at = NULL, last_error = NULL,
              attempts = 0, next_attempt_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(stamp, id);
    audit(ctx.db, ctx.actor, 'calendar.feed.resume', id, { feed: id });
  }).immediate();
  await syncFeed(ctx.db, id, at);
  return feedView(ctx.db, id, nowMs());
}

async function syncNow(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.params.id);
  ensureFeeds(ctx.db, at);
  audit(ctx.db, ctx.actor, 'calendar.feed.sync', id, { feed: id });
  // A paused feed is not woken by a sync — pause is the Keeper's word, and
  // `syncFeed` says so rather than quietly overriding it.
  await syncFeed(ctx.db, id, at);
  return feedView(ctx.db, id, nowMs());
}

/**
 * Test a pasted Google iCal link, or the saved one when no text is sent. It
 * writes no settings and echoes no link: the answer is a count and a sentence,
 * and one audit row names only the feed and the outcome.
 */
async function testIcal(ctx: Ctx) {
  const input = await ctx.body<unknown>();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say which feed and link to test');
  }
  const { feed: rawFeed, url: rawUrl } = input as { feed?: unknown; url?: unknown };
  const feed = FEED_IDS.find((id) => id === rawFeed);
  if (!feed) throw badRequest('feed must be family or work');
  if (rawUrl !== undefined && typeof rawUrl !== 'string') throw badRequest('the link must be text');
  const typed = typeof rawUrl === 'string' && rawUrl.trim() !== '';
  const candidate = typed ? googleIcalUrl(rawUrl) : icalUrlFor(feed);
  if (!candidate) {
    throw badRequest(typed ? ICAL_URL_HELP : 'No iCal link is saved for that feed yet.');
  }
  const at = nowMs();
  const source = typed ? 'typed' : 'saved';
  try {
    const text = await fetchIcal(candidate);
    const events = icalEvents(text, syncWindow(at));
    audit(ctx.db, ctx.actor, 'calendar.ical.test', feed, {
      feed,
      source,
      outcome: 'ok',
      events: events.length,
    });
    const count = events.length;
    return {
      ok: true,
      feed,
      events: count,
      message:
        count === 0
          ? `The link works. No events fall in the last ${WINDOW_BACK_DAYS} or next ${WINDOW_FORWARD_DAYS} days.`
          : `The link works. ${count} event${count === 1 ? '' : 's'} in the last ${WINDOW_BACK_DAYS} and next ${WINDOW_FORWARD_DAYS} days.`,
    };
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    audit(ctx.db, ctx.actor, 'calendar.ical.test', feed, { feed, source, outcome: 'failed' });
    return { ok: false, feed, events: 0, message: error.message };
  }
}

/**
 * Home widget and wall panel are THE SAME BUILDER as `/today`.
 *
 * Three callers, one function: the panel in the kitchen cannot drift from the
 * phone in a pocket, because there is no second implementation to drift.
 */
function todayFor(ctx: ViewCtx) {
  const at = ctx.today.getTime();
  const day = dayOf(at, tz());
  return mergeDemoEvents(ctx.db, dayView(ctx.db, day, at, ctx.userId), day, day, at);
}

/**
 * The wall panel: the same day as the widget and `/today`, plus the fields
 * only the kitchen wall reads. Each is a lane's, and with every lane off the
 * panel is `todayFor` to the byte.
 */
function panelFor(ctx: ViewCtx) {
  return withLaneFields(todayFor(ctx), [
    ['countdowns', countdowns, () => countdowns.panelCountdowns(ctx)],
    ['adds', wallWrite, () => wallWrite.panelAdds(ctx)],
    ['voice_add', wallWrite, () => wallWrite.panelVoiceAdd(ctx)],
  ]);
}

/**
 * The mirror is never written: it is Google's, and Google still has it. The
 * only files are the lanes' own (the wall's events by id, the countdowns), and
 * a house with none of those rows writes none, so no `calendar/` folder.
 */
function exportCalendar(db: DB, text?: TextNormalization): ExportFile[] {
  return [
    ...(wallEvents.READY ? wallEvents.exportWallEvents(db, text) : []),
    ...(countdowns.READY ? countdowns.exportCountdowns(db, text) : []),
    ...holidaySettings.exportHolidaySettings(db),
  ];
}

/**
 * The calendar's one restore: each lane reads exactly the files it names,
 * inside one transaction, and a file no lane names is refused.
 */
function restoreCalendar(db: DB, files: readonly ExportFile[], people: RestorePeople, text: TextNormalization): void {
  const events = laneFiles(files, wallEvents, wallEvents.FILES);
  const counts = laneFiles(files, countdowns, countdowns.FILES);
  const holidays = laneFiles(files, { READY: true }, holidaySettings.FILES);
  const unknown = unclaimedFiles(files, [events, counts, holidays]);
  if (unknown.length) throw new Error(`calendar export holds files no reader knows: ${unknown.map(({ path }) => path).join(', ')}`);
  db.transaction(() => {
    if (wallEvents.READY) wallEvents.restoreWallEvents(db, events, people, text);
    if (countdowns.READY) countdowns.restoreCountdowns(db, counts, people, text);
    holidaySettings.restoreHolidaySettings(db, holidays);
  })();
}

export const calendar: BurrowModule = {
  id: 'calendar',
  title: 'The Calendar',
  nav: { label: 'The Calendar', glyph: '🗓', href: '/calendar', order: 18 },
  migrations: [
    {
      name: 'calendar/001_schema.sql',
      sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8'),
    },
    ...laneList(wallEvents, wallEvents.MIGRATIONS),
    ...laneList(countdowns, countdowns.MIGRATIONS),
    {
      name: 'calendar/004_holidays.sql',
      sql: readFileSync(join(import.meta.dir, '004_holidays.sql'), 'utf8'),
    },
    {
      name: 'calendar/005_public_feeds.sql',
      sql: readFileSync(join(import.meta.dir, '005_public_feeds.sql'), 'utf8'),
    },
    {
      name: 'calendar/006_feed_note.sql',
      sql: readFileSync(join(import.meta.dir, '006_feed_note.sql'), 'utf8'),
    },
  ],
  routes: [
    { method: 'GET', path: '/state', scope: 'calendar:read', handler: (ctx) => stateView(ctx.db, nowMs(), { viewerId: actorPerson(ctx.actor) }) },
    { method: 'GET', path: '/events', scope: 'calendar:read', handler: rangeHandler },
    { method: 'GET', path: '/today', scope: 'calendar:read', handler: (ctx) => {
      const at = nowMs();
      const day = dayOf(at, tz());
      return mergeDemoEvents(ctx.db, todayView(ctx.db, at, actorPerson(ctx.actor)), day, day, at);
    } },
    {
      method: 'GET',
      path: '/keeper',
      scope: 'calendar:read',
      admin: true,
      handler: (ctx) => stateView(ctx.db, nowMs(), { keeper: true }),
    },
    { method: 'POST', path: '/feeds', scope: 'calendar:write', admin: true, handler: addFeed },
    { method: 'POST', path: '/feeds/test', scope: 'calendar:write', admin: true, handler: testPublicFeed },
    { method: 'POST', path: '/feeds/:id/edit', scope: 'calendar:write', admin: true, handler: editFeed },
    { method: 'POST', path: '/feeds/:id/pause', scope: 'calendar:write', admin: true, handler: pauseFeed },
    { method: 'POST', path: '/feeds/:id/resume', scope: 'calendar:write', admin: true, handler: resumeFeed },
    { method: 'POST', path: '/feeds/:id/sync', scope: 'calendar:write', admin: true, handler: syncNow },
    { method: 'POST', path: '/feeds/:id/remove', scope: 'calendar:write', admin: true, handler: removeFeed },
    { method: 'POST', path: '/ical/test', scope: 'calendar:write', admin: true, handler: testIcal },
    { method: 'GET', path: '/holidays', scope: 'calendar:read', admin: true, handler: (ctx) => holidaySettings.holidaySettingsView(ctx.db) },
    { method: 'POST', path: '/holidays', scope: 'calendar:write', admin: true, handler: saveHolidays },
    ...laneList(countdowns, countdowns.ROUTES),
    ...laneList(wallWrite, wallWrite.ROUTES),
  ],
  widget: todayFor,
  panel: panelFor,
  /** The kitchen wall's month behind THE DAY, then the lanes' wall routes (`wall.ts`); LAN only. */
  panelApi: calendarPanelApi,
  exportContent: exportCalendar,
  restore: restoreCalendar,
  start: (db: DB) => startCalendar(db),
};
