import type { ReactNode } from 'react';
import { WALL_DOCK, type WallDoor } from '../contract.ts';
import { AskButton } from '../ask/Ask.tsx';

const ICONS: Record<WallDoor, ReactNode> = {
  day: <svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="10" width="34" height="31" rx="4" /><path d="M7 19h34M16 6v8M32 6v8M15 27h6M27 27h6M15 34h6" /></svg>,
  family: <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 40S7 30 7 18a9 9 0 0 1 17-4 9 9 0 0 1 17 4c0 12-17 22-17 22z" /><path d="M17 22l5 5 9-10" /></svg>,
  house: <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M6 23L24 8l18 15M11 20v20h26V20M20 40V29h8v11" /><path d="M33 12V8" /></svg>,
  grocery: <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M7 17h34l-4 21H11z" /><path d="M16 17l8-10 8 10" /><path d="M19 25v6M29 25v6" /></svg>,
};

/**
 * The dock: big doors, left to right, each with a word label (ISC-28):
 * Today, Family, Ask, Rooms and Groceries. The third is the Ask door, which
 * replaced the local voice satellite's Pat button: the satellite ships only as
 * reference scripts, so its tile answered nothing on a house that never built
 * it. `pat` is still accepted so the shell keeps its shape; the dock no longer
 * draws it. Groceries opens the house's shopping list from the panel's board.
 */
export function Dock({ onDoor, pat, ask = false }: { onDoor: (door: WallDoor) => void; pat: ReactNode; ask?: boolean }) {
  void pat;
  // The Ask door exists only while the house has an assistant configured.
  // Switched off (or never set up) it is not drawn at all, and the three
  // ordinary doors share the dock evenly.
  const doors = WALL_DOCK.filter((door) => door.id !== 'pat' || ask);
  return (
    <nav className="wall-dock" data-wall-card="dock" aria-label="The wall's doors">
      {doors.map((door) => door.id === 'pat'
        ? <div key={door.id} className="wall-door-slot wall-door-slot-pat"><AskButton /></div>
        : (
          <div key={door.id} className="wall-door-slot">
            <button type="button" className="wall-door" data-wall-door={door.id} onClick={() => onDoor(door.id)}>
              {ICONS[door.id]}
              <span className="wall-door-words"><b>{door.label}</b><span>{door.sub}</span></span>
            </button>
          </div>
        ))}
    </nav>
  );
}
