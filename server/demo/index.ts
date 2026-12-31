import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from '../db.ts';
import {
  currentHomeAssistant as rawCurrentHomeAssistant,
  sharedHomeAssistant as rawSharedHomeAssistant,
  type HACommandResult,
  type HAForecastDay,
  type HAState,
  type HASync,
  type HomeAssistantClient,
} from '../ha.ts';
import { dayOf, shiftDay, startOfDay, tz } from '../modules/calendar/time.ts';
import type { CalendarFeed } from '../modules/calendar/types.ts';
import { deriveMapKind, houseDisplayName, mapSeedAreas } from '../modules/map/seed.ts';
import { agoWords, type StoredItem } from '../modules/pensieve/items.ts';
import type { LibraryYear } from '../modules/pensieve/sync.ts';

const ROOT = join(import.meta.dir, '../..');
const DEMO_DIR = join(ROOT, 'client/public/demo');
const FIXTURE_STATES_PATH = join(ROOT, 'server/modules/map/fixtures/ha-states.json');

export async function withRequestDemoMode<T>(run: () => Promise<T>): Promise<T> {
  return await run();
}

/**
 * Whether zero-key demo mode is enabled.
 * - Explicit `BURROW_DEMO_MODE=off|0|false` disables demo mode.
 * - Explicit `BURROW_DEMO_MODE=on|1|true` enables demo mode.
 * - When unset: ON by default outside tests, and OFF when `NODE_ENV === 'test'`.
 */
export function isDemoMode(): boolean {
  const raw = process.env.BURROW_DEMO_MODE?.trim().toLowerCase();
  if (raw === 'on' || raw === '1' || raw === 'true') return true;
  if (raw === 'off' || raw === '0' || raw === 'false') return false;
  return process.env.NODE_ENV !== 'test';
}

const hasEnv = (...names: string[]): boolean =>
  names.some((name) => Boolean(process.env[name]?.trim()));

/** Calendar demo mode is active when demo mode is on and no `BURROW_CAL_*` credentials or connected feeds exist. */
export function isCalendarDemo(db?: DB): boolean {
  if (!isDemoMode()) return false;
  if (
    hasEnv(
      'BURROW_CAL_CLIENT_ID',
      'BURROW_CAL_CLIENT_SECRET',
      'BURROW_CAL_FAMILY_REFRESH_TOKEN',
      'BURROW_CAL_FAMILY_CALENDAR_ID',
      'BURROW_CAL_FAMILY_ICAL_URL',
      'BURROW_CAL_WORK_REFRESH_TOKEN',
      'BURROW_CAL_WORK_ICAL_URL',
      'BURROW_CAL_WALL_REFRESH_TOKEN',
    )
  ) {
    return false;
  }
  if (db) {
    try {
      const hasConnectedFeed = db
        .query<{ one: number }, []>("SELECT 1 AS one FROM calendar_feeds WHERE state <> 'not_connected' LIMIT 1")
        .get();
      if (hasConnectedFeed) return false;
      const hasLocalEvent = db
        .query<{ one: number }, []>("SELECT 1 AS one FROM calendar_events WHERE id NOT LIKE 'demo-%' LIMIT 1")
        .get();
      if (hasLocalEvent) return false;
      const hasPublicFeed = db
        .query<{ one: number }, []>('SELECT 1 AS one FROM calendar_public_feeds LIMIT 1')
        .get();
      if (hasPublicFeed) return false;
    } catch {
      // Table not migrated yet
    }
  }
  return true;
}

/** Pensieve demo mode is active when demo mode is on and no `BURROW_IMMICH_*` credentials or stored sync exist. */
export function isPensieveDemo(db?: DB): boolean {
  if (!isDemoMode()) return false;
  if (hasEnv('BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY')) return false;
  if (db) {
    try {
      const hasSync = db.query<{ one: number }, []>('SELECT 1 AS one FROM pensieve_sync LIMIT 1').get();
      if (hasSync) return false;
    } catch {
      // Table not migrated yet
    }
  }
  return true;
}

const hasHaCredentials = (): boolean =>
  Boolean(rawCurrentHomeAssistant()) ||
  hasEnv('BURROW_OPENHAB_URL', 'BURROW_OPENHAB_TOKEN') ||
  hasEnv('BURROW_HASS_URL', 'BURROW_HASS_TOKEN', 'BURROW_HA_URL', 'BURROW_HA_TOKEN');

