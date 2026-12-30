/**
 * A Google Calendar iCal link — the "Secret address in iCal format".
 *
 * This is the easy read path: a household pastes one private link per calendar
 * and the server reads it, with no Google Cloud project, OAuth client or
 * refresh token. Everything here is pure text work:
 *
 *   1. parse the VCALENDAR/VEVENT blocks Google sends;
 *   2. expand repeating events (RRULE, EXDATE, RECURRENCE-ID) inside the same
 *      30-day-back / 60-day-forward window the API mirror uses;
 *   3. return `GoogleEvent` shapes so `sync.ts`'s one `toRow` turns them into
 *      the same rows every surface already reads.
 *
 * The link is a secret. Nothing in this file puts it in an error message, a
 * log line, or a returned value — the caller holds it in `feeds.ts` only.
 *
 * Read-only by construction, like the rest of the calendar mirror: there is no
 * write verb here and none in `google.ts`'s `fetchIcal`.
 */

import type { GoogleEvent } from './google.ts';
import { instantOf, shiftDay, startOfDay, tz } from './time.ts';

export type IcalWindow = {
  /** BURROW_TZ-local day keys, inclusive. */
  fromDay: string;
  toDay: string;
  timeMin: string;
  timeMax: string;
};

/**
 * The only link shape this module calls: an https Google Calendar iCal
 * address. Anything else is refused before the server sends a byte, so a
 * pasted value cannot point the server at another host.
 */
export function googleIcalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text === '') return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname !== 'calendar.google.com') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (!url.pathname.startsWith('/calendar/ical/')) return null;
  if (!url.pathname.endsWith('.ics')) return null;
  return url.toString();
}

/** The words every surface uses for a link that is not a Google iCal address. */
export const ICAL_URL_HELP =
  'Use the Secret address in iCal format from Google Calendar (a link that starts with https://calendar.google.com/calendar/ical/ and ends with .ics).';

/** The words every surface uses for a link that is not a public iCal address. */
export const PUBLIC_ICAL_URL_HELP =
  'Use a public iCal link that starts with https:// (or webcal://) and ends with .ics.';

/** Private, loopback or local hostnames a pasted public link must never reach. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (host === '') return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((n) => n > 255)) return true;
    const [a, b] = octets as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (host.includes(':')) {
    // Literal IPv6: only global unicast (2000::/3) is a public destination.
    return !/^[23][0-9a-f]{0,3}:/.test(host);
  }
  return !host.includes('.');
}

/**
 * A public calendar iCal link: https (or webcal, read as https), a public
 * host, no credentials, no custom port, and a path ending in .ics. Returns the
 * canonical link, or null when anything about it is refused.
 */
export function publicIcalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (text === '') return null;
  if (/^webcal:\/\//i.test(text)) text = `https://${text.slice('webcal://'.length)}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.port !== '') return null;
  if (!url.pathname.toLowerCase().endsWith('.ics')) return null;
  if (isPrivateHost(url.hostname)) return null;
  url.hash = '';
  return url.toString();
}

const DAY_MS = 86_400_000;
const MAX_PERIODS = 60_000;
const MAX_EVENTS = 4_000;
const WEEKDAY: Readonly<Record<string, number>> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

type IcalDate = {
  allDay: boolean;
  /** Local calendar day `YYYY-MM-DD` in its own zone; for all-day, the date itself. */
  day: string;
  /** `HH:MM:SS`, or '' for an all-day date. */
  time: string;
  /** IANA zone, `UTC`, or the house zone for a floating time. */
  zone: string;
  /** Epoch ms for a timed date; null for an all-day date. */
  ms: number | null;
};

type IcalProp = { name: string; params: Record<string, string>; value: string };

type ByDay = { ordinal: number | null; weekday: number };

