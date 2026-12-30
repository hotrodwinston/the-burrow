import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openDb, defaultDbPath, type DB, type Migration } from './db.ts';
import type { ExportFile } from './module.ts';
import { collectExport } from './export.ts';
import { allMigrations, MODULES } from './modules/index.ts';
import { exportDifferences } from './lib/export-differences.ts';
import { did, now, slugify } from './lib/ids.ts';
import { peopleInDb, restorePeople } from './lib/restore.ts';
import { normalizeLine, TextNormalization } from './lib/text.ts';
import { MEDIA_DIR, restoreMediaFrom } from './media.ts';
import { precheckExport } from './restore-precheck.ts';
import { FAMILY_ONLY_MODULES, familyGrants, listGrants, setGrants, type Role } from './auth.ts';
import { fillParentWords, PERSON_WORDS_MARKER } from './lib/person-words.ts';

/**
 * Rebuild The Burrow from nothing but its export, and prove the numbers match.
 *
 * The content comes back out of the MARKDOWN, not a machine sidecar — that is
 * the point of the durability claim. If the markdown were not sufficient to
 * reconstruct the library, "readable in 2036" would be a decoration rather than
 * a guarantee. Only scheduling state, which is genuinely machine data, is read
 * from JSON.
 *
 * Secrets are deliberately NOT in the export and therefore not restored.
 */

type Counts = Record<string, number>;

/**
 * Tables that deliberately do not round-trip, each with the reason it doesn't.
 *
 * The POLARITY of this list is the whole point. The previous version named the
 * five tables it knew about and counted only those, so anything a new module
 * added was invisible: measured, a drill with forty prayer requests in the live
 * database printed every row ✓, said RESTORE DRILL PASSED, and exited 0 having
 * restored none of them. Counting everything unless it is named here means a
 * module written next year is covered the day it lands, and a gap has to be
 * argued for in writing rather than arrived at by forgetting.
 */
export const NOT_IN_THE_EXPORT: Record<string, string> = {
  tasks_pins: 'secret PIN hashes; a restore requires parents to set new wall PINs',
  tasks_wall_sessions: 'secret short-lived wall sessions; never export or restore a login',
  tasks_pin_attempts: 'transient ten-second wrong-PIN wait state',
  pensieve_sync:
    "the last good on-this-day set and people list read from the house Immich; Immich is the record, and the next poll rebuilds both within minutes of a restart",
  pensieve_cache:
    'index of the bounded disk cache of thumbnails, previews and faces; the images are copies of what Immich holds, outside the export, and re-read on demand',
  _migrations: 'schema ledger — openDb rebuilds it',
  sessions: 'secret — a restore must never resurrect a login',
  agent_tokens: 'secret',
  login_attempts: 'transient rate-limit state, minutes old',
  bell_seen:
    'transient read-position state, not family content — same class as login_attempts',
  audit_log: 'a record of the running system, not family content',
  integration_settings:
    "keeper-entered endpoints and tokens for openHAB, OpenWeatherMap, Immich and the calendar; an export is meant to be copyable, so credentials never travel in one (the household's own SQLite file keeps them)",
  daily_verses:
    "cache — Today's Verse refetched from bible.com each morning at 5am local; not part of the family's export",
  wellness_daily:
    'derived telemetry — refreshed from its source, not durable family content',
  calendar_feeds:
    'transient mirror state — the credentials live in the environment and the built-in rows are rebuilt from it, and added calendars from their saved links, at every start',
  calendar_public_feeds:
    'public-link calendars — an iCal link can carry a private token, so it is stored like an integration setting and never travels in an export; the Keeper desk says added calendars must be added again after a restore',
  calendar_events:
    "a read-only copy of Google's calendars, re-synced within one tick of a restart — and private work titles must never land in a durable export that gets committed and kept",
  calendar_wall_writes:
    "transient bookkeeping for the last two hours of wall writes (the hourly cap, Pat's Undo window, the sync's reconcile rule); it holds no person and no event detail, and a dated record of when the wall was used must not be committed nightly",
};

/** Rows deliberately withheld from the export, and why. Applied to BOTH sides. */
export const EXPORT_SCOPE: Record<string, string> = {
  // people.md omits family-only grants even if an obsolete/manual row exists.
  // Keep countOf aligned with familyGrants rather than duplicating module ids.
  module_grants: FAMILY_ONLY_MODULES.size
    ? `module_id NOT IN (${[...FAMILY_ONLY_MODULES].map(id => `'${id.replace(/'/g, "''")}'`).join(', ')})`
    : '1 = 1',
};

/** Every table the export is expected to bring back, asked of the database. */
export function countOf(db: DB): Counts {
  const tables = db
    .query<{ name: string }, []>(
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name`,
    )
    .all()
    .map((r) => r.name)
    .filter((t) => !(t in NOT_IN_THE_EXPORT));

  const out: Counts = {};
  for (const t of tables) {
    const where = EXPORT_SCOPE[t];
    out[t] =
      db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM "${t}"${where ? ` WHERE ${where}` : ''}`,
        )
        .get()?.n ?? 0;
  }
  return out;
}

