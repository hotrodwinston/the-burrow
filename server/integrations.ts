/**
 * Integration settings the keeper can change without a shell.
 *
 * The whole app reads its integrations from `process.env` (`openHabConfig()`,
 * the music catalogue, Immich, the calendar feeds, the assistant). Rather than
 * rewrite every reader, values saved here are written back into the same
 * variable names at boot and after each save, so one storage rule serves both
 * paths:
 *
 *   a value saved in the UI wins; `.env` stays the fallback.
 *
 * Secrets are stored in this household's own SQLite file and are never sent
 * back out: the status API reports only whether a secret is set and where it
 * came from. Audit rows record key names, never values.
 */
import type { DB } from './db.ts';
import { badRequest } from './lib/http.ts';
import { now } from './lib/ids.ts';

export type SettingKind = 'url' | 'text' | 'json';

export type SettingField = {
  key: string;
  label: string;
  help: string;
  kind: SettingKind;
};

export type SettingGroup = {
  id: string;
  title: string;
  note: string;
  fields: SettingField[];
};

/**
 * Everything offered on the page, grouped the way a household thinks about it.
 * Adding a key here is all it takes for the form, the storage and the
 * pass-through to accept it.
 */
export const INTEGRATION_GROUPS: readonly SettingGroup[] = [
  {
    id: 'house',
    title: 'The house (openHAB)',
    note: 'One endpoint for lights, scenes, speakers and weather. Save, then check the wiring on The house page.',
    fields: [
      { key: 'BURROW_OPENHAB_URL', label: 'openHAB URL', kind: 'url', help: 'For example http://openhab.local:8080 — include http:// or https://.' },
      { key: 'BURROW_OPENHAB_TOKEN', label: 'openHAB API token', kind: 'text', help: 'openHAB → Settings → API tokens.' },
      { key: 'BURROW_OPENHAB_ITEMS', label: 'Item name overrides (JSON)', kind: 'json', help: 'Optional. {"light.kitchen":"Kitchen_Ceiling_Light"} for names the convention gets wrong.' },
      { key: 'BURROW_OPENHAB_WEATHER_ITEM', label: 'Weather temperature item', kind: 'text', help: 'A Number:Temperature item, e.g. LocalWeather_Temperature.' },
      { key: 'BURROW_OPENHAB_WEATHER_CONDITION_ITEM', label: 'Weather condition item', kind: 'text', help: 'Optional String item for the sky, e.g. LocalWeather_Condition.' },
    ],
  },
  {
    id: 'music',
    title: 'Music Assistant',
    note: 'Music Assistant is a Home Assistant add-on; openHAB can report player state but has no Music Assistant catalogue.',
    fields: [
      { key: 'BURROW_MUSIC_ASSISTANT_URL', label: 'Music Assistant URL', kind: 'url', help: 'For example http://homeassistant.local:8095' },
      { key: 'BURROW_MUSIC_ASSISTANT_TOKEN', label: 'Music Assistant token', kind: 'text', help: 'A long-lived token from Music Assistant.' },
      { key: 'BURROW_MUSIC_ASSISTANT_ENTRY', label: 'Config entry', kind: 'text', help: 'Usually default.' },
      { key: 'BURROW_MUSIC_ASSISTANT_PROVIDER', label: 'Provider', kind: 'text', help: 'Usually spotify.' },
    ],
  },
  {
    id: 'photos',
    title: 'Photos (Immich)',
    note: 'On This Day and The Daily Burrow read from Immich when it is set, and fall back to the built-in demo photos otherwise.',
    fields: [
      { key: 'BURROW_IMMICH_URL', label: 'Immich URL', kind: 'url', help: 'For example http://immich.local:2283' },
      { key: 'BURROW_IMMICH_KEY', label: 'Immich API key', kind: 'text', help: 'Immich → Account settings → API keys.' },
    ],
  },
  {
    id: 'calendar',
    title: 'Google Calendar',
    note: 'A family feed and an optional work feed. Tokens come from `bun tools/calendar-auth.ts`; saving starts the mirroring lane at once, and the first mirror is one poll away.',
    fields: [
      { key: 'BURROW_CAL_CLIENT_ID', label: 'OAuth client id', kind: 'text', help: 'Google Cloud → APIs & Services → Credentials.' },
      { key: 'BURROW_CAL_CLIENT_SECRET', label: 'OAuth client secret', kind: 'text', help: '' },
      { key: 'BURROW_CAL_FAMILY_REFRESH_TOKEN', label: 'Family feed refresh token', kind: 'text', help: '' },
      { key: 'BURROW_CAL_FAMILY_CALENDAR_ID', label: 'Family calendar id', kind: 'text', help: 'Usually an email-shaped calendar address.' },
      { key: 'BURROW_CAL_WORK_REFRESH_TOKEN', label: 'Work feed refresh token', kind: 'text', help: 'Optional second feed.' },
      { key: 'BURROW_CAL_WORK_CALENDAR_ID', label: 'Work calendar id', kind: 'text', help: 'Defaults to primary.' },
      { key: 'BURROW_CAL_WORK_PERSON', label: 'Work feed person', kind: 'text', help: 'Whose events these are, e.g. alex.' },
      { key: 'BURROW_CAL_WORK_LABEL', label: 'Work feed label', kind: 'text', help: 'What the wall calls it, e.g. Dad.' },
    ],
  },
  {
    id: 'ask',
    title: 'Ask (the wall assistant)',
    note: 'Any OpenAI-compatible endpoint: a local CPU stack or a hosted provider. With no URL the Ask door is not drawn at all.',
    fields: [
      { key: 'BURROW_ASSISTANT', label: 'Off switch', kind: 'text', help: 'Set to off to hide the Ask door even when the endpoint below is filled in.' },
      { key: 'BURROW_ASSISTANT_URL', label: 'Chat endpoint', kind: 'url', help: 'For example http://ollama.local:11434/v1' },
      { key: 'BURROW_ASSISTANT_KEY', label: 'Chat key', kind: 'text', help: 'Optional; a local stack needs none.' },
      { key: 'BURROW_ASSISTANT_MODEL', label: 'Model', kind: 'text', help: 'For example qwen2.5:3b' },
      { key: 'BURROW_ASSISTANT_VOICE', label: 'Voice', kind: 'text', help: 'Only used when a speech endpoint is configured.' },
    ],
  },
  {
    id: 'announce',
    title: 'Announcements',
    note: 'One text entity whose own automation speaks what is written to it — how "say dinner" reaches your speakers.',
    fields: [
      { key: 'BURROW_ANNOUNCE_ENTITY', label: 'Announcement entity', kind: 'text', help: 'For example text.kitchen_speaker' },
    ],
  },
];

