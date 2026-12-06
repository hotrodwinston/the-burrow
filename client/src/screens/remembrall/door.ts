import type { Person } from '../../api.ts';
import { remembrallRoute } from './paths.ts';

/**
 * Which Memory a path opens (P10b; ISC-83, ISC-108, ISC-124).
 *
 * After the switch the session says `remembrall: 'decks'` for every family member, and then every
 * Memory path opens the new screens: the nine of paths.ts as themselves, and the pre-switch paths
 * that are gone (`/review`, `/decks/<slug>`, the Illuminator) as the deck list, its address
 * rewritten to `/memory`. No stored October Anki mark can send anyone to the Anki door then.
 *
 * Before the switch it answers null for every path, and App.tsx routes exactly as it always has.
 */
export type RemembrallDoor = { path: string; search: string; replace: string | null };

/** The paths of the old Remembrall that are gone; the switch sends them to the deck list. */
export function oldRemembrallPath(path: string): boolean {
  return path === '/review'
    || path.startsWith('/decks/')
    || path === '/illuminator';
}

export function switchedRemembrall(me: Pick<Person, 'role' | 'remembrall'> | null | undefined): boolean {
  return !!me && me.role !== 'guest' && me.remembrall === 'decks';
}

export function remembrallDoor(path: string, search: string, me: Pick<Person, 'role' | 'remembrall'> | null | undefined): RemembrallDoor | null {
  if (!switchedRemembrall(me) || !oldRemembrallPath(path)) return null;
  if (remembrallRoute(path, search)) return { path, search, replace: null };
  return { path: '/memory', search: '', replace: '/memory' };
}
