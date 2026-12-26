/**
 * Integration settings the keeper can change without a shell.
 *
 * The whole app reads its integrations from `process.env` (`openHabConfig()`,
 * Immich, the calendar feeds, the assistant). Rather than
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
import { ICAL_URL_HELP, googleIcalUrl } from './modules/calendar/ical.ts';

export type SettingKind = 'url' | 'text' | 'json' | 'toggle';

export type SettingField = {
  key: string;
  label: string;
  help: string;
  kind: SettingKind;
  /**
   * True when the value is read once at import or lane start, so a saved value
   * waits for the next container restart. Marked so the page can say so instead
   * of letting a keeper believe it took effect.
   */
  restart?: boolean;
};

export type EnvOnlySettings = {
  title: string;
  note: string;
  fields: readonly { key: string; help: string }[];
};

export type SettingGroup = {
  id: string;
  title: string;
  note: string;
  /** Settings kept out of the form and read only from the compose/env file, with a short note of what each does. */
  envOnly?: EnvOnlySettings;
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
      { key: 'BURROW_OPENHAB_ITEMS', label: 'Item name overrides (JSON)', kind: 'json', help: 'Optional. Every item is read from its own type and label (a Dimmer is light.<label>, a Contact a door), so this is only for the few it reads wrongly: {"light.kitchen":"Kitchen_Ceiling_Light"}.' },
      { key: 'BURROW_OPENHAB_WEATHER_ITEM', label: 'Weather temperature item', kind: 'text', help: 'A Number:Temperature item, e.g. LocalWeather_Temperature.' },
      { key: 'BURROW_OPENHAB_WEATHER_CONDITION_ITEM', label: 'Weather condition item', kind: 'text', help: 'Optional String item for the sky, e.g. LocalWeather_Condition.' },
    ],
  },
  {
    id: 'weather',
    title: 'Weather (OpenWeatherMap)',
    note: 'Optional. Read the wall’s current weather and 5 day forecast directly from OpenWeatherMap, with no openHAB or Home Assistant. When both the key and the city are set, this wins over the house weather entity. The free plan needs a credit: Weather data provided by OpenWeatherMap (openweathermap.org).',
    fields: [
      { key: 'BURROW_OWM_API_KEY', label: 'OpenWeatherMap API key', kind: 'text', help: 'A free key from openweathermap.org → My API keys. A new key can take up to two hours to start working. Kept like a token and never shown again.' },
      { key: 'BURROW_OWM_CITY', label: 'City', kind: 'text', help: 'City name with an optional country code, e.g. Chicago,US or Paris,FR.' },
      { key: 'BURROW_OWM_UNITS', label: 'Units', kind: 'text', help: 'imperial (°F) or metric (°C). Default imperial.' },
    ],
  },
  {
    id: 'photos',
    title: 'Photos (Immich)',
    note: 'On This Day and The Daily Burrow read from Immich when it is set, and fall back to the built-in demo photos otherwise.',
    fields: [
      { key: 'BURROW_IMMICH_URL', label: 'Immich URL', kind: 'url', help: 'For example http://immich.local:2283' },
      { key: 'BURROW_IMMICH_KEY', label: 'Immich API key', kind: 'text', help: 'Immich → Account settings → API keys.' },
      { key: 'BURROW_PENSIEVE_CACHE_MB', label: 'Photo cache size (MB)', kind: 'text', help: 'How much of the photo library is kept on disk. Default 2048.' },
      { key: 'BURROW_PENSIEVE_POLL_MS', label: 'Photo refresh interval (ms)', kind: 'text', help: 'Milliseconds between library refreshes. Default 900000 (15 minutes), floored at 300000.', restart: true },
      { key: 'BURROW_PENSIEVE_FALLBACK', label: 'Use the fallback album', kind: 'toggle', help: 'On shows random photos from the album below when a day has no On This Day photos. Off keeps the empty card. On This Day photos always win when they exist.' },
      { key: 'BURROW_PENSIEVE_FALLBACK_ALBUM', label: 'Fallback album id or link', kind: 'text', help: 'Used when the fallback album is on. Paste the Immich album id or its link (…/albums/<id>). A shared album works when the API key can read it.' },
      { key: 'BURROW_FFMPEG', label: 'ffmpeg path', kind: 'text', help: 'Path to ffmpeg for Live Photo motion, e.g. /usr/bin/ffmpeg. The Docker image has ffmpeg and sets this automatically; set it when running outside Docker.' },
    ],
  },
  {
    id: 'calendar',
    title: 'Google Calendar',
    note: 'The only Google Calendar settings on this page are the two iCal links. Paste each calendar\'s Secret address in iCal format here, or use the Calendar keeper page for the same setup with a Test link button. A link is read-only and stored like a token. Saving starts the mirroring lane at once, and the first mirror is one poll away.',
    fields: [
      { key: 'BURROW_CAL_FAMILY_ICAL_URL', label: 'Family calendar iCal link', kind: 'url', help: 'Google Calendar → Settings → your calendar → Integrate calendar → Secret address in iCal format. Read-only; the link is kept like a token and never shown again.' },
      { key: 'BURROW_CAL_WORK_ICAL_URL', label: 'Work calendar iCal link', kind: 'url', help: 'Optional. Same as above, for the work calendar.' },
    ],
    envOnly: {
      title: 'Compose file only: OAuth, feeds and mirror settings',
      note: 'These values are read only from the compose file environment variables (or .env). They are not editable on this page. Use them only when a feed has no iCal link, or for the wall\'s own adds.',
      fields: [
        { key: 'BURROW_CAL_CLIENT_ID', help: 'Shared Google OAuth client id; used by a feed with no iCal link and for the wall\'s own adds.' },
        { key: 'BURROW_CAL_CLIENT_SECRET', help: 'Secret for the shared Google OAuth client.' },
        { key: 'BURROW_CAL_FAMILY_CLIENT_ID', help: 'Optional OAuth client id just for the family feed; also a fallback for the wall.' },
        { key: 'BURROW_CAL_FAMILY_CLIENT_SECRET', help: 'Secret for the family feed\'s own OAuth client.' },
        { key: 'BURROW_CAL_FAMILY_REFRESH_TOKEN', help: 'OAuth refresh token for the family feed; needs the family calendar id.' },
        { key: 'BURROW_CAL_FAMILY_CALENDAR_ID', help: 'Google calendar id for the family feed, usually an email-shaped calendar address.' },
        { key: 'BURROW_CAL_WORK_CLIENT_ID', help: 'Optional OAuth client id just for the work feed.' },
        { key: 'BURROW_CAL_WORK_CLIENT_SECRET', help: 'Secret for the work feed\'s own OAuth client.' },
        { key: 'BURROW_CAL_WORK_REFRESH_TOKEN', help: 'OAuth refresh token for the work feed; needs the work calendar id.' },
        { key: 'BURROW_CAL_WORK_CALENDAR_ID', help: 'Google calendar id for the work feed; defaults to primary.' },
        { key: 'BURROW_CAL_WORK_PERSON', help: 'Family username the work feed is bound to, e.g. alex.' },
        { key: 'BURROW_CAL_WORK_LABEL', help: 'Name the wall and desk show for the work feed, e.g. Dad.' },
        { key: 'BURROW_CAL_WALL_ACCOUNT', help: 'Google address of the wall\'s own account; the wall checks it against the event creator.' },
        { key: 'BURROW_CAL_WALL_CLIENT_ID', help: 'OAuth client id for the wall\'s own Google account.' },
        { key: 'BURROW_CAL_WALL_CLIENT_SECRET', help: 'Secret for the wall\'s own OAuth client.' },
        { key: 'BURROW_CAL_WALL_REFRESH_TOKEN', help: 'Refresh token for the wall\'s own account; used for events added at the wall.' },
        { key: 'BURROW_CAL_POLL_MS', help: 'Milliseconds between calendar polls; default 300000 (5 minutes).' },
      ],
    },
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
      { key: 'BURROW_ASSISTANT_STT_URL', label: 'Speech-to-text endpoint', kind: 'url', help: 'An OpenAI-compatible /audio/transcriptions base, e.g. http://whisper.local:8000/v1. Without it the door is typed-only.' },
      { key: 'BURROW_ASSISTANT_STT_MODEL', label: 'Speech-to-text model', kind: 'text', help: 'Default Systran/faster-whisper-base.' },
      { key: 'BURROW_ASSISTANT_TTS_URL', label: 'Text-to-speech endpoint', kind: 'url', help: 'Optional OpenAI-compatible /audio/speech base, e.g. a local Piper server. Blank means the house answers in text only.' },
      { key: 'BURROW_ASSISTANT_TTS_MODEL', label: 'Text-to-speech model', kind: 'text', help: 'Default tts-1.' },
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
  {
    id: 'homeassistant',
    title: 'Home Assistant (the original transport)',
    note: 'Still supported and unchanged. Set this or openHAB; when both are filled in openHAB is used, so clear these to go back. The old BURROW_HA_URL and BURROW_HA_TOKEN names are still read.',
    fields: [
      { key: 'BURROW_HASS_URL', label: 'Home Assistant URL', kind: 'url', help: 'For example http://homeassistant.local:8123' },
      { key: 'BURROW_HASS_TOKEN', label: 'Home Assistant token', kind: 'text', help: 'Profile → Security → Long-lived access tokens.' },
      { key: 'BURROW_WEATHER_ENTITY', label: 'Weather entity', kind: 'text', help: 'The weather entity for the map header, default weather.forecast_home. With openHAB, naming the item overrides above is usually enough. OpenWeatherMap, when set, wins over this entity.' },
    ],
  },
  {
    id: 'rooms',
    title: 'Rooms, dinner and timers',
    note: 'The entity or script names the rooms module calls. Only set what your house actually has; a blank field leaves that control hidden.',
    fields: [
      { key: 'BURROW_DINNER_SCRIPT', label: 'Dinner script', kind: 'text', help: 'For example script.dinner_ready' },
      { key: 'BURROW_ZONE_MODE_SCRIPT', label: 'Chore zone mode script', kind: 'text', help: 'Called whenever a zone mode changes.' },
      { key: 'BURROW_ZONE_MODE_LOCK', label: 'Lock zone modes', kind: 'text', help: 'Set to 1, on, true or yes to stop the wall changing zone modes without you.' },
      { key: 'BURROW_ZONE_TIMER_RULE', label: 'openHAB timer rule', kind: 'text', help: 'The openHAB rule name that starts timers. openHAB only.' },
      { key: 'BURROW_WALL_SATELLITE', label: 'Wall satellite', kind: 'text', help: 'Which media player the wall asks for timers and announcements.' },
    ],
  },
  {
    id: 'ai',
    title: 'AI keys (optional)',
    note: 'Nothing here is needed for the wall. These keys light up Memory’s optional questions and generated images; the shared OpenAI key is also the Ask door’s last fallback when no endpoint is set above.',
    fields: [
      { key: 'BURROW_OPENAI_KEY', label: 'OpenAI key', kind: 'text', help: 'Also used for image generation and as the Ask fallback.' },
      { key: 'BURROW_ANTHROPIC_KEY', label: 'Anthropic key', kind: 'text', help: 'For Memory’s Daily Bread questions.' },
      { key: 'BURROW_GEMINI_KEY', label: 'Gemini key', kind: 'text', help: 'For image generation.' },
    ],
  },
  {
    id: 'remembrall',
    title: 'Memory pacing',
    note: 'How much review and new material a person is offered in a day. These are read when the server starts, so a saved value waits for a restart.',
    fields: [
      { key: 'BURROW_NEW_PER_DAY', label: 'New flashcards a day', kind: 'text', help: 'Default 12.', restart: true },
      { key: 'BURROW_NEW_VERSES', label: 'New verses a day', kind: 'text', help: 'Default 3.', restart: true },
      { key: 'BURROW_MAX_REVIEWS', label: 'Maximum reviews a day', kind: 'text', help: 'Default 60.', restart: true },
    ],
  },
  {
    id: 'server',
    title: 'Server and house',
    note: 'Branding, timezone and the two network gates. Most of these apply on the next request; the two marked for restart are read as the server starts.',
    fields: [
      { key: 'BURROW_HOUSE_NAME', label: 'House name', kind: 'text', help: 'Shown in the header, default The Burrow.' },
      { key: 'BURROW_DAILY_TITLE', label: 'Daily page title', kind: 'text', help: 'Default The Daily Burrow.' },
      { key: 'BURROW_COIN_NAME', label: 'Coin name', kind: 'text', help: 'Default Coin.' },
      { key: 'BURROW_TZ', label: 'Timezone', kind: 'text', help: 'An IANA name, e.g. America/Chicago. Used by the calendar and date arithmetic.' },
      { key: 'BURROW_DEMO_MODE', label: 'Demo mode', kind: 'text', help: 'Set to off to stop the sample data. Blank leaves the default on when an integration is unconfigured.' },
      { key: 'BURROW_WALL_NETS', label: 'Wall networks', kind: 'text', help: 'Which addresses may write from the wall: loopback, private, or a list of CIDRs. Default 127.0.0.1,::1.' },
      { key: 'BURROW_ALLOWED_HOSTS', label: 'Allowed host names', kind: 'text', help: 'Optional comma-separated Host allowlist for the whole app. Blank accepts any host.' },
      { key: 'BURROW_TRUST_PROXY', label: 'Trust reverse-proxy headers', kind: 'text', help: 'Set to 1 only behind a proxy you control: it makes forwarded client addresses and secure cookies trusted. Read at startup.', restart: true },
    ],
  },
];