/** Map & weather demo mode is active when demo mode is on and no openHAB / `BURROW_HA_URL` / `BURROW_HASS_URL` or live client is set. */
export function isMapDemo(): boolean {
  if (!isDemoMode()) return false;
  if (hasHaCredentials()) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 1. Calendar Demo Provider (ISC-15, ISC-18)
// ---------------------------------------------------------------------------

export type DemoCalendarEventRecord = {
  id: string;
  feed_id: 'family' | 'work';
  title: string;
  location: string | null;
  all_day: number;
  start_at: number | null;
  end_at: number | null;
  start_date: string | null;
  end_date: string | null;
};

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

export function demoCalendarEventRecords(at = Date.now(), zone = tz()): DemoCalendarEventRecord[] {
  const today = dayOf(at, zone);
  const tomorrow = shiftDay(today, 1);
  const day2 = shiftDay(today, 2);
  const day3 = shiftDay(today, 3);
  const day4 = shiftDay(today, 4);
  const day5 = shiftDay(today, 5);
  const day6 = shiftDay(today, 6);
  const bday = shiftDay(today, 21);
  const bdayEnd = shiftDay(today, 22);

  const atTime = (day: string, hours: number, minutes = 0) =>
    startOfDay(day, zone) + hours * HOUR_MS + minutes * MIN_MS;

  return [
    {
      id: 'demo-cal-taco',
      feed_id: 'family',
      title: 'Family Taco Night',
      location: 'The Burrow Kitchen',
      all_day: 1,
      start_at: null,
      end_at: null,
      start_date: today,
      end_date: tomorrow,
    },
    {
      id: 'demo-cal-work-review',
      feed_id: 'work',
      title: 'Architecture Review',
      location: 'Study',
      all_day: 0,
      start_at: atTime(today, 9, 0),
      end_at: atTime(today, 10, 0),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-piano',
      feed_id: 'family',
      title: "Maya's Piano Lesson",
      location: 'Oak Street Music Studio',
      all_day: 0,
      start_at: atTime(today, 15, 30),
      end_at: atTime(today, 16, 30),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-soccer',
      feed_id: 'family',
      title: "Leo's Soccer Practice",
      location: 'Meadow Park Field 3',
      all_day: 0,
      start_at: atTime(today, 17, 0),
      end_at: atTime(today, 18, 15),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-dentist',
      feed_id: 'family',
      title: "Sam's Dentist Appointment",
      location: 'Valley Dental',
      all_day: 0,
      start_at: atTime(tomorrow, 10, 30),
      end_at: atTime(tomorrow, 11, 30),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-art',
      feed_id: 'family',
      title: "Nora's Art Club",
      location: 'Community Studio',
      all_day: 0,
      start_at: atTime(tomorrow, 16, 0),
      end_at: atTime(tomorrow, 17, 0),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-library',
      feed_id: 'family',
      title: "Eli's Library Story Time",
      location: 'Town Library',
      all_day: 0,
      start_at: atTime(day2, 10, 0),
      end_at: atTime(day2, 11, 0),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-games',
      feed_id: 'family',
      title: 'Family Board Game Night',
      location: 'Living Room',
      all_day: 0,
      start_at: atTime(day3, 18, 30),
      end_at: atTime(day3, 20, 0),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-camping',
      feed_id: 'family',
      title: 'Weekend Camping Trip',
      location: 'Pine Ridge State Park',
      all_day: 1,
      start_at: null,
      end_at: null,
      start_date: day4,
      end_date: day6,
    },
    {
      id: 'demo-cal-pancakes',
      feed_id: 'family',
      title: 'Sunday Pancake Breakfast',
      location: 'The Burrow Kitchen',
      all_day: 0,
      start_at: atTime(day5, 9, 0),
      end_at: atTime(day5, 10, 30),
      start_date: null,
      end_date: null,
    },
    {
      id: 'demo-cal-bday-maya',
      feed_id: 'family',
      title: "Maya's Birthday",
      location: 'The Burrow',
      all_day: 1,
      start_at: null,
      end_at: null,
      start_date: bday,
      end_date: bdayEnd,
    },
  ];
}

export function demoCalendarFeeds(at: number, workLabel = 'Dad'): CalendarFeed[] {
  const iso = new Date(at).toISOString();
  return [
    {
      id: 'family',
      label: 'Family',
      person: null,
      state: 'connected',
      account_email: 'family@example.com',
      last_synced_at: iso,
      last_error: null,
      stale: false,
    },
    {
      id: 'work',
      label: `${workLabel} · work`,
      person: { id: 'alex', name: workLabel },
      state: 'connected',
      account_email: 'work@example.com',
      last_synced_at: iso,
      last_error: null,
      stale: false,
    },
  ];
}

// ---------------------------------------------------------------------------
// 2. Pensieve Demo Provider (ISC-16, ISC-18)
// ---------------------------------------------------------------------------

export const DEMO_PHOTO_IDS = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
] as const;

