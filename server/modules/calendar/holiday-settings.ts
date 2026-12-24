/**
 * Which built-in US federal holidays show on every calendar view.
 *
 * One row holds the enabled holiday slugs. With no choice made, every holiday
 * is on. Only a non-default choice is exported, as `calendar/holidays.json`,
 * so a house that never changed it has no extra calendar file.
 */

import type { DB } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';
import type { ExportFile } from '../../module.ts';
import {
  HOLIDAY_CATALOG,
  HOLIDAY_SLUGS,
  type HolidaySlug,
} from './holidays.ts';
import type { CalendarHolidaySettings } from './types.ts';

export const HOLIDAYS_FILE = 'calendar/holidays.json';
export const FILES: readonly string[] = [HOLIDAYS_FILE];

const DEFAULT_ENABLED = HOLIDAY_SLUGS.join(',');
const KNOWN = new Set<string>(HOLIDAY_SLUGS);
const ORDER = new Map<string, number>(HOLIDAY_SLUGS.map((slug, index) => [slug, index]));

function sortedSlugs(slugs: readonly HolidaySlug[]): HolidaySlug[] {
  return [...new Set(slugs)].sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0));
}

/** Read a list of holiday slugs from a request or export, rejecting anything unknown. */
export function readEnabledSlugs(value: unknown, where = 'holiday choice'): HolidaySlug[] {
  if (!Array.isArray(value)) throw badRequest(`${where}: enabled must be a list of holiday names`);
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !KNOWN.has(item)) {
      throw badRequest(`${where}: unknown holiday ${JSON.stringify(item)}`);
    }
    if (seen.has(item)) throw badRequest(`${where}: holiday ${item} is listed twice`);
    seen.add(item);
  }
  return sortedSlugs(value as HolidaySlug[]);
}

/** The enabled holiday slugs, in catalog order. */
export function enabledHolidays(db: DB): HolidaySlug[] {
  const row = db
    .query<{ enabled: string }, []>('SELECT enabled FROM calendar_holiday_settings WHERE id = 1')
    .get();
  if (!row) return [...HOLIDAY_SLUGS];
  const found = row.enabled
    .split(',')
    .map((slug) => slug.trim())
    .filter((slug): slug is HolidaySlug => KNOWN.has(slug));
  return sortedSlugs(found);
}

/** The enabled holidays as a set for the overlay to filter by. */
export function enabledHolidaySet(db: DB): ReadonlySet<HolidaySlug> {
  return new Set(enabledHolidays(db));
}

/** The Keeper's answer: every holiday in catalog order, with its switch. */
export function holidaySettingsView(db: DB): CalendarHolidaySettings {
  const on = enabledHolidaySet(db);
  return {
    holidays: HOLIDAY_CATALOG.map(({ slug, title }) => ({
      slug,
      title,
      enabled: on.has(slug),
    })),
  };
}

/** Validate and store a holiday choice, then answer with the full view. */
export function saveHolidaySettings(db: DB, input: unknown): CalendarHolidaySettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('send { enabled: [...] } with the holiday names to show');
  }
  const { enabled } = input as { enabled?: unknown };
  const slugs = readEnabledSlugs(enabled);
  db.query(
    `INSERT INTO calendar_holiday_settings (id, enabled) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled`,
  ).run(slugs.join(','));
  return holidaySettingsView(db);
}

/** Only a choice different from every holiday on is written to the export. */
export function exportHolidaySettings(db: DB): ExportFile[] {
  const enabled = enabledHolidays(db);
  if (enabled.join(',') === DEFAULT_ENABLED) return [];
  const file = { version: 1, enabled };
  return [{ path: HOLIDAYS_FILE, content: `${JSON.stringify(file, null, 2)}\n` }];
}

/** Read `calendar/holidays.json` inside the calendar's one restore transaction. */
export function restoreHolidaySettings(
  db: DB,
  files: readonly ExportFile[],
): void {
  const file = files.find(({ path }) => path === HOLIDAYS_FILE);
  if (!file) return;
  if (typeof file.content !== 'string') throw new Error(`${HOLIDAYS_FILE} is not a plain file`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    throw new Error(`${HOLIDAYS_FILE} is not JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${HOLIDAYS_FILE}: the file must be an object`);
  }
  const keys = Object.keys(parsed).sort();
  if (keys.join(',') !== 'enabled,version') {
    throw new Error(`${HOLIDAYS_FILE}: the file must have exactly version, enabled`);
  }
  const { version, enabled } = parsed as { version?: unknown; enabled?: unknown };
  if (version !== 1) throw new Error(`${HOLIDAYS_FILE}: version must be 1`);
  let slugs: HolidaySlug[];
  try {
    slugs = readEnabledSlugs(enabled, HOLIDAYS_FILE);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : `${HOLIDAYS_FILE}: bad holiday list`);
  }
  db.query(
    `INSERT INTO calendar_holiday_settings (id, enabled) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled`,
  ).run(slugs.join(','));
}