/** The `## Heading` / body sections an export's markdown is written in. */
function markdownSections(md: string): { heading: string; body: string }[] {
  return md
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const nl = part.indexOf('\n');
      return { heading: part.slice(0, nl).trim(), body: part.slice(nl).trim() };
    })
    .filter((s) => s.heading && s.body);
}

function parsePeople(md: string, normalization: TextNormalization) {
  // Old exports allowed any bare prose after the known fields. Only the new
  // format reserves glyph/auth_kind, so old blurbs beginning with them survive.
  const hasIdentityFields = md.split(/^## /m, 1)[0]!.split('\n').includes('<!-- people-fields:1 -->');
  const heading = /^(## )([\s\S]*?)(?=\n\n- role:)/gm;
  const originals = new Map<string, string[]>();
  for (const match of md.matchAll(heading)) {
    const name = match[2].trim();
    const key = normalizeLine(name).trim();
    originals.set(key, [...(originals.get(key) ?? []), name]);
  }
  md = normalization.headings(md, heading, 'people');
  return markdownSections(md).map((s) => {
    const field = (k: string) => s.body.match(new RegExp(`^- ${k}: (.+)$`, 'm'))?.[1]?.trim() ?? null;
    const encodedBlurb = field('blurb');
    const reserved = `role|username|birthday|standing|access|disabled${hasIdentityFields ? '|glyph|auth_kind' : ''}`;
    let blurb = s.body.match(new RegExp(`^- (?!(?:${reserved}): )(.+)$`, 'm'))?.[1] ?? null;
    if (encodedBlurb !== null) {
      // Before the JSON field existed, "blurb: ..." could itself be bare prose.
      try {
        const parsed: unknown = JSON.parse(encodedBlurb);
        if (typeof parsed === 'string') blurb = parsed;
      } catch { /* Keep the legacy bare line. */ }
    }
    const birthday = field('birthday');
    const access = field('access');
    // Comments are invisible to pre-deploy readers. Keep reading the earlier
    // marked bullet format too, for exports made while rehearsing this slice.
    const identityField = (k: string) => hasIdentityFields
      ? s.body.match(new RegExp(`^<!-- ${k}: (.+) -->$`, 'm'))?.[1] ?? field(k)
      : null;
    const encodedGlyph = identityField('glyph');
    const glyph: unknown = encodedGlyph === null ? '·' : JSON.parse(encodedGlyph);
    if (typeof glyph !== 'string') throw new Error(`people.md: invalid glyph for ${s.heading}`);
    const authKind = identityField('auth_kind') ?? 'password';
    if (authKind !== 'password' && authKind !== 'pin') throw new Error(`people.md: invalid auth_kind for ${s.heading}`);
    // Phase 48: absent in every export before it, so absent means the default.
    const pronoun = identityField('pronoun') ?? 'her';
    if (pronoun !== 'her' && pronoun !== 'him') throw new Error(`people.md: invalid pronoun for ${s.heading}`);
    const encodedCalled = identityField('called');
    const called: unknown = encodedCalled === null ? null : JSON.parse(encodedCalled);
    if (called !== null && (typeof called !== 'string' || !called.trim())) throw new Error(`people.md: invalid called word for ${s.heading}`);
    return {
      name: s.heading,
      originalName: originals.get(s.heading)?.shift() ?? s.heading,
      blurb,
      role: (field('standing') === 'guest' ? 'guest' : field('role') ?? 'member') as Role,
      username: field('username'),
      glyph,
      auth_kind: authKind,
      pronoun: pronoun as 'her' | 'him',
      called: called as string | null,
      birthday: birthday === '—' ? null : birthday,
      disabled_at: field('disabled'),
      grants:
        !access || access === '—'
          ? []
          : access.split(',').map((moduleId) => moduleId.trim()).filter(Boolean),
    };
  });
}

export function assertPeopleSetEqual(live: DB, restored: DB): void {
  const people = (db: DB) =>
    db
      .query<
        {
          id: string;
          name: string;
          role: string;
          username: string | null;
          disabled_at: string | null;
        },
        []
      >(
        'SELECT id, name, role, username, disabled_at FROM users',
      )
      .all()
      .map((person) =>
        JSON.stringify([
          person.name,
          person.role,
          person.username,
          person.disabled_at,
          person.role === 'guest' ? familyGrants(listGrants(db, person.id)) : [],
        ]),
      );
  const before = people(live);
  if (before.length === 0) {
    throw new Error('users identity comparison corpus is empty');
  }

  const liveSet = new Set(before);
  const restoredSet = new Set(people(restored));
  const liveOnly = [...liveSet].filter((person) => !restoredSet.has(person)).sort();
  const restoredOnly = [...restoredSet].filter((person) => !liveSet.has(person)).sort();
  if (
    liveSet.size !== restoredSet.size ||
    liveOnly.length > 0 ||
    restoredOnly.length > 0
  ) {
    throw new Error(
      `users identity mismatch: live only ${liveOnly.join(', ') || 'none'}; restored only ${restoredOnly.join(', ') || 'none'}`,
    );
  }
}

// ── Content, not only counts (ISC-4, ISC-55) ─────────────────────────────────
//
// Counts alone can pass an export in which words changed. What follows compares,
// row by row, every column the export carries for people, tasks, Burrow Koin,
// groceries, dinner, the calendar, the wall's own events and the night hours,
// while the remaining tables are still checked by count only.

/**
 * Columns a restore fills with the time it ran, because the export does not
 * carry them. The comparison reads this list and leaves these out; carrying
 * them through would be an export-format change, not a drill change. Every
 * entry is checked against its table, including tables only compared by count.
 */
export const RESTORE_TIME_COLUMNS: Record<string, readonly string[]> = {
  users: ['created_at'],
  module_grants: ['created_at'],
  media: ['created_at'],
  _migrations: ['applied_at'],
};

/**
 * The other columns of a compared table the comparison leaves out, each with
 * its reason: an id (a row is named by what it stands for instead), or a
 * column the export does not carry, so a restore writes its own value there.
 * Every column not named here or above must be classified as carried below.
 * A schema addition fails even when the new column has the same default on
 * both sides; leaving one out has to be argued for in writing.
 */
export const NOT_COMPARED_COLUMNS: Record<string, Record<string, string>> = {
  users: {
    id: 'an id; a person is named by their name',
    slug: 'derived from the name on restore; people.md writes no slug',
    secret_hash: 'a secret; never exported',
    sort: 'people.md carries the order of people, not the number',
  },
  // Faces (wall beats Skylight F1): pensieve/faces.json names each row by its person.
  pensieve_faces: { user_id: 'an id; the row is named by its person' },
  // The night hours (wall beats Skylight F5): one row for the house, always id 1, which pensieve/front.json does not write.
  pensieve_front: { id: 'always 1: the house has one pair of night hours' },
};

const hasTable = (db: DB, table: string) =>
  db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) != null;

/** The wall's own events (wall beats F7), compared like the study tables: by primary key, people by name. */
const CALENDAR_WALL_CARRIED: Record<string, readonly string[]> = {
  calendar_wall_events: ['google_id', 'added_by', 'via', 'state'],
  calendar_wall_setting: ['id', 'allow_adds'],
};

/** Which built-in holidays show: the enabled slugs travel in calendar/holidays.json only when changed. */
const CALENDAR_HOLIDAY_CARRIED: Record<string, readonly string[]> = {
  calendar_holiday_settings: ['id', 'enabled'],
};

/** Columns that hold a person's id, compared by her name, since a restore gives everyone a new id. */
const PERSON_COLUMNS = new Set(['user_id', 'by_user', 'added_by', 'set_by', 'created_by', 'updated_by', 'edited_by', 'approved_by', 'switched_by']);

/**
 * One study table's rows, every column the export carries, named by the
 * table's own primary key. A person's id is read as her name (or `missing:`
 * when it names nobody), an actor `user:<id>` likewise. Read straight from the
 * database, never through the module's export or restore.
 */
function studyRowsOf(db: DB, table: string, columns: string[]): Map<string, Fields> {
  const people = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((p) => [p.id, p.name]));
  const name = (id: string) => (people.has(id) ? `person:${people.get(id)}` : `missing:${id}`);
  const key = db
    .query<{ name: string; pk: number }, [string]>('SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk')
    .all(table)
    .map((c) => c.name);
  if (key.length === 0) throw new Error(`${table} has no primary key to name its rows by`);
  const rows = db.query<Row, []>(`SELECT ${selected('t', [...new Set([...key, ...columns])])} FROM "${table}" t`).all().map((source) => {
    const row: Row = { ...source };
    for (const column of Object.keys(row)) {
      const v = row[column];
      if (typeof v !== 'string') continue;
      if (PERSON_COLUMNS.has(column)) row[column] = name(v);
      else if (column === 'by_actor' && v.startsWith('user:')) row[column] = `user:${name(v.slice(5))}`;
    }
    return row;
  });
  return keyed(
    rows.map((row) => ({ ...Object.fromEntries(columns.map((c) => [c, row[c] ?? null])), '@key': JSON.stringify(key.map((c) => row[c] ?? null)) })),
    (row) => String(row['@key']),
  );
}

