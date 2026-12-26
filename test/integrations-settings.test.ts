import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken, mintableScopes } from '../server/auth.ts';
import { collectExport } from '../server/export.ts';
import { assistantChatConfig, assistantStatus, assistantVoiceConfig } from '../server/assistant.ts';
import { resetSharedHomeAssistant } from '../server/ha.ts';
import {
  INTEGRATION_GROUPS,
  applyStoredSettings,
  integrationStatus,
  readIntegrationChange,
  saveIntegrationSettings,
} from '../server/integrations.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { calendarLaneRunning, dormantReason, stopCalendar } from '../server/modules/calendar/sync.ts';
import { pensieveLaneRunning, stopPensieve, syncPensieve } from '../server/modules/pensieve/sync.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { fakeImmich } from './fixtures/pensieve-immich.ts';

type App = ReturnType<typeof createApp>;
type Env = Record<string, string | undefined>;

let tmp: string;

function freshApp(): App {
  return createApp(join(tmp, `${rid('integrations')}.sqlite`));
}

/** A session row the way the household UI carries one. */
function sessionFor(app: App, name: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const id = sha256(raw);
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId(name),
      new Date().toISOString(),
      new Date(Date.now() + 86_400_000).toISOString(),
      'integrations-test',
    );
  return `${COOKIE}=${raw}`;
}

function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function field(status: ReturnType<typeof integrationStatus>, key: string) {
  return status.groups.flatMap((group) => group.fields).find((entry) => entry.key === key)!;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-integrations-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  resetSharedHomeAssistant();
});

describe('stored settings win, and hand the key back when removed', () => {
  test('a saved value overrides .env and applying again is stable', () => {
    const app = freshApp();
    const env: Env = { BURROW_OPENHAB_URL: 'http://from-env:8080', BURROW_OPENHAB_TOKEN: 'env-token' };

    saveIntegrationSettings(
      app.db,
      { set: { BURROW_OPENHAB_URL: 'http://from-ui:8080' }, clear: [] },
      env,
    );
    expect(env.BURROW_OPENHAB_URL).toBe('http://from-ui:8080');
    expect(env.BURROW_OPENHAB_TOKEN).toBe('env-token'); // untouched, still from .env

    applyStoredSettings(app.db, env);
    expect(env.BURROW_OPENHAB_URL).toBe('http://from-ui:8080');
  });

  test('clearing a saved value restores what .env had before the UI overwrote it', () => {
    const app = freshApp();
    const env: Env = { BURROW_IMMICH_URL: 'http://env-immich:2283' };
    saveIntegrationSettings(app.db, { set: { BURROW_IMMICH_URL: 'http://ui-immich:2283' }, clear: [] }, env);
    expect(env.BURROW_IMMICH_URL).toBe('http://ui-immich:2283');

    saveIntegrationSettings(app.db, { set: {}, clear: ['BURROW_IMMICH_URL'] }, env);
    expect(env.BURROW_IMMICH_URL).toBe('http://env-immich:2283');
  });

  test('clearing a value with no .env behind it removes the variable entirely', () => {
    const app = freshApp();
    const env: Env = {};
    saveIntegrationSettings(app.db, { set: { BURROW_ASSISTANT_KEY: 'abc' }, clear: [] }, env);
    expect(env.BURROW_ASSISTANT_KEY).toBe('abc');
    saveIntegrationSettings(app.db, { set: {}, clear: ['BURROW_ASSISTANT_KEY'] }, env);
    expect('BURROW_ASSISTANT_KEY' in env).toBe(false);
  });
});