const FIELDS: readonly SettingField[] = INTEGRATION_GROUPS.flatMap((group) => group.fields);
const FIELD_BY_KEY: ReadonlyMap<string, SettingField> = new Map(FIELDS.map((field) => [field.key, field]));
export const INTEGRATION_KEYS: ReadonlySet<string> = new Set(FIELD_BY_KEY.keys());
/** Keys shown as environment-only; an old saved row for one of these is ignored. */
const ENV_ONLY_KEYS: ReadonlySet<string> = new Set(
  INTEGRATION_GROUPS.flatMap((group) => group.envOnly?.fields.map((field) => field.key) ?? []),
);

/** Names that must never be echoed back, or written to an audit row. */
export function isSecretKey(key: string): boolean {
  // A Google iCal link is a secret address: anyone holding it can read the
  // calendar, so it is hidden exactly like a token.
  return /(_TOKEN|_KEY|_SECRET|_ICAL_URL)$/.test(key);
}

const MAX_VALUE = 4000;
const MAX_FIELDS = 200;

type Env = Record<string, string | undefined>;

function readStored(db: DB): Map<string, string> {
  const rows = db
    .query<{ key: string; value: string }, []>('SELECT key, value FROM integration_settings ORDER BY key')
    .all();
  const out = new Map<string, string>();
  for (const row of rows) {
    if (INTEGRATION_KEYS.has(row.key) && row.value !== '') out.set(row.key, row.value);
  }
  return out;
}