export const INTEGRATION_KEYS: ReadonlySet<string> = new Set(
  INTEGRATION_GROUPS.flatMap((group) => group.fields.map((field) => field.key)),
);

/** Names that must never be echoed back, or written to an audit row. */
export function isSecretKey(key: string): boolean {
  return /(_TOKEN|_KEY|_SECRET|_REFRESH_TOKEN)$/.test(key);
}

const MAX_VALUE = 4000;
const MAX_FIELDS = 200;

type Env = Record<string, string | undefined>;

function readStored(db: DB): Map<string, string> {
  const rows = db
    .query<{ key: string; value: string }, []>('SELECT key, value FROM integration_settings ORDER BY key')
    .all();
  const out = new Map<string, string>();
  for (const row of rows) if (INTEGRATION_KEYS.has(row.key)) out.set(row.key, row.value);
  return out;
}

/**
 * The values a variable had before this module first overwrote it, so clearing
 * a saved setting hands the variable back to `.env` instead of leaving the old
 * saved value behind in the process environment.
 */
const baselines = new WeakMap<Env, Map<string, string | undefined>>();

function baselineFor(env: Env): Map<string, string | undefined> {
  let map = baselines.get(env);
  if (!map) {
    map = new Map();
    baselines.set(env, map);
  }
  return map;
}

/**
 * Write saved settings over `env` (by default the process environment), and
 * hand every other offered key back to whatever it was. Returns the applied keys.
 */
export function applyStoredSettings(db: DB, env: Env = process.env): string[] {
  const stored = readStored(db);
  const baseline = baselineFor(env);
  for (const key of INTEGRATION_KEYS) {
    if (!baseline.has(key)) baseline.set(key, env[key]);
    const saved = stored.get(key);
    if (saved !== undefined && saved !== '') {
      env[key] = saved;
      continue;
    }
    const original = baseline.get(key);
    if (original === undefined) delete env[key];
    else env[key] = original;
  }
  return [...stored.keys()];
}