/**
 * Exported columns of the content-compared tables. Row identities can travel
 * by name instead of id; those ids are accounted for above. This inventory is
 * deliberately explicit: SELECTing a new default-valued column from both
 * databases does not prove the exporter carries it.
 */
const CARRIED_COLUMNS: Record<string, readonly string[]> = {
  tasks_tasks: ['id','name','picture','parts','rule','anchor','mode','who','steps','habit','worth','turn_anchor','turn_offset','archived_at','created_at'],
  tasks_versions: ['seq','task_id','day','definition'],
  tasks_events: ['seq','task_id','version_seq','user_id','day','part','kind','step_id','done','note','by_person','actor','at'],
  tasks_pardons: ['task_id','user_id','day','by_person','at'],
  tasks_people: ['user_id','read_aloud'],
  tasks_meta: ['key','value'],
  // Burrow Koin (wall beats Skylight F9): tasks/koin.json carries every column of the three tables, people by name.
  tasks_koin: ['seq','user_id','kind','amount','task_id','day','part','round','event_seq','item_id','item_name','request_key','decides','reason','by_person','actor','via','at'],
  tasks_koin_people: ['user_id','earns','set_by','set_at'],
  tasks_koin_items: ['id','name','picture','price','archived_at','created_at','updated_at'],
  users: ['name', 'role', 'auth_kind', 'glyph', 'birthday', 'blurb', 'username', 'disabled_at', 'pronoun', 'called'],
  // Dinner, one line a day (wall beats Skylight F10): grocery/dinner.md carries every column, the setter by name.
  grocery_dinners: ['day', 'dish', 'via', 'set_by', 'set_at'],
  // Faces (wall beats Skylight F1): pensieve/faces.json carries the chosen face id and the listed names.
  pensieve_faces: ['person_id', 'names'],
  // The night hours (wall beats Skylight F5): pensieve/front.json carries both times, the setter by username and when.
  pensieve_front: ['rest_from', 'wake_at', 'set_by', 'set_at'],
  // Countdowns (wall beats Skylight F4): calendar/countdowns.json carries every column, its people by username.
  calendar_countdowns: ['id', 'kind', 'event_id', 'name', 'day', 'added_by', 'via'],
  calendar_countdown_hidden: ['kind', 'person_id', 'day', 'hidden_by'],
  // The wall's own events and the adding switch (wall beats F7): every column is in calendar/wall-events.json.
  ...CALENDAR_WALL_CARRIED,
  // Holiday choices: every column is in calendar/holidays.json when they differ from all on.
  ...CALENDAR_HOLIDAY_CARRIED,
};