/**
 * The values a variable had before this module first overwrote it, so clearing
 * a saved setting hands the variable back to `.env` instead of leaving the old
 * saved value behind in the process environment.
 */
const baselines = new WeakMap<Env, Map<string, string | undefined>>();
const warnedIgnoredRows = new WeakSet<DB>();

/** Say once which old saved rows are now environment-only and ignored. Key names only, never values. */
function warnIgnoredRows(db: DB): void {
  if (warnedIgnoredRows.has(db)) return;
  warnedIgnoredRows.add(db);
  try {
    const rows = db.query<{ key: string }, []>('SELECT key FROM integration_settings ORDER BY key').all();
    const ignored = rows.map((row) => row.key).filter((key) => ENV_ONLY_KEYS.has(key));
    if (ignored.length) {
      console.warn(`[integrations] ignoring saved values that are now environment-only: ${ignored.join(', ')}`);
    }
  } catch {
    // The settings table is not migrated yet.
  }
}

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
 * hand every other offered key back to whatever it was.
 */
export function applyStoredSettings(db: DB, env: Env = process.env): void {
  warnIgnoredRows(db);
  const stored = readStored(db);
  const baseline = baselineFor(env);
  for (const key of INTEGRATION_KEYS) {
    if (!baseline.has(key)) baseline.set(key, env[key]);
    const value = stored.get(key) ?? baseline.get(key);
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
}

export type IntegrationFieldStatus = {
  key: string;
  label: string;
  help: string;
  kind: SettingKind;
  secret: boolean;
  /** True when saving this value takes effect only after a restart. */
  restart: boolean;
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
      ...(group.envOnly ? { envOnly: group.envOnly } : {}),
      fields: group.fields.map((field) => {
        const saved = stored.get(field.key);
        const fromEnv = env[field.key] ?? '';
        const secret = isSecretKey(field.key);
        const source: 'ui' | 'env' | 'unset' = saved ? 'ui' : fromEnv.trim() ? 'env' : 'unset';
        return {
          key: field.key,
          label: field.label,
          help: field.help,
          kind: field.kind,
          secret,
          restart: field.restart === true,
          value:
            secret || source === 'unset'
              ? null
              : field.kind === 'toggle'
                ? (toggleOn(saved ?? fromEnv) ? 'on' : 'off')
                : (saved ?? fromEnv),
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

/** The field a key names; an unknown key is refused without echoing it. */
function fieldFor(key: string): SettingField {
  const field = FIELD_BY_KEY.get(key);
  if (!field) throw badRequest('that is not an integration setting');
  return field;
}

const TOGGLE_ON = new Set(['on', 'true', '1', 'album', 'recent']);
const TOGGLE_OFF = new Set(['off', 'false', '0']);

/** True when a stored or environment value turns a toggle field on. */
function toggleOn(value: string | undefined): boolean {
  return TOGGLE_ON.has((value ?? '').trim().toLowerCase());
}

function cleanValue(field: SettingField, text: string): string {
  if (text.length > MAX_VALUE) throw badRequest(`${field.label} is too long`);
  if (field.kind === 'toggle') {
    const word = text.toLowerCase();
    if (TOGGLE_ON.has(word)) return 'album';
    if (TOGGLE_OFF.has(word)) return 'off';
    throw badRequest(`${field.label}: choose on or off`);
  }
  if (field.key.endsWith('_ICAL_URL')) {
    const checked = googleIcalUrl(text);
    if (!checked) throw badRequest(`${field.label}: ${ICAL_URL_HELP}`);
    return checked;
  }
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
  if (field.kind === 'json') {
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
  const clear: string[] = [];
  const addClear = (key: string): void => {
    if (!clear.includes(key)) clear.push(key);
  };

  if (rawSet !== undefined) {
    if (!rawSet || typeof rawSet !== 'object' || Array.isArray(rawSet)) {
      throw badRequest('settings must be an object of names to values');
    }
    const entries = Object.entries(rawSet as Record<string, unknown>);
    if (entries.length > MAX_FIELDS) throw badRequest('too many settings in one save');
    for (const [key, value] of entries) {
      const field = fieldFor(key);
      if (typeof value !== 'string') throw badRequest(`${key} must be text`);
      const text = value.trim();
      if (text === '') {
        addClear(key);
        continue;
      }
      set[key] = cleanValue(field, text);
    }
  }

  if (rawClear !== undefined) {
    if (!Array.isArray(rawClear)) throw badRequest('clear must be a list of setting names');
    for (const key of rawClear) {
      if (typeof key !== 'string') throw badRequest('clear must be a list of setting names');
      fieldFor(key);
      addClear(key);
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