describe('the status payload never carries a secret', () => {
  test('a stored token reports set + source, and no value at all', () => {
    const app = freshApp();
    const env: Env = {};
    saveIntegrationSettings(
      app.db,
      { set: { BURROW_OPENHAB_URL: 'http://house:8080', BURROW_OPENHAB_TOKEN: 'super-secret-token' }, clear: [] },
      env,
    );
    const status = integrationStatus(app.db, env);
    const token = field(status, 'BURROW_OPENHAB_TOKEN');
    const url = field(status, 'BURROW_OPENHAB_URL');

    expect(token.secret).toBe(true);
    expect(token.set).toBe(true);
    expect(token.source).toBe('ui');
    expect(token.value).toBeNull();
    expect(url.value).toBe('http://house:8080');

    expect(JSON.stringify(status)).not.toContain('super-secret-token');
  });

  test('an unset field says so, and a .env value is reported as coming from the environment', () => {
    const app = freshApp();
    const status = integrationStatus(app.db, { BURROW_ANNOUNCE_ENTITY: 'text.kitchen_speaker' });
    expect(field(status, 'BURROW_ANNOUNCE_ENTITY').source).toBe('env');
    expect(field(status, 'BURROW_ANNOUNCE_ENTITY').value).toBe('text.kitchen_speaker');
    expect(field(status, 'BURROW_OPENHAB_URL').source).toBe('unset');
    expect(field(status, 'BURROW_OPENHAB_URL').set).toBe(false);
  });
});

describe('validation', () => {
  const change = (body: unknown) => () => readIntegrationChange(body);

  test('rejects an unknown key', () => {
    expect(change({ set: { BURROW_NOT_A_SETTING: 'x' } })).toThrow();
  });

  test('rejects a URL without a scheme', () => {
    expect(change({ set: { BURROW_OPENHAB_URL: 'openhab.local:8080' } })).toThrow();
  });

  test('rejects a non-http scheme', () => {
    expect(change({ set: { BURROW_OPENHAB_URL: 'file:///etc/passwd' } })).toThrow();
  });

  test('rejects item overrides that are not a JSON object', () => {
    expect(change({ set: { BURROW_OPENHAB_ITEMS: '[1,2]' } })).toThrow();
    expect(change({ set: { BURROW_OPENHAB_ITEMS: '{oops' } })).toThrow();
  });

  test('rejects an empty save', () => {
    expect(change({ set: {}, clear: [] })).toThrow();
  });

  test('trims values and treats a blank url or text value as a clear', () => {
    const url = readIntegrationChange({ set: { BURROW_OPENHAB_URL: '   ' } });
    expect(url).toEqual({ set: {}, clear: ['BURROW_OPENHAB_URL'] });
    const parsed = readIntegrationChange({
      set: { BURROW_OPENHAB_TOKEN: '  token-value  ', BURROW_ASSISTANT_MODEL: '   ' },
    });
    expect(parsed.set).toEqual({ BURROW_OPENHAB_TOKEN: 'token-value' });
    expect(parsed.clear).toEqual(['BURROW_ASSISTANT_MODEL']);
  });
});