/** How the two databases a comparison reads are named in what it reports. */
export type Sides = { a: string; b: string; maker: string };
export const LIVE_AND_RESTORED: Sides = { a: 'live', b: 'restored', maker: 'the restore' };
export const TWO_GENERATIONS: Sides = { a: 'generation 1', b: 'generation 2', maker: 'generation 2' };

type Fields = Record<string, string | number | null>;
type Row = Fields;

/** The columns of `table` the comparison reads: every one not named in the two lists above. */
function comparedColumns(db: DB, table: string): string[] {
  const columns = db
    .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map(({ name }) => name);
  const left = [...(RESTORE_TIME_COLUMNS[table] ?? []), ...Object.keys(NOT_COMPARED_COLUMNS[table] ?? {})];
  // A name that is no column means the table changed under the lists: stop
  // rather than compare less than the lists claim.
  const carried = CARRIED_COLUMNS[table] ?? [];
  const stale = [...left, ...carried].filter((name) => !columns.includes(name));
  if (stale.length) {
    throw new Error(`${stale.map((name) => `${table}.${name}`).join(', ')} is classified for the comparison but is not a column`);
  }
  if (CARRIED_COLUMNS[table]) {
    const unclassified = columns.filter((name) => !left.includes(name) && !carried.includes(name));
    if (unclassified.length) throw new Error(`${unclassified.map((name) => `${table}.${name}`).join(', ')} is not classified: carry it in the export or document its exclusion`);
  }
  return columns.filter((name) => !left.includes(name));
}
const selected = (alias: string, columns: string[]) => columns.map((name) => `${alias}."${name}"`).join(', ');

/** Rows keyed by `name`; columns aliased `@…` name a row and are not compared. */
function keyed(rows: Row[], name: (row: Row) => string): Map<string, Fields> {
  const out = new Map<string, Fields>();
  for (const row of rows) {
    let key = name(row);
    for (let n = 2; out.has(key); n++) key = `${name(row)} (${n})`;
    out.set(key, Object.fromEntries(Object.entries(row).filter(([column]) => !column.startsWith('@'))));
  }
  return out;
}
const who = (row: Row) => JSON.stringify(row['@person']);

/** Where two values differ, short enough to read on one line. */
function difference(a: unknown, b: unknown, sides: Sides): string {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return `${sides.a} ${JSON.stringify(a)}, ${sides.b} ${JSON.stringify(b)}`;
  }
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  const from = Math.max(0, at - 30);
  const near = (s: string) => `${from ? '…' : ''}${s.slice(from, at + 40)}${s.length > at + 40 ? '…' : ''}`;
  return `differs at character ${at + 1}: ${sides.a} ${JSON.stringify(near(a))}, ${sides.b} ${JSON.stringify(near(b))}`;
}

/** Rows by identity: a key on one side only, or any field that differs, is named. */
function keyedDifferences(
  table: string,
  a: Map<string, Fields>,
  b: Map<string, Fields>,
  sides: Sides,
  mustHaveRows: boolean,
): string[] {
  // Audit the audit: a comparison that read nothing must never read as
  // match. A house always has people; it may have no schedules, dials or
  // drafts yet.
  if (mustHaveRows && a.size === 0) throw new Error(`${table} content comparison corpus is empty`);
  const out: string[] = [];
  for (const [key, row] of a) {
    const other = b.get(key);
    if (!other) {
      out.push(`${table} ${key}: ${sides.a} only`);
      continue;
    }
    for (const [field, value] of Object.entries(row)) {
      if (value !== other[field]) out.push(`${table} ${key}: ${field} ${difference(value, other[field], sides)}`);
    }
  }
  for (const key of b.keys()) if (!a.has(key)) out.push(`${table} ${key}: ${sides.b} only`);
  return out.length > 10 ? [...out.slice(0, 10), `${table}: and ${out.length - 10} more differences`] : out;
}