export const DEMO_PERSON_IDS = {
  maya: '00000000-0000-4000-8000-000000000201',
  leo: '00000000-0000-4000-8000-000000000202',
  nora: '00000000-0000-4000-8000-000000000203',
  eli: '00000000-0000-4000-8000-000000000204',
} as const;

export function demoPensieveStoredView(at = Date.now()): {
  day: string;
  asOf: string;
  years: { year: number; ago: string; count: number; videos: number; items: StoredItem[]; live?: StoredItem[] }[];
  total: number;
  library: LibraryYear[];
} {
  const day = dayOf(at, tz());
  const thisYear = Number(day.slice(0, 4));
  const monthDay = day.slice(5);
  const asOf = new Date(at).toISOString();

  const item1: StoredItem = {
    id: DEMO_PHOTO_IDS[0],
    kind: 'image',
    takenAt: `${thisYear - 1}-${monthDay}T15:20:00.000Z`,
    year: thisYear - 1,
    w: 960,
    h: 720,
    durationSec: null,
    place: 'Oak Creek Trail',
    people: [
      { id: DEMO_PERSON_IDS.maya, name: 'Maya' },
      { id: DEMO_PERSON_IDS.leo, name: 'Leo' },
    ],
    livePhotoVideoId: '00000000-0000-4000-8000-000000000101',
  };
  const item2: StoredItem = {
    id: DEMO_PHOTO_IDS[1],
    kind: 'image',
    takenAt: `${thisYear - 1}-${monthDay}T19:45:00.000Z`,
    year: thisYear - 1,
    w: 960,
    h: 720,
    durationSec: null,
    place: 'The Burrow Backyard',
    people: [
      { id: DEMO_PERSON_IDS.leo, name: 'Leo' },
      { id: DEMO_PERSON_IDS.nora, name: 'Nora' },
      { id: DEMO_PERSON_IDS.eli, name: 'Eli' },
    ],
    livePhotoVideoId: '00000000-0000-4000-8000-000000000102',
  };
  const item3: StoredItem = {
    id: DEMO_PHOTO_IDS[2],
    kind: 'image',
    takenAt: `${thisYear - 2}-${monthDay}T09:15:00.000Z`,
    year: thisYear - 2,
    w: 960,
    h: 720,
    durationSec: null,
    place: 'The Burrow Kitchen',
    people: [
      { id: DEMO_PERSON_IDS.maya, name: 'Maya' },
      { id: DEMO_PERSON_IDS.eli, name: 'Eli' },
    ],
  };
  const item4: StoredItem = {
    id: DEMO_PHOTO_IDS[3],
    kind: 'image',
    takenAt: `${thisYear - 3}-${monthDay}T18:30:00.000Z`,
    year: thisYear - 3,
    w: 960,
    h: 720,
    durationSec: null,
    place: 'Living Room',
    people: [
      { id: DEMO_PERSON_IDS.maya, name: 'Maya' },
      { id: DEMO_PERSON_IDS.leo, name: 'Leo' },
      { id: DEMO_PERSON_IDS.nora, name: 'Nora' },
    ],
  };

  return {
    day,
    asOf,
    total: 4,
    years: [
      {
        year: thisYear - 1,
        ago: agoWords(1),
        count: 2,
        videos: 0,
        items: [item1, item2],
        live: [item1, item2],
      },
      {
        year: thisYear - 2,
        ago: agoWords(2),
        count: 1,
        videos: 0,
        items: [item3],
        live: [],
      },
      {
        year: thisYear - 3,
        ago: agoWords(3),
        count: 1,
        videos: 0,
        items: [item4],
        live: [],
      },
    ],
    library: [
      { year: thisYear - 1, count: 2 },
      { year: thisYear - 2, count: 1 },
      { year: thisYear - 3, count: 1 },
    ],
  };
}