describe('the Keeper\'s Desk routes', () => {
  test('saving as the keeper applies the value and writes an audit row without the secret', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const alex = sessionFor(app, 'Alex');
    const before = {
      url: process.env.BURROW_OPENHAB_URL,
      token: process.env.BURROW_OPENHAB_TOKEN,
    };

    try {
      const saved = await app.fetch(
        req('/api/admin/integrations', {
          method: 'PUT',
          cookie: alex,
          body: {
            set: {
              BURROW_OPENHAB_URL: 'http://ui-house:8080',
              BURROW_OPENHAB_TOKEN: 'ui-secret-token',
            },
          },
        }),
      );
      expect(saved.status).toBe(200);
      const payload = await saved.json();
      expect(JSON.stringify(payload)).not.toContain('ui-secret-token');

      // The running process now answers the house with the saved endpoint.
      expect(process.env.BURROW_OPENHAB_URL).toBe('http://ui-house:8080');
      expect(process.env.BURROW_OPENHAB_TOKEN).toBe('ui-secret-token');

      const read = await app.fetch(req('/api/admin/integrations', { cookie: alex }));
      expect(read.status).toBe(200);
      expect(JSON.stringify(await read.json())).not.toContain('ui-secret-token');

      const auditRow = app.db
        .query<{ action: string; meta: string }, []>(
          "SELECT action, meta FROM audit_log WHERE action = 'admin.integrations.set' ORDER BY at DESC LIMIT 1",
        )
        .get();
      expect(auditRow?.action).toBe('admin.integrations.set');
      expect(auditRow?.meta).toContain('BURROW_OPENHAB_URL');
      expect(auditRow?.meta).not.toContain('ui-secret-token');
    } finally {
      app.db.query('DELETE FROM integration_settings').run();
      applyStoredSettings(app.db);
      resetSharedHomeAssistant();
      if (before.url === undefined) delete process.env.BURROW_OPENHAB_URL;
      else process.env.BURROW_OPENHAB_URL = before.url;
      if (before.token === undefined) delete process.env.BURROW_OPENHAB_TOKEN;
      else process.env.BURROW_OPENHAB_TOKEN = before.token;
    }
  });

  test('a family member cannot read or write the settings', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const nora = sessionFor(app, 'Nora');

    const read = await app.fetch(req('/api/admin/integrations', { cookie: nora }));
    expect(read.status).not.toBe(200);

    const write = await app.fetch(
      req('/api/admin/integrations', {
        method: 'PUT',
        cookie: nora,
        body: { set: { BURROW_OPENHAB_URL: 'http://nope:8080' } },
      }),
    );
    expect(write.status).not.toBe(200);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM integration_settings').get()?.n).toBe(0);
  });

  test('saving an iCal link starts the mirroring lane that boot could not start', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const alex = sessionFor(app, 'Alex');
    const key = 'BURROW_CAL_FAMILY_ICAL_URL';
    const link = 'https://calendar.google.com/calendar/ical/family%40example.com/private-abc123/basic.ics';
    const before = process.env[key];

    try {
      // Nothing configured at boot: the lane is dormant, so no timer exists.
      expect(dormantReason()).not.toBeNull();
      expect(calendarLaneRunning()).toBe(false);

      const response = await app.fetch(
        req('/api/admin/integrations', {
          method: 'PUT',
          cookie: alex,
          body: { set: { [key]: link } },
        }),
      );
      expect(response.status).toBe(200);

      // The save let the lane decide again, and it now has a feed to mirror.
      expect(dormantReason()).toBeNull();
      expect(calendarLaneRunning()).toBe(true);
    } finally {
      stopCalendar();
      app.db.query('DELETE FROM integration_settings').run();
      applyStoredSettings(app.db);
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  });

  test('saving Immich credentials starts the photo lane that boot could not start', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const alex = sessionFor(app, 'Alex');
    const keys = ['BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY'] as const;
    const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) delete process.env[key];
    const fake = fakeImmich({ key: 'K', assets: [] });

    try {
      // Nothing configured at boot: the lane is dormant, so no timer exists.
      expect(pensieveLaneRunning(app.db)).toBe(false);

      const response = await app.fetch(
        req('/api/admin/integrations', {
          method: 'PUT',
          cookie: alex,
          body: { set: { BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: 'K' } },
        }),
      );
      expect(response.status).toBe(200);

      // The save let the lane decide again, and the first poll runs at once.
      expect(pensieveLaneRunning(app.db)).toBe(true);
      expect((await syncPensieve(app.db)).result).toBe('synced');
      expect(app.db.query("SELECT as_of FROM pensieve_sync WHERE kind = 'today'").get()).toBeTruthy();
    } finally {
      stopPensieve(app.db);
      fake.stop();
      app.db.query('DELETE FROM integration_settings').run();
      applyStoredSettings(app.db);
      for (const key of keys) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key]!;
      }
    }
  });

  test('a rejected value changes nothing', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const alex = sessionFor(app, 'Alex');
    const response = await app.fetch(
      req('/api/admin/integrations', {
        method: 'PUT',
        cookie: alex,
        body: { set: { BURROW_OPENHAB_URL: 'not-a-url' } },
      }),
    );
    expect(response.status).toBe(400);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM integration_settings').get()?.n).toBe(0);
  });
});