type Recurrence = {
  freq: string;
  interval: number;
  count: number | null;
  until: IcalDate | null;
  byDay: ByDay[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  wkst: number;
};

type ParsedEvent = {
  uid: string;
  summary: string | null;
  location: string | null;
  status: string | null;
  updatedMs: number;
  start: IcalDate;
  durationMs: number;
  spanDays: number;
  rrule: Recurrence | null;
  exdates: IcalDate[];
  recurrenceId: IcalDate | null;
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function weekdayOf(day: string): number {
  return new Date(dayMs(day)).getUTCDay();
}

function daysBetween(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
}

function ymd(day: string): { y: number; m: number; d: number } {
  return {
    y: Number(day.slice(0, 4)),
    m: Number(day.slice(5, 7)),
    d: Number(day.slice(8, 10)),
  };
}

function dayKeyOf(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

/** Days in a Gregorian month; `month` is 1-12. */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addMonths(year: number, month: number, add: number): { y: number; m: number } {
  const index = year * 12 + (month - 1) + add;
  const y = Math.floor(index / 12);
  return { y, m: ((index % 12) + 12) % 12 + 1 };
}

/** Common Windows time-zone names exported by Outlook and Exchange, mapped to IANA. */
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
  'Pacific Standard Time': 'America/Los_Angeles',
  'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'US Eastern Standard Time': 'America/Indiana/Indianapolis',
  'US Mountain Standard Time': 'America/Phoenix',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax',
  'Newfoundland Standard Time': 'America/St_Johns',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'China Standard Time': 'Asia/Shanghai',
  'India Standard Time': 'Asia/Kolkata',
  'Singapore Standard Time': 'Asia/Singapore',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Israel Standard Time': 'Asia/Jerusalem',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'Russian Standard Time': 'Europe/Moscow',
  'Arab Standard Time': 'Asia/Riyadh',
  'Korea Standard Time': 'Asia/Seoul',
  'Taipei Standard Time': 'Asia/Taipei',
  'SE Asia Standard Time': 'Asia/Bangkok',
};

type ZoneResolver = (tzid: string | undefined) => string;

function validZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** Minutes east of UTC from an iCal TZOFFSETTO value like `-0500` or `+0530`. */
function parseOffset(raw: string): number | null {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(raw.trim());
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === '-' ? -1 : 1) * minutes;
}

/**
 * The VTIMEZONE blocks a calendar file carries: each custom TZID and the
 * standard offset it defines. Used only when the TZID is not already an IANA
 * or Windows name, so a calendar with its own zone keeps its wall-clock times
 * instead of silently using the house zone.
 */
function parseVtimezones(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const lines = unfold(text);
  let block: string[] | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VTIMEZONE') {
      block = [];
      continue;
    }
    if (line === 'END:VTIMEZONE') {
      if (block) {
        let tzid = '';
        let standard: number | null = null;
        let first: number | null = null;
        let inStandard = false;
        let inDaylight = false;
        for (const entry of block) {
          if (entry === 'BEGIN:STANDARD') { inStandard = true; continue; }
          if (entry === 'BEGIN:DAYLIGHT') { inDaylight = true; continue; }
          if (entry === 'END:STANDARD') { inStandard = false; continue; }
          if (entry === 'END:DAYLIGHT') { inDaylight = false; continue; }
          const prop = splitProperty(entry);
          if (!prop) continue;
          if (prop.name === 'TZID' && !inStandard && !inDaylight) tzid = prop.value.trim();
          else if (prop.name === 'TZOFFSETTO') {
            const offset = parseOffset(prop.value);
            if (offset === null) continue;
            if (first === null) first = offset;
            if (inStandard) standard = offset;
          }
        }
        const chosen = standard ?? first;
        if (tzid !== '' && chosen !== null) out.set(tzid, chosen);
      }
      block = null;
      continue;
    }
    if (block) block.push(line);
  }
  return out;
}