function peopleOf(db: DB, columns: string[]): Map<string, Fields> {
  const rows = db
    .query<Row, []>(`SELECT u.id AS "@id", u.name AS "@person", ${selected('u', columns)} FROM users u ORDER BY u.sort, u.name`)
    .all();
  const people = keyed(rows, who);
  [...people.values()].forEach((person, i) => {
    person.blurb = person.blurb ?? '';
    // people.md writes `access:` for a guest only, as assertPeopleSetEqual reads it.
    person.grants = person.role === 'guest' ? familyGrants(listGrants(db, String(rows[i]!['@id']))).join(', ') : '';
  });
  return people;
}

/** Dinner lines (wall beats Skylight F10), one per house day; the setter is compared by name. */
function dinnersOf(db: DB, columns: string[]): Map<string, Fields> {
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((row) => [row.id, row.name]));
  return keyed(
    db.query<Row, []>(`SELECT d.day AS "@day", ${selected('d', columns)} FROM grocery_dinners d ORDER BY d.day`).all()
      .map((row) => ({ ...row, set_by: names.get(String(row.set_by)) ?? row.set_by })),
    (row) => String(row['@day']),
  );
}

/** Each person's chosen face and listed names (wall beats Skylight F1), one row per person, named by them. */
function facesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT u.name AS "@person", ${selected('f', columns)} FROM pensieve_faces f LEFT JOIN users u ON u.id = f.user_id ORDER BY u.name`).all(),
    who,
  );
}

/** The house's night hours (wall beats Skylight F5), its one row, the setter by name. */
function frontOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(namedPeople(db, db.query<Row, []>(`SELECT 'night' AS "@row", ${selected('f', columns)} FROM pensieve_front f`).all(), ['set_by']), () => 'night');
}

/** Each person id in `columns` of a row read as her name (`missing:<id>` when it names nobody). */
function namedPeople(db: DB, rows: Row[], columns: readonly string[]): Row[] {
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((row) => [row.id, row.name]));
  return rows.map((row) => {
    const out: Row = { ...row };
    for (const column of columns) {
      const id = out[column];
      if (typeof id === 'string') out[column] = names.get(id) ?? `missing:${id}`;
    }
    return out;
  });
}

/** The countdowns a parent or Pat added (wall beats Skylight F4), named by their own id; the adder by name. */
function countdownsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    namedPeople(db, db.query<Row, []>(`SELECT c.id AS "@id", ${selected('c', columns)} FROM calendar_countdowns c ORDER BY c.id`).all(), ['added_by']),
    (row) => String(row['@id']),
  );
}

/** The hides of countdowns that come by themselves (wall beats Skylight F4), named by what they hide and the day; people by name. */
function countdownHidesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    namedPeople(db, db.query<Row, []>(`SELECT ${selected('h', columns)} FROM calendar_countdown_hidden h ORDER BY h.day, h.kind`).all(), ['person_id', 'hidden_by']),
    (row) => JSON.stringify([row.kind, row.person_id, row.day]),
  );
}

function taskRowsOf(db:DB,table:string,columns:string[]):Map<string,Fields> {
  const people=new Map(db.query<{id:string;name:string},[]>('SELECT id,name FROM users').all().map(p=>[p.id,p.name]));
  const name=(id:string)=>people.get(id)??`missing:${id}`;
  const rows=db.query<Row,[]>(`SELECT ${columns.map(c=>`"${c}"`).join(',')} FROM "${table}"`).all().map(source=>{
    const row={...source};
    for(const key of ['user_id','by_person','set_by'])if(typeof row[key]==='string')row[key]=name(row[key]);
    if(typeof row.actor==='string'&&row.actor.startsWith('user:'))row.actor=`person:${name(row.actor.slice(5))}`;
    if(typeof row.who==='string')row.who=JSON.stringify(JSON.parse(row.who).map(name));
    if(typeof row.definition==='string'){
      const definition=JSON.parse(row.definition);definition.who=definition.who.map(name);row.definition=JSON.stringify(definition);
    }
    return row;
  });
  return keyed(rows,row=>table==='tasks_tasks'||table==='tasks_koin_items'?String(row.id):table==='tasks_meta'?String(row.key):table==='tasks_people'||table==='tasks_koin_people'?String(row.user_id):table==='tasks_pardons'?JSON.stringify([row.task_id,row.user_id,row.day]):String(row.seq));
}

/** People and the remaining content tables, compared by every column the export carries. */
export function contentDifferences(a: DB, b: DB, sides: Sides = LIVE_AND_RESTORED): string[] {
  for (const db of [a, b]) {
    for (const table of new Set([...Object.keys(RESTORE_TIME_COLUMNS), ...Object.keys(NOT_COMPARED_COLUMNS), ...Object.keys(CARRIED_COLUMNS)])) {
      if ((table in CALENDAR_WALL_CARRIED || table in CALENDAR_HOLIDAY_CARRIED) && !hasTable(db, table)) continue;
      comparedColumns(db, table);
    }
  }
  // One column list per table, read from `a`, so both sides' rows have the same shape.
  const both = (table: string, read: (db: DB, columns: string[]) => Map<string, Fields>, mustHaveRows = false) => {
    const columns = comparedColumns(a, table);
    return keyedDifferences(table, read(a, columns), read(b, columns), sides, mustHaveRows);
  };
  return [
    ...both('users', peopleOf, true),
    ...both('grocery_dinners', dinnersOf),
    ...(hasTable(a, 'pensieve_faces') && hasTable(b, 'pensieve_faces') ? both('pensieve_faces', facesOf) : []),
    ...(hasTable(a, 'pensieve_front') && hasTable(b, 'pensieve_front') ? both('pensieve_front', frontOf) : []),
    ...both('calendar_countdowns', countdownsOf),
    ...both('calendar_countdown_hidden', countdownHidesOf),
    ...['tasks_tasks','tasks_versions','tasks_events','tasks_pardons','tasks_people','tasks_meta','tasks_koin','tasks_koin_people','tasks_koin_items'].flatMap(table=>both(table,(db,columns)=>taskRowsOf(db,table,columns))),
    // The wall's own events and the adding switch (wall beats F7), by primary key, people by name.
    ...Object.keys(CALENDAR_WALL_CARRIED)
      .filter((table) => hasTable(a, table) && hasTable(b, table))
      .flatMap((table) => both(table, (db, columns) => studyRowsOf(db, table, columns))),
    // Which built-in holidays show, by its one row.
    ...Object.keys(CALENDAR_HOLIDAY_CARRIED)
      .filter((table) => hasTable(a, table) && hasTable(b, table))
      .flatMap((table) => both(table, (db, columns) => studyRowsOf(db, table, columns))),
  ];
}

export function countDifferences(a: Counts, b: Counts, sides: Sides = TWO_GENERATIONS): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((table) => a[table] !== b[table])
    .map((table) => `table ${table}: ${sides.a} ${a[table] ?? '—'}, ${sides.b} ${b[table] ?? '—'}`);
}

/** The drill's comparison of its two generations: every count, and the content above. */
export function generationDifferences(a: DB, b: DB): { counts: string[]; content: string[] } {
  return { counts: countDifferences(countOf(a), countOf(b)), content: contentDifferences(a, b, TWO_GENERATIONS) };
}

/**
 * Every file under `<id>/` in the export folder, media excluded: what a
 * module's `restore` receives (`server/module.ts`). Text in `content` (the
 * precheck has already proved every .md and .json is valid UTF-8); anything
 * that is not a plain file (a link, a device) is listed with no content, so
 * a reader that requires plain files still refuses it. A `<id>/` folder that
 * is there but completely empty is a truncated export and is refused here,
 * for every module (#113 decision 10); one holding only `media/` is not empty.
 */
export function moduleFiles(exportDir: string, id: string): ExportFile[] {
  const root = join(exportDir, id);
  if (!existsSync(root)) return [];
  if (readdirSync(root).length === 0) throw new Error(`${id} export is incomplete: found nothing`);
  const files: ExportFile[] = [];
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (path !== `${id}/media`) walk(join(dir, entry.name), path);
      } else if (entry.isFile()) {
        files.push({ path, content: readFileSync(join(dir, entry.name), 'utf8') });
      } else {
        files.push({ path });
      }
    }
  };
  walk(root, id);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * One moved module's restore, from an export folder on disk, with the people
 * already in `db`: what the drill's kept per-module entry points
 * (`restoreTelly(db, exportDir)` and the like) delegate to once that module
 * owns its restore.
 */
export function restoreModuleFrom(db: DB, exportDir: string, id: string): void {
  const owner = MODULES.find((m) => m.id === id);
  if (!owner?.restore) throw new Error(`${id} has no restore of its own`);
  owner.restore(db, moduleFiles(exportDir, id), peopleInDb(db), new TextNormalization());
}

export type RestoreOptions = { allowPreAnkiExport?: boolean };
export function restore(exportDir: string, targetDbPath: string, mediaDir?: string, migrations: Migration[] = allMigrations(), options: RestoreOptions = {}): Counts {
  void options;
  // Before the target exists: text that would come back damaged refuses the whole export, naming the file.
  precheckExport(exportDir);
  // Migration rehearsals rebuild the preceding schema in a disposable database.
  const db = openDb(targetDbPath, migrations);
  const normalization = new TextNormalization();

  // The pictures first, so a note that names one finds it already there.
  // Default the destination next to the restored database rather than the live
  // media directory — a drill must not write into the running app.
  // A module's own media folder (`<id>/media`, the Owlery's voice letters)
  // comes in here too, so a module's restore receives only its text files.
  const restoredMedia = mediaDir ?? `${targetDbPath}-media`;
  restoreMediaFrom(db, join(exportDir, 'media'), restoredMedia);
  for (const m of MODULES) restoreMediaFrom(db, join(exportDir, m.id, 'media'), restoredMedia);

  const peopleMd = readFileSync(join(exportDir, 'people.md'), 'utf8');
  const people = parsePeople(peopleMd, normalization);
  people.forEach((p, i) => {
    db.query(
      `INSERT INTO users (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at, disabled_at, pronoun, called)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    ).run(
      did('user', slugify(p.name)),
      slugify(p.name),
      p.username,
      p.name,
      p.role,
      p.auth_kind,
      p.glyph,
      p.birthday,
      p.blurb,
      i,
      now(),
      p.disabled_at,
      p.pronoun,
      p.called,
    );
  });
  // An export from before Phase 48 has no person-words marker, so its people
  // never had the chance to carry a pronoun or a called word.
  if (!peopleMd.split(/^## /m, 1)[0]!.split('\n').includes(PERSON_WORDS_MARKER)) fillParentWords(db);
  for (const p of people) {
    if (p.role === 'guest') {
      setGrants(db, did('user', slugify(p.name)), familyGrants(p.grants));
    }
  }

  // Every module in registry order, through its own restore: the drill holds
  // no module's reader (#131). A module with no restore exports nothing (its
  // type says so). People and media are already in, so every row finds the
  // person and picture it names.
  const restoredPeople = restorePeople(db, people.map((p) => ({
    id: did('user', slugify(p.name)), name: p.name, originalName: p.originalName, username: p.username, role: p.role,
  })));
  for (const m of MODULES) m.restore?.(db, moduleFiles(exportDir, m.id), restoredPeople, normalization);

  const counts = countOf(db);
  db.close();
  normalization.report('restore');
  return counts;
}

/** The argument that makes this file the drill's second generation. Only the drill passes it. */
const SECOND_GENERATION = '--second-generation';

/**
 * Export generation 1 and restore that as generation 2, in a process of its
 * own (C10). Owlery's exporter reads voice-letter bytes through `getMedia`,
 * from `MEDIA_DIR`, which is fixed when `media.ts` loads; only a process
 * started with `BURROW_MEDIA` at generation 1's media folder exports
 * generation 1's files, and it never reads the live media folder. It refuses
 * to run with any other.
 */
function secondGeneration(generation1: string, exportDir: string, dir: string): void {
  if (resolve(MEDIA_DIR) !== resolve(`${generation1}-media`)) {
    throw new Error(`the second generation needs BURROW_MEDIA=${generation1}-media, not ${MEDIA_DIR}`);
  }
  const db = openDb(generation1, allMigrations());
  let files: ReturnType<typeof collectExport>;
  try {
    // collectExport re-adopts a media file from the drilled export when
    // generation 1's media folder lacks it (export.ts), so generation 2 cannot
    // see a media byte generation 1 lost. Accepted (final plan check, finding 4).
    files = collectExport(db, MODULES, exportDir);
  } finally {
    db.close();
  }
  const out = join(dir, 'export');
  for (const file of files) {
    const path = join(out, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
  restore(out, join(dir, 'generation-2.sqlite'), join(dir, 'generation-2.sqlite-media'), allMigrations(), { allowPreAnkiExport: process.argv.includes('--allow-pre-anki-export') });
}

/** The argument that makes this file the export of generation 2. Only the drill passes it. */
const SECOND_EXPORT = '--second-export';

/**
 * Export generation 2 into `out`, in a process started with `BURROW_MEDIA` at
 * its own media folder (as in `secondGeneration`), and with no prior export to
 * re-adopt media from: every byte must have come back through the restore.
 */
function secondExport(generation2: string, out: string): void {
  if (resolve(MEDIA_DIR) !== resolve(`${generation2}-media`)) {
    throw new Error(`the second export needs BURROW_MEDIA=${generation2}-media, not ${MEDIA_DIR}`);
  }
  const db = openDb(generation2, allMigrations());
  let files: ReturnType<typeof collectExport>;
  try {
    files = collectExport(db, MODULES);
  } finally {
    db.close();
  }
  for (const file of files) {
    const path = join(out, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
}

if (import.meta.main && process.argv[2] === SECOND_GENERATION) {
  const [generation1, exportDir, dir] = process.argv.slice(3);
  secondGeneration(generation1!, exportDir!, dir!);
} else if (import.meta.main && process.argv[2] === SECOND_EXPORT) {
  const [generation2, out] = process.argv.slice(3);
  secondExport(generation2!, out!);
} else if (import.meta.main) {
  const exportDir = process.argv[2] ?? join(import.meta.dir, '..', 'export');
  const liveDbPath = defaultDbPath();
  const target = join(dirname(liveDbPath), `restore-drill-${Date.now()}.sqlite`);
  const generation2 = `${target}-generation-2`;

  const live = openDb(liveDbPath, allMigrations());
  const before = countOf(live);
  let after: Counts;
  try {
    after = restore(exportDir, target, undefined, allMigrations(), { allowPreAnkiExport: process.argv.includes('--allow-pre-anki-export') });
  } catch (error) {
    // A restore that throws must still say where its copy is (or that it
    // wrote none): the copy holds the family's recordings.
    live.close();
    console.error(`generation 1         ✗ the restore threw: ${error instanceof Error ? error.message : String(error)}`);
    console.log(
      existsSync(target)
        ? `kept generation 1 for a look: ${target} (media in ${target}-media)`
        : `no copy written: the restore stopped before creating ${target}`,
    );
    console.log('RESTORE DRILL FAILED');
    process.exit(1);
  }
  const restored = openDb(target, allMigrations());
  let peopleOk = true;
  let contentOk = true;
  try {
    assertPeopleSetEqual(live, restored);
    console.log('users identity       live and restored sets match ✓');
  } catch (error) {
    peopleOk = false;
    console.error(
      `users identity       ✗ ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const problems = contentDifferences(live, restored);
    for (const problem of problems) console.error(`content              ✗ ${problem}`);
    contentOk = problems.length === 0;
    if (contentOk) console.log('content              people, tasks, groceries, memories and the calendar match ✓');
  } catch (error) {
    contentOk = false;
    console.error(`content              ✗ ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    restored.close();
    live.close();
  }

  // Union, not `Object.keys(before)` — a table present in only one of the two
  // is exactly the asymmetry worth failing on.
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  let countsOk = true;
  console.log('table                live   restored');
  for (const k of keys) {
    const match = before[k] === after[k];
    if (!match) countsOk = false;
    const l = before[k] === undefined ? '—' : String(before[k]);
    const r = after[k] === undefined ? '—' : String(after[k]);
    console.log(`${k.padEnd(20)} ${l.padStart(4)}   ${r.padStart(4)}  ${match ? '✓' : '✗'}`);
  }

  // Say out loud what was not checked. An exclusion nobody can see is how a
  // hardcoded list becomes a blind spot in the first place.
  console.log('\nnot expected in the export:');
  for (const [t, why] of Object.entries(NOT_IN_THE_EXPORT)) console.log(`  ${t.padEnd(18)} ${why}`);

  // Generation 2: generation 1 exported and restored again, which must change
  // nothing. It runs in a child process; see `secondGeneration`. Then the
  // idempotence check (#113): generation 2 exported once more, in a third
  // process (`secondExport`), must be generation 1's export byte for byte, the
  // manifest's timestamp aside. That catches what both databases agree on and
  // an export still moves (row order tied to ids a restore remints, a value
  // that drifts on every pass). It compares generation 1's export, not the
  // drilled one, on purpose: whether an export survives a restore unchanged is
  // `bun run roundtrip`'s job, on the golden export. A first restore may
  // rightly rename (a card-less review becomes `retired_…`), and the drilled
  // export may come from an older build.
  let secondRan = false;
  let secondCounts: string[] = [];
  let secondContent: string[] = [];
  let secondExports: string[] = [];
  try {
    const child = Bun.spawnSync(
      [process.execPath, import.meta.path, SECOND_GENERATION, target, exportDir, generation2],
      { env: { ...process.env, BURROW_MEDIA: `${target}-media`, BURROW_ANKI_MANIFEST: '' }, stdout: 'inherit', stderr: 'inherit' },
    );
    if (child.exitCode !== 0) {
      secondContent = [`its export or restore failed (exit ${child.exitCode}); the output is above`];
    } else {
      secondRan = true;
      const exported = Bun.spawnSync(
        [process.execPath, import.meta.path, SECOND_EXPORT, join(generation2, 'generation-2.sqlite'), join(generation2, 'export-2')],
        { env: { ...process.env, BURROW_MEDIA: join(generation2, 'generation-2.sqlite-media'), BURROW_ANKI_MANIFEST: '' }, stdout: 'inherit', stderr: 'inherit' },
      );
      secondExports = exported.exitCode === 0
        ? exportDifferences(join(generation2, 'export'), join(generation2, 'export-2'))
        : [`its second export failed (exit ${exported.exitCode}); the output is above`];
      const first = openDb(target, allMigrations());
      const second = openDb(join(generation2, 'generation-2.sqlite'), allMigrations());
      try {
        ({ counts: secondCounts, content: secondContent } = generationDifferences(first, second));
      } catch (error) {
        secondContent = [error instanceof Error ? error.message : String(error)];
      } finally {
        first.close();
        second.close();
      }
    }
  } finally {
    rmSync(generation2, { recursive: true, force: true });
  }
  for (const problem of [...secondCounts, ...secondContent, ...secondExports]) {
    console.error(`generation 2         ✗ ${problem}`);
  }

  const mark = (good: boolean) => (good ? '✓' : '✗');
  const firstContentOk = contentOk && peopleOk;
  const secondCountsOk = secondRan && secondCounts.length === 0;
  const secondContentOk = secondRan && secondContent.length === 0;
  const secondExportOk = secondRan && secondExports.length === 0;
  console.log(`\ngeneration 1         live → export → restore: counts ${mark(countsOk)} content ${mark(firstContentOk)}`);
  console.log(`generation 2         generation 1 → export → restore: counts ${mark(secondCountsOk)} content ${mark(secondContentOk)}`);
  console.log(`generation 2 export  generation 1 → generation 2 exports byte-identical (manifest exported_at ignored) ${mark(secondExportOk)}`);

  const ok = countsOk && firstContentOk && secondCountsOk && secondContentOk && secondExportOk;
  if (ok) {
    for (const path of [target, `${target}-wal`, `${target}-shm`, `${target}-media`]) {
      rmSync(path, { recursive: true, force: true });
    }
    console.log(`removed generation 1 (${target}, its -wal, -shm and -media) and generation 2`);
  } else {
    console.log(`kept generation 1 for a look: ${target} (media in ${target}-media); removed generation 2`);
  }
  console.log(ok ? 'RESTORE DRILL PASSED' : 'RESTORE DRILL FAILED');
  process.exit(ok ? 0 : 1);
}
