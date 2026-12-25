/**
 * THE PINNED HOUSEHOLD ACTIONS — the front page's shortcut row.
 *
 * The map module already carries the household's scenes, scripts and
 * automations ("spells" in the Rooms language), and the wall can already cast
 * them there. This row puts the first few on the home board, so Goodnight or
 * All lights off is one tap from the front page instead of Rooms, find, tap.
 *
 * It draws nothing at all when the house has no castable scene, when the map
 * block is withheld, or when every spell belongs to a grown-up (the panel's map
 * block already applies the wall's cast_by filter, so this row never widens it).
 *
 * The row is a place at the right foot of the stage, under the photo: 536 by
 * 64, four buttons of equal width, 20 px words and 64 px hit targets.
 */
import { useCallback, useEffect, useState } from 'react';
import type { MapSpell, MapSpellVerb } from '../../api.ts';
import { api } from '../../api.ts';
import { mapSpellVerb } from '../../screens/Map.tsx';
import './pinned.css';

/** The most actions the row draws before the rest stay behind Rooms. */
export const PINNED_MAX = 4;
/** How long a button keeps its "Sent" word before it says its name again. */
export const PINNED_SENT_MS = 2_500;
/** How long a refusal stays on the button. */
export const PINNED_REFUSED_MS = 5_000;

export type PinnedCast = { spell: MapSpell; verb: MapSpellVerb };

/**
 * The spells this row may draw: only ones the wall knows how to cast (the same
 * verb rule the Rooms strip uses), in the house's own order, at most four.
 */
export function pinnedSpells(spells: readonly MapSpell[] | null | undefined, max: number = PINNED_MAX): PinnedCast[] {
  if (!spells?.length) return [];
  const cap = Math.max(0, Math.min(PINNED_MAX, max));
  const cast: PinnedCast[] = [];
  for (const spell of spells) {
    if (cast.length >= cap) break;
    const verb = mapSpellVerb(spell.entity_id);
    if (verb) cast.push({ spell, verb });
  }
  return cast;
}

export type CastOutcome = { ok: true } | { ok: false; said: string };

/**
 * Cast one spell and say plainly what happened. The wall's spell route is the
 * only thing this calls: the same route, the same refusal text, as Rooms.
 */
export async function castPinned(
  spell: MapSpell,
  verb: MapSpellVerb,
  cast: (entityId: string, verb: MapSpellVerb) => Promise<unknown> = api.panelCastMapSpell,
): Promise<CastOutcome> {
  try {
    await cast(spell.entity_id, verb);
    return { ok: true };
  } catch (error) {
    return { ok: false, said: error instanceof Error && error.message ? error.message : 'That scene would not answer.' };
  }
}

type Busy = { entity: string; phase: 'casting' | 'sent' | 'refused'; said?: string };
type Say = { phase: 'saying' | 'said' | 'refused'; said?: string };

/**
 * The pinned row, or nothing at all. When the house can speak (`announceText`
 * is the sentence to say), one of the four slots is the announcement button,
 * so the row never grows past four 64 px targets.
 */
export function PinnedActions({ spells, announceText = null }: { spells: readonly MapSpell[] | null | undefined; announceText?: string | null }) {
  const pinned = pinnedSpells(spells, announceText ? PINNED_MAX - 1 : PINNED_MAX);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [say, setSay] = useState<Say | null>(null);

  // One timer while a word is showing, so the button returns to its name.
  useEffect(() => {
    if (!busy) return;
    const wait = busy.phase === 'refused' ? PINNED_REFUSED_MS : PINNED_SENT_MS;
    const stop = window.setTimeout(() => setBusy(null), wait);
    return () => window.clearTimeout(stop);
  }, [busy]);

  useEffect(() => {
    if (!say) return;
    const wait = say.phase === 'refused' ? PINNED_REFUSED_MS : PINNED_SENT_MS;
    const stop = window.setTimeout(() => setSay(null), wait);
    return () => window.clearTimeout(stop);
  }, [say]);

  const speak = useCallback(async () => {
    if (!announceText || say?.phase === 'saying') return;
    setSay({ phase: 'saying' });
    try {
      const response = await fetch('/api/panel/announce', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: announceText }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setSay({ phase: 'refused', said: body?.message ?? 'The house could not speak.' });
        return;
      }
      setSay({ phase: 'said' });
    } catch {
      setSay({ phase: 'refused', said: 'The house could not speak.' });
    }
  }, [announceText, say?.phase]);

  const run = useCallback(async ({ spell, verb }: PinnedCast) => {
    if (busy?.phase === 'casting') return;
    setBusy({ entity: spell.entity_id, phase: 'casting' });
    const outcome = await castPinned(spell, verb);
    setBusy(outcome.ok
      ? { entity: spell.entity_id, phase: 'sent' }
      : { entity: spell.entity_id, phase: 'refused', said: outcome.said });
  }, [busy?.phase]);

  if (pinned.length === 0 && !announceText) return null;

  return (
    <div className="wall-pinned" role="group" aria-label="Quick actions" data-wall-pinned-count={pinned.length + (announceText ? 1 : 0)}>
      {pinned.map((item) => {
        const mine = busy?.entity === item.spell.entity_id ? busy : null;
        const casting = mine?.phase === 'casting';
        const sent = mine?.phase === 'sent';
        const refused = mine?.phase === 'refused';
        const words = casting ? 'Sending…' : sent ? 'Sent' : refused ? 'Not sent' : item.spell.display_name;
        return (
          <button
            key={item.spell.id}
            type="button"
            className={`wall-pinned-action${casting ? ' wall-pinned-busy' : ''}${sent ? ' wall-pinned-sent' : ''}${refused ? ' wall-pinned-refused' : ''}`}
            data-wall-pinned={item.spell.entity_id}
            aria-busy={casting}
            aria-label={refused ? `Not sent: ${item.spell.display_name}. ${mine?.said ?? ''}` : `Run ${item.spell.display_name}`}
            title={refused ? mine?.said : item.spell.display_name}
            disabled={busy?.phase === 'casting'}
            onClick={() => void run(item)}
          >
            <span className="wall-pinned-glyph" aria-hidden="true">{item.spell.glyph}</span>
            <span className="wall-pinned-words">{words}</span>
          </button>
        );
      })}
      {announceText ? (
        <button
          type="button"
          className={`wall-pinned-action wall-pinned-announce${say?.phase === 'saying' ? ' wall-pinned-busy' : ''}${say?.phase === 'said' ? ' wall-pinned-sent' : ''}${say?.phase === 'refused' ? ' wall-pinned-refused' : ''}`}
          data-wall-announce="dinner"
          aria-busy={say?.phase === 'saying'}
          aria-label={say?.phase === 'refused' ? `Not said. ${say.said ?? ''}` : 'Say that dinner is ready'}
          title={announceText}
          disabled={say?.phase === 'saying'}
          onClick={() => void speak()}
        >
          <svg className="wall-pinned-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7" /></svg>
          <span className="wall-pinned-words">{say?.phase === 'saying' ? 'Saying…' : say?.phase === 'said' ? 'Said' : say?.phase === 'refused' ? 'Not said' : 'Say dinner'}</span>
        </button>
      ) : null}
      <span className="wall-pinned-say" aria-live="polite">
        {busy?.phase === 'refused' ? busy.said : ''}
        {say?.phase === 'refused' ? say.said : ''}
      </span>
    </div>
  );
}