export function demoPhotoPath(rawId: string): string | null {
  const map: Record<string, string> = {
    [DEMO_PHOTO_IDS[0]]: 'photo-1.jpg',
    [DEMO_PHOTO_IDS[1]]: 'photo-2.jpg',
    [DEMO_PHOTO_IDS[2]]: 'photo-3.jpg',
    [DEMO_PHOTO_IDS[3]]: 'photo-4.jpg',
    'demo-photo-1': 'photo-1.jpg',
    'demo-photo-2': 'photo-2.jpg',
    'demo-photo-3': 'photo-3.jpg',
    'demo-photo-4': 'photo-4.jpg',
  };
  const file = map[rawId];
  if (!file) return null;
  const full = join(DEMO_DIR, file);
  return existsSync(full) ? full : null;
}

export function demoMotionPath(rawId: string): string | null {
  const map: Record<string, string> = {
    [DEMO_PHOTO_IDS[0]]: 'motion-1.mp4',
    [DEMO_PHOTO_IDS[1]]: 'motion-2.mp4',
    '00000000-0000-4000-8000-000000000101': 'motion-1.mp4',
    '00000000-0000-4000-8000-000000000102': 'motion-2.mp4',
    'demo-photo-1': 'motion-1.mp4',
    'demo-photo-2': 'motion-2.mp4',
    'motion-1': 'motion-1.mp4',
    'motion-2': 'motion-2.mp4',
    '1': 'motion-1.mp4',
    '2': 'motion-2.mp4',
  };
  const file = map[rawId];
  if (!file) return null;
  const full = join(DEMO_DIR, file);
  return existsSync(full) ? full : null;
}

export function demoFacePath(rawUser: string): string | null {
  const lower = rawUser.toLowerCase();
  let slug = 'maya';
  if (lower.includes('leo') || lower === DEMO_PERSON_IDS.leo) slug = 'leo';
  else if (lower.includes('nora') || lower === DEMO_PERSON_IDS.nora) slug = 'nora';
  else if (lower.includes('eli') || lower === DEMO_PERSON_IDS.eli) slug = 'eli';
  const full = join(DEMO_DIR, `face-${slug}.jpg`);
  return existsSync(full) ? full : null;
}

export function demoImageResponse(path: string): Response {
  const bytes = readFileSync(path);
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'image/jpeg',
      'content-length': String(bytes.byteLength),
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  });
}

// ---------------------------------------------------------------------------
// 3. Map & Weather In-Memory Home Assistant Demo Provider (ISC-17, ISC-18)
// ---------------------------------------------------------------------------

