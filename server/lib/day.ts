/**
 * The family's day, not UTC's.
 *
 * Shared by the server files that read a local house day (Mail, the Keeper's
 * Desk activity weeks, the assistant).
 */
import { dayOf } from '../modules/calendar/time.ts';

/** `2026-07-27`. A 9pm evening counts as today; a 1am one does not count as tomorrow. */
export function dayKey(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return dayOf(d.getTime());
}