/** Resolve the TZIDs one file uses, warning about any name it cannot resolve. */
function createZoneResolver(text: string, onUnknown?: (tzid: string) => void): ZoneResolver {
  const zones = parseVtimezones(text);
  return (tzid) => {
    const raw = (tzid ?? '').trim();
    if (raw === '') return tz();
    let name = raw;
    // Some exports wrap the IANA name in a Tzfile prefix.
    const marker = '/Tzfile/';
    if (name.includes(marker)) name = name.slice(name.indexOf(marker) + marker.length);
    if (name === 'UTC' || name === 'Etc/UTC' || name === 'GMT') return 'UTC';
    const mapped = WINDOWS_ZONES[name] ?? WINDOWS_ZONES[raw] ?? name;
    if (validZone(mapped)) return mapped;
    const offset = zones.get(raw) ?? zones.get(name);
    if (offset !== undefined) {
      if (offset === 0) return 'UTC';
      if (offset % 60 === 0) {
        const hours = offset / 60;
        // Etc/GMT signs run the other way: Etc/GMT-5 is UTC+5.
        const fixed = `Etc/GMT${hours > 0 ? `-${hours}` : `+${Math.abs(hours)}`}`;
        if (validZone(fixed)) return fixed;
      }
    }
    const clean = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
    if (clean !== '') onUnknown?.(clean);
    return tz();
  };
}

function zoneFor(tzid: string | undefined): string {
  return createZoneResolver('')(tzid);
}

function unfold(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }
  return out;
}