class InMemoryDemoHomeAssistant {
  private states = new Map<string, HAState>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.states.clear();
    const raw = JSON.parse(readFileSync(FIXTURE_STATES_PATH, 'utf8')) as HAState[];
    for (const s of raw) {
      this.states.set(s.entity_id, structuredClone(s));
    }
  }

  async observeEntities(_entityIds: readonly string[], _signal?: AbortSignal): Promise<boolean> {
    return true;
  }

  reserveCommands(_actor: string, _entityIds: readonly string[]): null {
    return null;
  }

  getState(entityId: string): HAState | undefined {
    const s = this.states.get(entityId);
    if (!s) return undefined;
    const copy = structuredClone(s);
    if (entityId === 'weather.forecast_home') {
      copy.last_updated = new Date(Date.now() - 5_000).toISOString();
    }
    return copy;
  }

  listStates(): HAState[] {
    return Array.from(this.states.values(), (s) => structuredClone(s));
  }

  getStates(): HAState[] {
    return this.listStates();
  }

  getSync(): HASync {
    return {
      mode: 'push',
      fresh: true,
      last_success: new Date().toISOString(),
    };
  }

  async start(): Promise<void> {}
  stop(): void {}

  async callService(
    _actorKey: string,
    entityId: string,
    domain: string,
    service: string,
    serviceData: Record<string, unknown> = {},
  ): Promise<HACommandResult> {
    const nowIso = new Date().toISOString();
    const existing = this.states.get(entityId);

    if (domain === 'light' || domain === 'switch') {
      const current = existing?.state === 'on' ? 'on' : 'off';
      const next =
        service === 'turn_on' ? 'on' : service === 'turn_off' ? 'off' : current === 'on' ? 'off' : 'on';
      const attrs = { ...(existing?.attributes ?? { friendly_name: entityId }) };
      if (next === 'on' && typeof serviceData.brightness === 'number') {
        attrs.brightness = serviceData.brightness;
      } else if (next === 'on' && domain === 'light' && attrs.brightness === undefined) {
        attrs.brightness = 220;
      }
      const nextState: HAState = {
        entity_id: entityId,
        state: next,
        attributes: attrs,
        last_changed: nowIso,
        last_updated: nowIso,
      };
      this.states.set(entityId, nextState);
      return { ok: true, state: structuredClone(nextState) };
    }

    if (domain === 'media_player') {
      const state: HAState = existing ?? {
        entity_id: entityId,
        state: 'idle',
        attributes: {
          friendly_name: 'Speaker',
          volume_level: 0.35,
          is_volume_muted: false,
          group_members: [entityId],
        },
        last_changed: nowIso,
        last_updated: nowIso,
      };

      if (service === 'media_play') {
        state.state = 'playing';
      } else if (service === 'media_pause' || service === 'media_stop') {
        state.state = 'paused';
      } else if (service === 'media_play_pause') {
        state.state = state.state === 'playing' ? 'paused' : 'playing';
      } else if (service === 'media_next_track' || service === 'media_previous_track') {
        state.state = 'playing';
        state.attributes.media_position = 0;
      } else if (service === 'volume_set' && typeof serviceData.volume_level === 'number') {
        state.attributes.volume_level = Math.max(0, Math.min(1, serviceData.volume_level));
      } else if (service === 'volume_up') {
        const cur = typeof state.attributes.volume_level === 'number' ? state.attributes.volume_level : 0.35;
        state.attributes.volume_level = Math.min(1, Number((cur + 0.05).toFixed(2)));
      } else if (service === 'volume_down') {
        const cur = typeof state.attributes.volume_level === 'number' ? state.attributes.volume_level : 0.35;
        state.attributes.volume_level = Math.max(0, Number((cur - 0.05).toFixed(2)));
      } else if (service === 'volume_mute') {
        state.attributes.is_volume_muted = Boolean(serviceData.is_volume_muted);
      } else if (service === 'media_seek' && typeof serviceData.seek_position === 'number') {
        state.attributes.media_position = serviceData.seek_position;
        state.attributes.media_duration = 240;
      } else if (service === 'shuffle_set') {
        state.attributes.shuffle = Boolean(serviceData.shuffle);
      } else if (service === 'repeat_set' && typeof serviceData.repeat === 'string') {
        state.attributes.repeat = serviceData.repeat;
      } else if (service === 'select_source' && typeof serviceData.source === 'string') {
        state.attributes.source = serviceData.source;
        state.state = 'playing';
      } else if (service === 'join') {
        const group = Array.isArray(serviceData.group_members)
          ? (serviceData.group_members as string[])
          : [entityId];
        const all = [entityId, ...group.filter((id) => id !== entityId)];
        for (const memberId of all) {
          const member = this.states.get(memberId);
          if (member) member.attributes.group_members = [...all];
        }
      } else if (service === 'unjoin') {
        for (const [, member] of this.states) {
          const gm = member.attributes.group_members;
          if (Array.isArray(gm) && gm.includes(entityId)) {
            member.attributes.group_members = gm.filter((id) => id !== entityId);
          }
        }
        state.attributes.group_members = [entityId];
      }
      state.last_updated = nowIso;
      this.states.set(entityId, state);
      return { ok: true, state: structuredClone(state) };
    }

    if (domain === 'scene' || domain === 'script' || domain === 'automation') {
      if (entityId === 'scene.movie_time') {
        await this.callService('demo', 'light.living_room_main', 'light', 'turn_on', { brightness: 64 });
        await this.callService('demo', 'light.kitchen_main', 'light', 'turn_off');
      } else if (entityId === 'script.goodnight_house') {
        for (const [id, s] of this.states) {
          if (id.startsWith('light.') && s.state === 'on') {
            await this.callService('demo', id, 'light', 'turn_off');
          }
        }
      } else if (entityId === 'scene.morning_sunshine') {
        await this.callService('demo', 'light.kitchen_main', 'light', 'turn_on', { brightness: 240 });
        await this.callService('demo', 'light.living_room_main', 'light', 'turn_on', { brightness: 220 });
      }
      return { ok: true };
    }

    if (domain === 'remote') {
      const tvId = `media_player.${entityId.slice(entityId.indexOf('.') + 1)}`;
      const tv = this.states.get(tvId);
      if (tv) {
        tv.state = service === 'turn_off' ? 'off' : 'playing';
        tv.last_updated = nowIso;
      }
      return { ok: true };
    }

    if (domain === 'assist_satellite') {
      return { ok: true };
    }

    return { ok: true };
  }

  /**
   * A demo camera's still, in the shape the house client promises (`snapshot`, not the old
   * `cameraSnapshot`), so the wall's camera card opens on a picture instead of a server error.
   */
  async snapshot(_entityId: string): Promise<Response> {
    return demoImageResponse(join(DEMO_DIR, 'photo-1.jpg'));
  }

  async stream(_entityId: string): Promise<Response> {
    const jpg = new Uint8Array(readFileSync(join(DEMO_DIR, 'photo-1.jpg')));
    const boundary = 'frame';
    const header = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.byteLength}\r\n\r\n`,
    );
    const footer = new TextEncoder().encode('\r\n');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(header);
        controller.enqueue(jpg);
        controller.enqueue(footer);
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': `multipart/x-mixed-replace; boundary=${boundary}` } });
  }

  async weatherForecasts(
    _entityId: string,
  ): Promise<HAForecastDay[]> {
    return demoWeatherForecastDays();
  }

  async artwork(_entityId: string): Promise<Response> {
    return demoImageResponse(join(DEMO_DIR, 'photo-3.jpg'));
  }
}

export function demoWeatherForecastDays(
  at = Date.now(),
): HAForecastDay[] {
  const today = dayOf(at, tz());
  const conditions = ['sunny', 'partlycloudy', 'sunny', 'cloudy', 'sunny'] as const;
  const highs = [72, 75, 74, 68, 71];
  const lows = [54, 56, 55, 51, 53];
  return conditions.map((condition, idx) => ({
    datetime: `${shiftDay(today, idx)}T12:00:00Z`,
    condition,
    temperature: highs[idx]!,
    templow: lows[idx]!,
  }));
}

let sharedDemoHA: InMemoryDemoHomeAssistant | null = null;

export function demoHomeAssistant(): HomeAssistantClient {
  if (!sharedDemoHA) sharedDemoHA = new InMemoryDemoHomeAssistant();
  return sharedDemoHA as unknown as HomeAssistantClient;
}

export function resetDemoState(): void {
  sharedDemoHA?.reset();
}

export function currentMapHomeAssistant(): HomeAssistantClient | undefined {
  return rawCurrentHomeAssistant() ?? (isMapDemo() ? demoHomeAssistant() : undefined);
}

export async function sharedMapHomeAssistant(): Promise<HomeAssistantClient | undefined> {
  if (isMapDemo()) return demoHomeAssistant();
  return await rawSharedHomeAssistant().catch(() => rawCurrentHomeAssistant());
}

// ---------------------------------------------------------------------------
// In-memory placed Map entities & spells when `map_entities` / `map_spells` are empty in SQLite
// ---------------------------------------------------------------------------

export type DemoMapEntityRow = {
  entity_id: string;
  room: string | null;
  floor: number | null;
  x: number | null;
  y: number | null;
  kind: 'light' | 'switch' | 'media' | 'camera' | 'door' | 'motion' | 'temp';
  display_name: string;
  hidden: number;
  placed_by: string | null;
  updated_at: string;
  hero: number;
  room_x: number | null;
  room_y: number | null;
  named_by: string | null;
  drive_by: 'adults' | 'all';
};

export type DemoMapSpellRow = {
  id: number;
  entity_id: string;
  display_name: string;
  glyph: string;
  sort: number;
  cast_by: 'adults' | 'all';
  zone: string | null;
};

const DEMO_SPELLS: readonly DemoMapSpellRow[] = [
  {
    id: 1,
    entity_id: 'scene.movie_time',
    display_name: 'Movie Time',
    glyph: '🎬',
    sort: 1,
    cast_by: 'all',
    zone: 'living',
  },
  {
    id: 2,
    entity_id: 'script.goodnight_house',
    display_name: 'Goodnight House',
    glyph: '🌙',
    sort: 2,
    cast_by: 'all',
    zone: null,
  },
  {
    id: 3,
    entity_id: 'scene.morning_sunshine',
    display_name: 'Morning Sunshine',
    glyph: '☀️',
    sort: 3,
    cast_by: 'all',
    zone: null,
  },
];

let cachedDemoEntities: DemoMapEntityRow[] | null = null;

export function demoMapEntities(visibleOnly = false): DemoMapEntityRow[] {
  if (!cachedDemoEntities) {
    const client = demoHomeAssistant();
    const states = client.getStates();
    const areas = mapSeedAreas();
    const areaByEntity = new Map<string, string>();
    const norm = (v: string) =>
      v.trim().toLowerCase().replaceAll(/[^a-z0-9]+/g, '_').replaceAll(/^_+|_+$/g, '');
    const AREA_TO_ROOM: Record<string, string> = {
      kitchen: 'kitchen',
      living_room: 'living',
      dining_room: 'dining',
      entry: 'entry',
      study: 'study',
      pantry: 'pantry',
      guest_bathroom: 'guest-bath',
      front_porch: 'porch',
      garage: 'garage',
      stairs: 'stairs1',
      upstairs_hall: 'hallway',
      primary_bedroom: 'master',
      primary_bath: 'master-bath',
      kids_room_1: 'kids-1',
      kids_room_2: 'kids-2',
      family_bath: 'bath',
      laundry: 'laundry',
      playroom: 'playroom',
    };
    for (const [areaName, ids] of Object.entries(areas)) {
      const roomId = AREA_TO_ROOM[norm(areaName)];
      if (roomId) {
        for (const id of ids) areaByEntity.set(id, roomId);
      }
    }
    const ROOM_FLOORS: Record<string, number> = {
      kitchen: 1, living: 1, dining: 1, entry: 1, study: 1, pantry: 1,
      'guest-bath': 1, porch: 1, garage: 1, stairs1: 1,
      hallway: 2, master: 2, 'master-bath': 2, 'kids-1': 2, 'kids-2': 2,
      bath: 2, laundry: 2, playroom: 2, stairs2: 2,
    };
    const cameraRoom = (entityId: string): string | null => {
      const objectId = entityId.slice(entityId.indexOf('.') + 1);
      if (objectId === 'starter_porch' || objectId.startsWith('starter_porch_')
        || objectId === 'backyard' || objectId.startsWith('backyard_')) return 'porch';
      if (objectId === 'starter_kitchen' || objectId.startsWith('starter_kitchen_')) return 'kitchen';
      if (objectId.startsWith('starter_dining') || objectId.startsWith('dining')) return 'dining';
      if (objectId === 'starter_stairs' || objectId.startsWith('starter_stairs_')) return 'stairs1';
      if (objectId === 'starter_entry' || objectId.startsWith('starter_entry_')) return 'entry';
      if (objectId === 'starter_hallway' || objectId.startsWith('starter_hallway_')) return 'hallway';
      if (objectId === 'kids_room_1' || objectId.startsWith('kids_room_1_')) return 'kids-1';
      if (objectId === 'playroom' || objectId.startsWith('playroom_')
        || objectId === 'study' || objectId.startsWith('study_')) return 'playroom';
      return null;
    };

    const rows: DemoMapEntityRow[] = [];
    for (const state of states) {
      const kind = deriveMapKind(state);
      if (!kind) continue;
      const roomId = (kind === 'camera' ? cameraRoom(state.entity_id) : null)
        ?? areaByEntity.get(state.entity_id) ?? null;
      const floor = roomId ? ROOM_FLOORS[roomId] ?? null : null;
      rows.push({
        entity_id: state.entity_id,
        room: roomId && floor !== null ? roomId : null,
        floor: roomId && floor !== null ? floor : null,
        x: null,
        y: null,
        kind,
        display_name: houseDisplayName(state),
        hidden: 0,
        placed_by: null,
        updated_at: '2026-11-01T12:00:00.000Z',
        hero: kind === 'light' || kind === 'media' ? 1 : 0,
        room_x: null,
        room_y: null,
        named_by: null,
        drive_by: 'all',
      });
    }
    cachedDemoEntities = rows.sort(
      (a, b) =>
        (a.floor ?? 9) - (b.floor ?? 9)
        || (a.room ?? '').localeCompare(b.room ?? '')
        || a.display_name.localeCompare(b.display_name)
        || a.entity_id.localeCompare(b.entity_id),
    );
  }
  return visibleOnly
    ? cachedDemoEntities.filter((r) => r.hidden === 0 && r.room !== null && r.floor !== null)
    : [...cachedDemoEntities];
}

export function demoMapSpells(): DemoMapSpellRow[] {
  return [...DEMO_SPELLS];
}
