/**
 * WHAT THE WALL IS ACTUALLY SHOWING.
 *
 * Every module falls back to an in-memory demo provider when its credentials
 * are missing, so a house whose openHAB link quietly broke looks exactly like a
 * healthy one — with the wrong lights. This module answers, per integration,
 * whether the panel's data is live, demo, or not connected at all, so the wall
 * can say so where the data is drawn.
 *
 * PRIVACY: a mode and a short note only. No URL, token, or item name ever
 * leaves this module.
 */
import type { DB } from './db.ts';
import { isCalendarDemo, isDemoMode, isMapDemo, isMusicDemo, isPensieveDemo } from './demo/index.ts';

export type IntegrationMode = 'live' | 'demo' | 'off';

export type IntegrationHealth = {
  mode: IntegrationMode;
  /** A short, safe line for the wall: what is missing, never how to reach it. */
  note?: string;
};

export type PanelHealth = {
  /** The house itself: openHAB or Home Assistant (rooms, lights, weather). */
  home: IntegrationHealth;
  calendar: IntegrationHealth;
  /** Pensieve photos and faces (Immich). */
  photos: IntegrationHealth;
  music: IntegrationHealth;
};

const has = (...names: string[]): boolean =>
  names.some((name) => Boolean(process.env[name]?.trim()));

const demo = (): IntegrationHealth => ({ mode: 'demo', note: 'sample data' });
const live = (): IntegrationHealth => ({ mode: 'live' });
const off = (note: string): IntegrationHealth => ({ mode: 'off', note });

/** True when the house has credentials at all, whichever transport it speaks. */
function houseConfigured(): boolean {
  return has('BURROW_OPENHAB_URL', 'BURROW_HASS_URL', 'BURROW_HA_URL');
}

function calendarConfigured(db: DB): boolean {
  if (
    has(
      'BURROW_CAL_CLIENT_ID',
      'BURROW_CAL_CLIENT_SECRET',
      'BURROW_CAL_FAMILY_REFRESH_TOKEN',
      'BURROW_CAL_FAMILY_CALENDAR_ID',
      'BURROW_CAL_WORK_REFRESH_TOKEN',
      'BURROW_CAL_WALL_REFRESH_TOKEN',
    )
  ) {
    return true;
  }
  try {
    return Boolean(
      db.query<{ one: number }, []>("SELECT 1 AS one FROM calendar_feeds WHERE state <> 'not_connected' LIMIT 1").get(),
    );
  } catch {
    return false;
  }
}

function photosConfigured(db: DB): boolean {
  if (has('BURROW_IMMICH_URL')) return true;
  try {
    return Boolean(db.query<{ one: number }, []>('SELECT 1 AS one FROM pensieve_sync LIMIT 1').get());
  } catch {
    return false;
  }
}

function musicConfigured(): boolean {
  return has('BURROW_MUSIC_ASSISTANT_URL');
}

/**
 * The wall's per-integration status. Demo mode has to be deliberately off
 * (`BURROW_DEMO_MODE=off`) before a missing provider reads as "not connected":
 * until then the wall really is serving the demo house, and says so.
 */
export function panelHealth(db: DB): PanelHealth {
  const demoOn = isDemoMode();

  const home: IntegrationHealth = isMapDemo()
    ? demo()
    : houseConfigured()
      ? live()
      : demoOn
        ? demo()
        : off('the house is not connected');

  const calendar: IntegrationHealth = isCalendarDemo(db)
    ? demo()
    : calendarConfigured(db)
      ? live()
      : demoOn
        ? demo()
        : off('the calendar is not connected');

  const photos: IntegrationHealth = isPensieveDemo(db)
    ? demo()
    : photosConfigured(db)
      ? live()
      : demoOn
        ? demo()
        : off('the photos are not connected');

  const music: IntegrationHealth = isMusicDemo()
    ? demo()
    : musicConfigured()
      ? live()
      : demoOn
        ? demo()
        : off('the speakers are not connected');

  return { home, calendar, photos, music };
}