describe('security', () => {
  test('the widest token that can exist cannot read or write the settings', async () => {
    const app = freshApp();
    seedUsers(app.db);
    // Every mintable scope, bound to an enabled Keeper — the widest token the
    // system can produce. `*` and `admin` are deliberately not mintable.
    const widest = mintToken(app.db, 'probe-agent', mintableScopes(), userId('Alex'));

    const read = await app.fetch(req('/api/admin/integrations', { bearer: widest.token }));
    expect(read.status).toBe(403);

    const write = await app.fetch(
      req('/api/admin/integrations', {
        method: 'PUT',
        bearer: widest.token,
        body: { set: { BURROW_OPENHAB_URL: 'http://agent:8080' } },
      }),
    );
    expect(write.status).toBe(403);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM integration_settings').get()?.n).toBe(0);
  });

  test('a refused unknown key is not echoed back to the caller', () => {
    const hostile = 'BURROW_'.padEnd(500, 'X');
    let message = '';
    try {
      readIntegrationChange({ set: { [hostile]: 'x' } });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('not an integration setting');
    expect(message).not.toContain(hostile);
    expect(message.length).toBeLessThan(120);
  });

  test('a saved token never reaches an export file', () => {
    const app = freshApp();
    seedUsers(app.db);
    saveIntegrationSettings(
      app.db,
      { set: { BURROW_OPENHAB_TOKEN: 'export-must-not-carry-this' }, clear: [] },
      {},
    );
    const files = collectExport(app.db);
    expect(files.length).toBeGreaterThan(0);
    expect(JSON.stringify(files)).not.toContain('export-must-not-carry-this');
  });

  test('the database file that holds the tokens is owner-only', () => {
    const path = join(tmp, `${rid('mode')}.sqlite`);
    createApp(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe('the page covers the whole house', () => {
  const touched = [
    'BURROW_HASS_URL',
    'BURROW_HASS_TOKEN',
    'BURROW_ASSISTANT_STT_URL',
    'BURROW_ASSISTANT_TTS_URL',
    'BURROW_ASSISTANT',
  ];
  const scrub = () => {
    for (const key of touched) delete process.env[key];
    resetSharedHomeAssistant();
  };

  test('Home Assistant, speech and the household extras are all offered', () => {
    const keys = new Set(INTEGRATION_GROUPS.flatMap((group) => group.fields.map((entry) => entry.key)));
    for (const key of [
      'BURROW_HASS_URL',
      'BURROW_HASS_TOKEN',
      'BURROW_WEATHER_ENTITY',
      'BURROW_OWM_API_KEY',
      'BURROW_OWM_CITY',
      'BURROW_OWM_UNITS',
      'BURROW_ASSISTANT_STT_URL',
      'BURROW_ASSISTANT_STT_MODEL',
      'BURROW_ASSISTANT_TTS_URL',
      'BURROW_ASSISTANT_TTS_MODEL',
      'BURROW_ASSISTANT_VOICE',
      'BURROW_OPENAI_KEY',
      'BURROW_ANTHROPIC_KEY',
      'BURROW_GEMINI_KEY',
      'BURROW_TZ',
      'BURROW_DEMO_MODE',
      'BURROW_WALL_NETS',
      'BURROW_TRUST_PROXY',
      'BURROW_ALLOWED_HOSTS',
      'BURROW_HOUSE_NAME',
      'BURROW_DINNER_SCRIPT',
      'BURROW_ZONE_MODE_SCRIPT',
      'BURROW_WALL_SATELLITE',
      'BURROW_NEW_PER_DAY',
      'BURROW_PENSIEVE_POLL_MS',
      'BURROW_CAL_FAMILY_ICAL_URL',
      'BURROW_CAL_WORK_ICAL_URL',
    ]) {
      expect(keys.has(key)).toBe(true);
    }
  });

  test('Google Calendar offers only the iCal setup; OAuth and mirror settings stay in the compose file', () => {
    const calendar = INTEGRATION_GROUPS.find((group) => group.id === 'calendar')!;
    expect(calendar.fields.map((entry) => entry.key)).toEqual([
      'BURROW_CAL_FAMILY_ICAL_URL',
      'BURROW_CAL_WORK_ICAL_URL',
    ]);
    const envOnly = calendar.envOnly!;
    expect(envOnly.title).toContain('Compose file only');
    expect(envOnly.fields.map((entry) => entry.key)).toEqual([
      'BURROW_CAL_CLIENT_ID',
      'BURROW_CAL_CLIENT_SECRET',
      'BURROW_CAL_FAMILY_CLIENT_ID',
      'BURROW_CAL_FAMILY_CLIENT_SECRET',
      'BURROW_CAL_FAMILY_REFRESH_TOKEN',
      'BURROW_CAL_FAMILY_CALENDAR_ID',
      'BURROW_CAL_WORK_CLIENT_ID',
      'BURROW_CAL_WORK_CLIENT_SECRET',
      'BURROW_CAL_WORK_REFRESH_TOKEN',
      'BURROW_CAL_WORK_CALENDAR_ID',
      'BURROW_CAL_WORK_PERSON',
      'BURROW_CAL_WORK_LABEL',
      'BURROW_CAL_WALL_ACCOUNT',
      'BURROW_CAL_WALL_CLIENT_ID',
      'BURROW_CAL_WALL_CLIENT_SECRET',
      'BURROW_CAL_WALL_REFRESH_TOKEN',
      'BURROW_CAL_POLL_MS',
    ]);
    for (const entry of envOnly.fields) {
      expect(entry.help.length, `${entry.key} says what it does`).toBeGreaterThan(10);
      expect(() => readIntegrationChange({ set: { [entry.key]: 'x' } })).toThrow('not an integration setting');
    }
    for (const file of ['docker-compose.yml', 'docker-compose.portainer.yml']) {
      const compose = readFileSync(join(import.meta.dir, '..', file), 'utf8');
      for (const key of [...calendar.fields, ...envOnly.fields].map((entry) => entry.key)) {
        expect(compose, `${file} passes ${key}`).toContain(`${key}: \${${key}:-}`);
      }
    }
    const status = integrationStatus(freshApp().db);
    const group = status.groups.find((entry) => entry.id === 'calendar')!;
    expect(group.fields.map((entry) => entry.key)).toEqual([
      'BURROW_CAL_FAMILY_ICAL_URL',
      'BURROW_CAL_WORK_ICAL_URL',
    ]);
    expect(group.envOnly?.fields.find((entry) => entry.key === 'BURROW_CAL_POLL_MS')?.help).toContain('300000');
  });

  test('old saved OAuth rows no longer override the compose environment', () => {
    const app = freshApp();
    const env: Env = { BURROW_CAL_CLIENT_ID: 'from-compose' };
    app.db
      .query('INSERT INTO integration_settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('BURROW_CAL_CLIENT_ID', 'old-ui-value', new Date().toISOString());
    applyStoredSettings(app.db, env);
    expect(env.BURROW_CAL_CLIENT_ID).toBe('from-compose');
  });

  test('every offered field passes its own validation', () => {
    for (const entry of INTEGRATION_GROUPS.flatMap((group) => group.fields)) {
      const value =
        entry.key.endsWith('_ICAL_URL')
          ? 'https://calendar.google.com/calendar/ical/family%40example.com/private-abc123/basic.ics'
          : entry.kind === 'url'
            ? 'http://example.local:8080'
            : entry.kind === 'json'
              ? '{}'
              : entry.kind === 'toggle'
                ? 'on'
                : 'x';
      expect(() => readIntegrationChange({ set: { [entry.key]: value } })).not.toThrow();
    }
  });

  test('only the values read at startup carry the restart badge', () => {
    const app = freshApp();
    const status = integrationStatus(app.db);
    expect(field(status, 'BURROW_TRUST_PROXY').restart).toBe(true);
    expect(field(status, 'BURROW_NEW_PER_DAY').restart).toBe(true);
    expect(field(status, 'BURROW_PENSIEVE_POLL_MS').restart).toBe(true);
    expect(field(status, 'BURROW_HASS_URL').restart).toBe(false);
    expect(field(status, 'BURROW_ASSISTANT_STT_URL').restart).toBe(false);
    expect(field(status, 'BURROW_TZ').restart).toBe(false);
  });

  test('the photo fallback album is a toggle that stores the album mode', () => {
    const app = freshApp();
    const env: Env = {};
    const before = field(integrationStatus(app.db, env), 'BURROW_PENSIEVE_FALLBACK');
    expect(before.kind).toBe('toggle');
    expect(before.value).toBe(null);

    saveIntegrationSettings(
      app.db,
      readIntegrationChange({ set: { BURROW_PENSIEVE_FALLBACK: 'on' } }),
      env,
    );
    expect(env.BURROW_PENSIEVE_FALLBACK).toBe('album');
    expect(field(integrationStatus(app.db, env), 'BURROW_PENSIEVE_FALLBACK').value).toBe('on');

    saveIntegrationSettings(
      app.db,
      readIntegrationChange({ set: { BURROW_PENSIEVE_FALLBACK: 'off' } }),
      env,
    );
    expect(env.BURROW_PENSIEVE_FALLBACK).toBe('off');
    expect(field(integrationStatus(app.db, env), 'BURROW_PENSIEVE_FALLBACK').value).toBe('off');

    expect(() => readIntegrationChange({ set: { BURROW_PENSIEVE_FALLBACK: 'sometimes' } })).toThrow(
      'choose on or off',
    );
  });

  test('a saved Home Assistant endpoint becomes the house transport', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const cookie = sessionFor(app, 'Alex');
    const saved = await app.fetch(
      req('/api/admin/integrations', {
        method: 'PUT',
        cookie,
        body: {
          set: { BURROW_HASS_URL: 'http://127.0.0.1:9', BURROW_HASS_TOKEN: 'hass-secret' },
        },
      }),
    );
    expect(saved.status).toBe(200);

    const status = integrationStatus(app.db);
    expect(field(status, 'BURROW_HASS_URL').value).toBe('http://127.0.0.1:9');
    expect(field(status, 'BURROW_HASS_URL').source).toBe('ui');
    // The token is stored, and never handed back.
    expect(field(status, 'BURROW_HASS_TOKEN').set).toBe(true);
    expect(field(status, 'BURROW_HASS_TOKEN').value).toBe(null);
    expect(JSON.stringify(status)).not.toContain('hass-secret');

    const doctor = (await (
      await app.fetch(req('/api/admin/house/openhab', { cookie }))
    ).json()) as { transport: string };
    expect(doctor.transport).toBe('home-assistant');

    scrub();
  });

  test('openHAB still wins when both transports are configured', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const cookie = sessionFor(app, 'Alex');
    await app.fetch(
      req('/api/admin/integrations', {
        method: 'PUT',
        cookie,
        body: {
          set: {
            BURROW_HASS_URL: 'http://127.0.0.1:9',
            BURROW_HASS_TOKEN: 'hass-secret',
            BURROW_OPENHAB_URL: 'http://127.0.0.1:9',
            BURROW_OPENHAB_TOKEN: 'oh-secret',
          },
        },
      }),
    );
    const doctor = (await (
      await app.fetch(req('/api/admin/house/openhab', { cookie }))
    ).json()) as { transport: string };
    expect(doctor.transport).toBe('openhab');

    scrub();
  });

  test('speech endpoints turn the voice on, and the off switch turns it off', async () => {
    const app = freshApp();
    seedUsers(app.db);
    const cookie = sessionFor(app, 'Alex');
    const save = (set: Record<string, string>) =>
      app.fetch(req('/api/admin/integrations', { method: 'PUT', cookie, body: { set } }));

    await save({
      BURROW_ASSISTANT_URL: 'http://127.0.0.1:9/v1',
      BURROW_ASSISTANT_STT_URL: 'http://127.0.0.1:9/stt/v1',
      BURROW_ASSISTANT_TTS_URL: 'http://127.0.0.1:9/tts/v1',
    });
    expect(assistantStatus()).toEqual({ configured: true, voice: true });
    expect(assistantVoiceConfig()?.sttBase).toBe('http://127.0.0.1:9/stt/v1');
    expect(assistantVoiceConfig()?.ttsBase).toBe('http://127.0.0.1:9/tts/v1');

    await save({ BURROW_ASSISTANT: 'off' });
    expect(assistantStatus()).toEqual({ configured: false, voice: false });
    expect(assistantChatConfig()).toBe(null);

    scrub();
    delete process.env.BURROW_ASSISTANT_URL;
  });
});
