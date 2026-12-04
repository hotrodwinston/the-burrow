/**
 * THE HOUSE ANNOUNCEMENT — say one sentence on the household's speakers.
 *
 * A Google Home house already reaches its speakers through openHAB (or Home
 * Assistant), so the Burrow does not talk to Google at all: it commands ONE
 * text entity the household nominated, and whatever rule or integration they
 * already have speaks it. Works with no GPU, no model, no microphone.
 *
 *   BURROW_ANNOUNCE_ENTITY=text.kitchen_speaker   # an openHAB String item, or
 *                                                 # a Home Assistant text entity
 *
 * On openHAB the id is mapped like every other entity: `text.kitchen_speaker`
 * is the item `KitchenSpeaker` unless `BURROW_OPENHAB_ITEMS` says otherwise.
 *
 * PRIVACY: the sentence is never logged, and no target, URL or token ever
 * appears in a response. Only `text.*` targets are accepted, so this route can
 * never become a general-purpose command channel into the house.
 */
import { HttpError, badRequest } from './lib/http.ts';
import { sharedHomeAssistant } from './ha.ts';

/** The most one announcement may carry; a spoken line is far under this. */
export const MAX_ANNOUNCE_CHARS = 240;

/** The target, when configured and sane. Anything else counts as not configured. */
export function announceTarget(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.BURROW_ANNOUNCE_ENTITY?.trim();
  if (!raw) return null;
  return /^text\.[a-z0-9_]+$/.test(raw) ? raw : null;
}

/** What the wall and the Keeper's desk may know: only whether it can speak. */
export function announceStatus(env: Record<string, string | undefined> = process.env): { configured: boolean } {
  return { configured: announceTarget(env) !== null };
}

/**
 * One sentence, cleaned for speech: composed Unicode, no control characters,
 * no run of spaces. Nothing else is rewritten — the household's own words are
 * not ours to paraphrase.
 */
export function cleanAnnouncement(input: unknown): string {
  if (typeof input !== 'string') throw badRequest('what should the house say?');
  const clean = input
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) throw badRequest('what should the house say?');
  if (clean.length > MAX_ANNOUNCE_CHARS) throw badRequest('that is too long to say');
  return clean;
}

/** The little of the house client this needs, so a test can hand it a fake. */
export type Announcer = { announce: (target: string, text: string) => Promise<void> };

function unavailable(): HttpError {
  return new HttpError(503, 'The house has no speaker set up to announce.', 'announce_unavailable');
}

/** Say it. One line, no history, no storage. */
export async function announce(
  text: unknown,
  env: Record<string, string | undefined> = process.env,
  house?: Announcer,
): Promise<{ ok: true }> {
  const target = announceTarget(env);
  if (!target) throw unavailable();
  const clean = cleanAnnouncement(text);
  const client = house ?? ((await sharedHomeAssistant()) as Announcer | undefined);
  if (!client) throw unavailable();
  try {
    await client.announce(target, clean);
  } catch {
    throw new HttpError(502, 'The house could not speak right now.', 'announce_failed');
  }
  return { ok: true };
}
