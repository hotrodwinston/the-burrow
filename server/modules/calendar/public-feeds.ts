/**
 * Public-link calendars: the durable list of calendars the household added.
 *
 * The two built-in feeds come from the environment or the Keeper's iCal fields;
 * these rows are extra calendars read from any public .ics link. The stored
 * URL is kept like a token (never logged, never in an export, never sent back
 * to a browser). The mirror rows in calendar_feeds stay transient.
 */

import type { DB } from '../../db.ts';
import { EXTRA_FEED_IDS, type CalendarFeedId, type ExtraCalendarFeedId } from './types.ts';

export type PublicFeedRow = {
  id: ExtraCalendarFeedId;
  label: string;
  url: string;
  created_at: string;
};

export function publicFeedRows(db: DB): PublicFeedRow[] {
  return db
    .query<PublicFeedRow, []>(
      'SELECT id, label, url, created_at FROM calendar_public_feeds ORDER BY created_at, id',
    )
    .all()
    .filter((row) => EXTRA_FEED_IDS.includes(row.id as ExtraCalendarFeedId));
}

export function publicFeedRow(db: DB, id: CalendarFeedId): PublicFeedRow | null {
  return (
    db
      .query<PublicFeedRow, [string]>(
        'SELECT id, label, url, created_at FROM calendar_public_feeds WHERE id = ?',
      )
      .get(id) ?? null
  );
}

/** The first free public-calendar slot, or null when all six are in use. */
export function nextExtraFeedId(db: DB): ExtraCalendarFeedId | null {
  const used = new Set(publicFeedRows(db).map((row) => row.id));
  return EXTRA_FEED_IDS.find((id) => !used.has(id)) ?? null;
}

export function addPublicFeedRow(
  db: DB,
  row: { id: ExtraCalendarFeedId; label: string; url: string },
  at: number,
): void {
  db.query(
    'INSERT INTO calendar_public_feeds (id, label, url, created_at) VALUES (?, ?, ?, ?)',
  ).run(row.id, row.label, row.url, new Date(at).toISOString());
}

export function removePublicFeedRow(db: DB, id: ExtraCalendarFeedId): void {
  db.query('DELETE FROM calendar_public_feeds WHERE id = ?').run(id);
}