function splitProperty(line: string): IcalProp | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts: string[] = [];
  let current = '';
  quoted = false;
  for (const ch of head) {
    if (ch === '"') {
      quoted = !quoted;
      current += ch;
    } else if (ch === ';' && !quoted) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  const name = (parts.shift() ?? '').trim().toUpperCase();
  const params: Record<string, string> = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    params[part.slice(0, eq).trim().toUpperCase()] = part
      .slice(eq + 1)
      .trim()
      .replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_all, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

function parseIcalDate(value: string, params: Record<string, string> = {}, resolve: ZoneResolver = zoneFor): IcalDate | null {
  const text = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (dateOnly) {
    return {
      allDay: true,
      day: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`,
      time: '',
      zone: '',
      ms: null,
    };
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(text);
  if (!dateTime) return null;
  const [, y, mo, d, h, mi, s, z] = dateTime;
  const day = `${y}-${mo}-${d}`;
  const time = `${h}:${mi}:${s ?? '00'}`;
  if (z) {
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? '00'));
    return { allDay: false, day, time, zone: 'UTC', ms };
  }
  const zone = resolve(params.TZID);
  return { allDay: false, day, time, zone, ms: instantOf(day, time, zone) };
}

function parseDuration(value: string): { ms: number; days: number } | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const weeks = Number(match[2] ?? 0);
  const days = Number(match[3] ?? 0);
  const hours = Number(match[4] ?? 0);
  const minutes = Number(match[5] ?? 0);
  const seconds = Number(match[6] ?? 0);
  const wholeDays = weeks * 7 + days;
  const extraMs = ((hours * 60 + minutes) * 60 + seconds) * 1000;
  return {
    ms: sign * (wholeDays * DAY_MS + extraMs),
    days: sign * wholeDays + (extraMs !== 0 ? sign * 1 : 0),
  };
}

function parseByDay(raw: string): ByDay[] {
  return raw
    .split(',')
    .map((part) => /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(part.trim().toUpperCase()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      ordinal: match[1] ? Number(match[1]) : null,
      weekday: WEEKDAY[match[2]!]!,
    }));
}

function parseNumberList(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value));
}

function parseRRule(value: string): Recurrence | null {
  const parts = new Map<string, string>();
  for (const piece of value.split(';')) {
    const eq = piece.indexOf('=');
    if (eq > 0) parts.set(piece.slice(0, eq).trim().toUpperCase(), piece.slice(eq + 1).trim());
  }
  const freq = (parts.get('FREQ') ?? '').toUpperCase();
  if (freq === '') return null;
  const interval = Math.max(1, Math.trunc(Number(parts.get('INTERVAL') ?? 1)) || 1);
  const countRaw = parts.get('COUNT');
  const count = countRaw !== undefined && Number.isFinite(Number(countRaw)) ? Math.max(0, Math.trunc(Number(countRaw))) : null;
  const until = parts.get('UNTIL') ? parseIcalDate(parts.get('UNTIL')!) : null;
  const wkstRaw = (parts.get('WKST') ?? 'MO').toUpperCase();
  return {
    freq,
    interval,
    count,
    until,
    byDay: parseByDay(parts.get('BYDAY') ?? ''),
    byMonthDay: parseNumberList(parts.get('BYMONTHDAY')),
    byMonth: parseNumberList(parts.get('BYMONTH')),
    bySetPos: parseNumberList(parts.get('BYSETPOS')),
    wkst: WEEKDAY[wkstRaw] ?? 1,
  };
}

/**
 * Google's own iCal UID is `<event id>@google.com`. Keep the event id itself:
 * the API mirror names rows by it, and a wall-added event keeps the id the
 * wall tracks (`write/ids.ts`), so one event never lands as two rows.
 */
function googleId(uid: string): string {
  const domain = '@google.com';
  return uid.endsWith(domain) ? uid.slice(0, -domain.length) : uid;
}

function propsToEvent(props: IcalProp[], resolve: ZoneResolver = zoneFor): ParsedEvent | null {
  const get = (name: string): IcalProp | undefined => props.find((prop) => prop.name === name);
  const text = (name: string): string => {
    const prop = get(name);
    return prop ? unescapeText(prop.value).trim() : '';
  };
  const startProp = get('DTSTART');
  if (!startProp) return null;
  const start = parseIcalDate(startProp.value, startProp.params, resolve);
  if (!start) return null;
  const uid = googleId(text('UID'));
  const endProp = get('DTEND');
  const end = endProp ? parseIcalDate(endProp.value, endProp.params, resolve) : null;
  const durProp = get('DURATION');
  const summary = text('SUMMARY');
  const location = text('LOCATION');
  const updatedProp = get('LAST-MODIFIED') ?? get('DTSTAMP');
  const updated = updatedProp ? parseIcalDate(updatedProp.value, updatedProp.params, resolve) : null;

  let durationMs = 0;
  let spanDays = 1;
  if (start.allDay) {
    if (end && end.allDay) spanDays = Math.max(1, daysBetween(start.day, end.day));
    else if (durProp) {
      const parsed = parseDuration(durProp.value);
      if (parsed) spanDays = Math.max(1, parsed.days);
    }
  } else if (end && !end.allDay && end.ms !== null && start.ms !== null) {
    durationMs = Math.max(0, end.ms - start.ms);
  } else if (durProp) {
    const parsed = parseDuration(durProp.value);
    if (parsed) durationMs = Math.max(0, parsed.ms);
  }

  const exdates = props
    .filter((prop) => prop.name === 'EXDATE')
    .flatMap((prop) =>
      prop.value
        .split(',')
        .map((part) => parseIcalDate(part, prop.params, resolve))
        .filter((date): date is IcalDate => date !== null),
    );

  const recurrenceProp = get('RECURRENCE-ID');
  const recurrenceId = recurrenceProp ? parseIcalDate(recurrenceProp.value, recurrenceProp.params, resolve) : null;
  const rruleProp = get('RRULE');

  return {
    uid,
    summary: summary === '' ? null : summary,
    location: location === '' ? null : location,
    status: text('STATUS').toUpperCase() || null,
    updatedMs: updated?.ms ?? 0,
    start,
    durationMs,
    spanDays,
    rrule: rruleProp ? parseRRule(rruleProp.value) : null,
    exdates,
    recurrenceId,
  };
}

function rawEvents(text: string): IcalProp[][] {
  const out: IcalProp[][] = [];
  let current: IcalProp[] | null = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') {
      current = [];
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current) out.push(current);
      current = null;
      continue;
    }
    if (current) {
      const prop = splitProperty(line);
      if (prop) current.push(prop);
    }
  }
  return out;
}

/** One occurrence's identity inside an event: its day when all-day, else its instant. */
function dateKey(allDay: boolean, day: string, ms: number | null): string {
  return allDay ? `d:${day}` : `t:${ms}`;
}

function instanceSuffix(day: string, startMs: number | null): string {
  if (startMs === null) return day.replaceAll('-', '');
  return new Date(startMs).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function instantOfDay(ev: ParsedEvent, day: string): number {
  return instantOf(day, ev.start.time, ev.start.zone);
}

function pastUntil(day: string, ev: ParsedEvent, until: IcalDate): boolean {
  if (ev.start.allDay) {
    if (until.allDay) return day > until.day;
    return startOfDay(day, tz()) > until.ms!;
  }
  if (until.allDay) return day > until.day;
  return instantOfDay(ev, day) > until.ms!;
}

function matchesDailyFilters(day: string, rec: Recurrence): boolean {
  const { y, m, d } = ymd(day);
  const dim = daysInMonth(y, m);
  if (rec.byMonth.length > 0 && !rec.byMonth.includes(m)) return false;
  if (rec.byMonthDay.length > 0) {
    const ok = rec.byMonthDay.some((value) => (value > 0 ? value : dim + value + 1) === d);
    if (!ok) return false;
  }
  if (rec.byDay.length > 0 && !rec.byDay.some((entry) => entry.weekday === weekdayOf(day))) return false;
  return true;
}

function monthCandidates(year: number, month: number, rec: Recurrence, defaultDay: number): string[] {
  const dim = daysInMonth(year, month);
  let days: number[] = [];
  if (rec.byMonthDay.length > 0) {
    days = rec.byMonthDay
      .map((value) => (value > 0 ? value : dim + value + 1))
      .filter((value) => value >= 1 && value <= dim);
    if (rec.byDay.length > 0) {
      const allowed = new Set(rec.byDay.map((entry) => entry.weekday));
      days = days.filter((value) => allowed.has(weekdayOf(dayKeyOf(year, month, value))));
    }
  } else if (rec.byDay.length > 0) {
    for (const entry of rec.byDay) {
      if (entry.ordinal === null) {
        for (let value = 1; value <= dim; value += 1) {
          if (weekdayOf(dayKeyOf(year, month, value)) === entry.weekday) days.push(value);
        }
      } else if (entry.ordinal > 0) {
        const firstWeekday = weekdayOf(dayKeyOf(year, month, 1));
        const value = 1 + ((entry.weekday - firstWeekday + 7) % 7) + (entry.ordinal - 1) * 7;
        if (value >= 1 && value <= dim) days.push(value);
      } else {
        const lastWeekday = weekdayOf(dayKeyOf(year, month, dim));
        const value = dim - ((lastWeekday - entry.weekday + 7) % 7) + (entry.ordinal + 1) * 7;
        if (value >= 1 && value <= dim) days.push(value);
      }
    }
  } else if (defaultDay >= 1 && defaultDay <= dim) {
    days = [defaultDay];
  }
  let keys = [...new Set(days)].sort((a, b) => a - b).map((value) => dayKeyOf(year, month, value));
  if (rec.bySetPos.length > 0) {
    const picked: string[] = [];
    for (const pos of rec.bySetPos) {
      const key = keys[pos > 0 ? pos - 1 : keys.length + pos];
      if (key !== undefined) picked.push(key);
    }
    keys = [...new Set(picked)].sort();
  }
  return keys;
}

/**
 * Every recurrence start day inside the horizon, before EXDATE and
 * RECURRENCE-ID are applied. COUNT is counted here, as RFC 5545 says: an
 * excluded instance is still one of the rule's occurrences.
 */
function rruleDays(ev: ParsedEvent, rec: Recurrence, window: IcalWindow): string[] {
  const toDay = window.toDay;
  const startDay = ev.start.day;
  const startYmd = ymd(startDay);
  const startWeek = shiftDay(startDay, -((weekdayOf(startDay) - rec.wkst + 7) % 7));
  // An occurrence that starts a little before the window can still reach into
  // it; keep that much earlier, and drop long-past occurrences from `out`
  // while still counting them for COUNT.
  const spanDays = ev.start.allDay ? ev.spanDays : Math.ceil(ev.durationMs / DAY_MS) + 1;
  const horizonFrom = shiftDay(window.fromDay, -Math.max(1, spanDays));
  const out: string[] = [];
  let generated = 0;
  let stop = false;

  const take = (day: string): void => {
    if (day < startDay) return;
    if (rec.until && pastUntil(day, ev, rec.until)) {
      stop = true;
      return;
    }
    generated += 1;
    if (day >= horizonFrom) out.push(day);
    if (rec.count !== null && generated >= rec.count) stop = true;
    if (out.length >= MAX_EVENTS) stop = true;
  };

  if (rec.freq !== 'DAILY' && rec.freq !== 'WEEKLY' && rec.freq !== 'MONTHLY' && rec.freq !== 'YEARLY') {
    return [startDay];
  }

  for (let period = 0; period < MAX_PERIODS && !stop; period += 1) {
    let candidates: string[] = [];
    if (rec.freq === 'DAILY') {
      const day = shiftDay(startDay, period * rec.interval);
      if (day > toDay) break;
      if (matchesDailyFilters(day, rec)) candidates = [day];
    } else if (rec.freq === 'WEEKLY') {
      const weekStart = shiftDay(startWeek, period * rec.interval * 7);
      if (weekStart > toDay) break;
      const byDay = rec.byDay.length > 0 ? rec.byDay : [{ ordinal: null, weekday: weekdayOf(startDay) }];
      const days = new Set<string>();
      for (const entry of byDay) {
        const day = shiftDay(weekStart, (entry.weekday - rec.wkst + 7) % 7);
        if (day < startDay) continue;
        const { y, m, d } = ymd(day);
        const dim = daysInMonth(y, m);
        if (rec.byMonth.length > 0 && !rec.byMonth.includes(m)) continue;
        if (rec.byMonthDay.length > 0 && !rec.byMonthDay.some((value) => (value > 0 ? value : dim + value + 1) === d)) continue;
        days.add(day);
      }
      candidates = [...days].sort();
    } else if (rec.freq === 'MONTHLY') {
      const { y, m } = addMonths(startYmd.y, startYmd.m, period * rec.interval);
      if (y > 9999) break;
      if (dayKeyOf(y, m, 1) > toDay) break;
      if (rec.byMonth.length > 0 && !rec.byMonth.includes(m)) continue;
      candidates = monthCandidates(y, m, rec, startYmd.d).filter((day) => day >= startDay);
    } else {
      const y = startYmd.y + period * rec.interval;
      if (y > 9999) break;
      if (dayKeyOf(y, 1, 1) > toDay) break;
      const months = rec.byMonth.length > 0 ? rec.byMonth : [startYmd.m];
      const days = new Set<string>();
      for (const m of months) {
        if (m < 1 || m > 12) continue;
        for (const day of monthCandidates(y, m, rec, startYmd.d)) {
          if (day >= startDay) days.add(day);
        }
      }
      candidates = [...days].sort();
    }
    for (const day of candidates) {
      take(day);
      if (stop) break;
    }
  }
  return out;
}

function eventRow(
  id: string,
  ev: ParsedEvent,
  day: string,
  startMs: number | null,
  window: IcalWindow,
  fromMs: number,
  toMs: number,
): GoogleEvent | null {
  const base: GoogleEvent = {
    id,
    status: 'confirmed',
    ...(ev.summary !== null ? { summary: ev.summary } : {}),
    ...(ev.location !== null ? { location: ev.location } : {}),
    updated: new Date(ev.updatedMs).toISOString(),
  };
  if (ev.start.allDay) {
    const endDate = shiftDay(day, ev.spanDays);
    if (!(day <= window.toDay && endDate > window.fromDay)) return null;
    return { ...base, start: { date: day }, end: { date: endDate } };
  }
  const start = startMs ?? instantOfDay(ev, day);
  const end = start + ev.durationMs;
  const last = Math.max(end, start + 1);
  if (!(start < toMs && last > fromMs)) return null;
  return {
    ...base,
    start: { dateTime: new Date(start).toISOString(), timeZone: ev.start.zone },
    end: { dateTime: new Date(end).toISOString(), timeZone: ev.start.zone },
  };
}

/**
 * Every event in the window, expanded, as `GoogleEvent` records. Cancelled
 * events and cancelled overrides are left out, exactly like the API mirror's
 * `showDeleted` handling.
 */
/**
 * Every event in the window, expanded, plus the TZIDs the file used that the
 * Burrow could not resolve (their times fall back to the house zone).
 */
export function icalEventsWithWarnings(text: string, window: IcalWindow): { events: GoogleEvent[]; warnings: string[] } {
  if (!text.includes('BEGIN:VCALENDAR')) {
    throw new Error('the link did not return an iCal calendar');
  }
  const unknown = new Set<string>();
  const resolve = createZoneResolver(text, (tzid) => unknown.add(tzid));
  const fromMs = Date.parse(window.timeMin);
  const toMs = Date.parse(window.timeMax);
  const parsed = rawEvents(text)
    .map((props) => propsToEvent(props, resolve))
    .filter((ev): ev is ParsedEvent => ev !== null);
  // A VEVENT without a UID is rare but legal in the wild; a stable index keeps
  // its id unique without depending on its title or time.
  let index = 0;
  for (const ev of parsed) {
    index += 1;
    if (ev.uid === '') ev.uid = `ical-event-${index}`;
  }

  const masters = new Map<string, ParsedEvent>();
  const overrides = new Map<string, ParsedEvent[]>();
  for (const ev of parsed) {
    if (ev.recurrenceId) {
      const list = overrides.get(ev.uid) ?? [];
      list.push(ev);
      overrides.set(ev.uid, list);
    } else if (!masters.has(ev.uid)) {
      masters.set(ev.uid, ev);
    }
  }

  const out: GoogleEvent[] = [];
  const overrideKeys = new Map<string, Set<string>>();
  for (const [uid, list] of overrides) {
    const keys = new Set<string>();
    for (const ev of list) {
      const recurrence = ev.recurrenceId!;
      keys.add(dateKey(recurrence.allDay, recurrence.day, recurrence.ms));
      if (ev.status === 'CANCELLED') continue;
      const suffix = instanceSuffix(recurrence.day, recurrence.ms);
      const startMs = ev.start.allDay ? null : ev.start.ms;
      const row = eventRow(`${uid}#${suffix}`, ev, ev.start.day, startMs, window, fromMs, toMs);
      if (row) out.push(row);
    }
    overrideKeys.set(uid, keys);
  }

  for (const [uid, ev] of masters) {
    if (ev.status === 'CANCELLED') continue;
    const excluded = new Set<string>();
    for (const exdate of ev.exdates) {
      excluded.add(dateKey(ev.start.allDay, exdate.day, exdate.ms));
    }
    for (const key of overrideKeys.get(uid) ?? []) excluded.add(key);

    if (!ev.rrule) {
      const startMs = ev.start.allDay ? null : ev.start.ms;
      if (excluded.has(dateKey(ev.start.allDay, ev.start.day, startMs))) continue;
      const row = eventRow(uid, ev, ev.start.day, startMs, window, fromMs, toMs);
      if (row) out.push(row);
      continue;
    }

    for (const day of rruleDays(ev, ev.rrule, window)) {
      const startMs = ev.start.allDay ? null : instantOfDay(ev, day);
      if (excluded.has(dateKey(ev.start.allDay, day, startMs))) continue;
      const row = eventRow(`${uid}#${instanceSuffix(day, startMs)}`, ev, day, startMs, window, fromMs, toMs);
      if (row) out.push(row);
      if (out.length >= MAX_EVENTS * 4) break;
    }
  }

  const events = out.sort((a, b) => {
    const aKey = a.start?.date ?? a.start?.dateTime ?? '';
    const bKey = b.start?.date ?? b.start?.dateTime ?? '';
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    return (a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0;
  });
  return { events, warnings: [...unknown] };
}

/** Every event in the window, expanded; the warning-free view of `icalEventsWithWarnings`. */
export function icalEvents(text: string, window: IcalWindow): GoogleEvent[] {
  return icalEventsWithWarnings(text, window).events;
}