export type IntegrationFieldStatus = {
  key: string;
  label: string;
  help: string;
  kind: SettingKind;
  secret: boolean;
  /** Never carries a secret. Null when unset or when the value is a secret. */
  value: string | null;
  set: boolean;
  source: 'ui' | 'env' | 'unset';
};

export type IntegrationGroupStatus = Omit<SettingGroup, 'fields'> & {
  fields: IntegrationFieldStatus[];
};

export type IntegrationsStatus = {
  groups: IntegrationGroupStatus[];
  /** True when the saved values were applied to the running process. */
  applied: boolean;
};

export function integrationStatus(db: DB, env: Env = process.env): IntegrationsStatus {
  const stored = readStored(db);
  return {
    applied: true,
    groups: INTEGRATION_GROUPS.map((group) => ({
      id: group.id,
      title: group.title,
      note: group.note,
      fields: group.fields.map((field) => {
        const saved = stored.get(field.key);
        const fromEnv = env[field.key]?.trim() ? env[field.key]! : '';
        const secret = isSecretKey(field.key);
        const source: 'ui' | 'env' | 'unset' = saved ? 'ui' : fromEnv ? 'env' : 'unset';
        return {
          key: field.key,
          label: field.label,
          help: field.help,
          kind: field.kind,
          secret,
          value: secret || source === 'unset' ? null : source === 'ui' ? saved! : fromEnv,
          set: source !== 'unset',
          source,
        };
      }),
    })),
  };
}

export type IntegrationChange = {
  set: Record<string, string>;
  clear: string[];
};

function assertKnown(key: string): void {
  // Never echo the caller's text back: the key is unvalidated on this path, so
  // an error message carrying it is both reflected content and unbounded.
  if (!INTEGRATION_KEYS.has(key)) throw badRequest('that is not an integration setting');
}

function cleanValue(field: SettingField, value: string): string {
  const text = value.trim();
  if (text.length > MAX_VALUE) throw badRequest(`${field.label} is too long`);
  if (field.kind === 'url') {
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      throw badRequest(`${field.label} must be a full URL, including http:// or https://`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw badRequest(`${field.label} must start with http:// or https://`);
    }
    return text;
  }
  if (field.kind === 'json' && text) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw badRequest(`${field.label} must be JSON`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw badRequest(`${field.label} must be a JSON object`);
    }
  }
  return text;
}

/** Validate a save request. A blank value clears the saved setting. */
export function readIntegrationChange(input: unknown): IntegrationChange {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say which settings to save');
  }
  const { set: rawSet, clear: rawClear } = input as { set?: unknown; clear?: unknown };
  const set: Record<string, string> = {};

  if (rawSet !== undefined) {
    if (!rawSet || typeof rawSet !== 'object' || Array.isArray(rawSet)) {
      throw badRequest('settings must be an object of names to values');
    }
    const entries = Object.entries(rawSet as Record<string, unknown>);
    if (entries.length > MAX_FIELDS) throw badRequest('too many settings in one save');
    for (const [key, value] of entries) {
      assertKnown(key);
      if (typeof value !== 'string') throw badRequest(`${key} must be text`);
      const field = INTEGRATION_GROUPS.flatMap((g) => g.fields).find((f) => f.key === key)!;
      const cleaned = cleanValue(field, value);
      if (cleaned) set[key] = cleaned;
    }
  }

  const clear: string[] = [];
  if (rawClear !== undefined) {
    if (!Array.isArray(rawClear)) throw badRequest('clear must be a list of setting names');
    for (const key of rawClear) {
      if (typeof key !== 'string') throw badRequest('clear must be a list of setting names');
      assertKnown(key);
      if (!clear.includes(key)) clear.push(key);
    }
  }

  if (Object.keys(set).length === 0 && clear.length === 0) {
    throw badRequest('nothing to save');
  }
  return { set, clear };
}

/** Store the change, then make it live in this process. */
export function saveIntegrationSettings(
  db: DB,
  change: IntegrationChange,
  env: Env = process.env,
): { set: string[]; cleared: string[] } {
  const at = now();
  db.transaction(() => {
    for (const [key, value] of Object.entries(change.set)) {
      db.query(
        `INSERT INTO integration_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(key, value, at);
    }
    for (const key of change.clear) {
      db.query('DELETE FROM integration_settings WHERE key = ?').run(key);
    }
  })();
  applyStoredSettings(db, env);
  return { set: Object.keys(change.set), cleared: change.clear };
}
