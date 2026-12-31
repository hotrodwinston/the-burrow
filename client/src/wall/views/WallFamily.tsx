/**
 * FAMILY (ISC-21, ISC-29, ISC-32): the tasks board for every child, ticking
 * behind each child's own PIN. One page, so it never scrolls (ISC-2).
 *
 * The tasks board stays mounted, because it is also how the wall hears Zone
 * Mode: while a session runs or holds its ending the board is the scoreboard,
 * it takes the whole stage, and the bar steps aside (ISC-85), as the old
 * page's `.is-zone` did.
 */
import { useMemo, useState, useSyncExternalStore } from 'react';
import { TasksWall } from '../../screens/TasksWall.tsx';
import { zoneWallScreen, type ZoneWallScreen } from '../../zone-mode.ts';
import type { WallPanel } from '../contract.ts';
import { WallViewBar } from './WallViewBar.tsx';
import type { WallAutoView } from './auto-view.ts';

/**
 * The shell's Zone Mode reader while the wall runs it (useWallAutoView hands
 * it over): the one reader FAMILY's scoreboard draws from, so the scoreboard is
 * up as soon as the takeover is, however FAMILY was opened (ISC-192).
 */
let shellZone: WallAutoView | null = null;
export function shareWallZone(auto: WallAutoView | null): void { shellZone = auto; }
const noShell = () => () => {};

/** That reader as TasksWall takes one; null where no shell runs (a render outside the wall), and TasksWall reads for itself. */
function useWallZone() {
  const auto = shellZone;
  const reading = useSyncExternalStore(auto?.subscribe ?? noShell, () => auto?.reading() ?? null, () => auto?.reading() ?? null);
  return useMemo(() => (auto && reading ? { ...reading, refresh: () => { void auto.poll(); }, accept: auto.accept } : null), [auto, reading]);
}

export function WallFamily({
  panel,
  panelAsked = 0,
  reload,
  onHome,
  focusPerson,
}: {
  panel: WallPanel;
  /** When the read that brought `panel` was asked (answer-order.ts); the tasks board shows its snapshot only when it is the newer. */
  panelAsked?: number;
  reload: () => Promise<void>;
  onHome: () => void;
  focusPerson: string | null;
}) {
  const blocks = panel.blocks;
  const [zone, setZone] = useState<ZoneWallScreen['kind']>('normal');
  const reader = useWallZone();
  // The scoreboard draws from the shell's reader, not from the panel's tasks block, so while that reader holds a session
  // the board mounts with no block too (the panel not answered yet, failed, or withheld as another day's); TasksWall then
  // reads the board itself and says what waits for it.
  // Zone Mode belongs to the house assistant setup: with no assistant endpoint the wall does not run it.
  const zoneEnabled = panel.assistant?.configured !== false;
  const readerOn = zoneEnabled && reader !== null && zoneWallScreen(reader.view, Date.now() + reader.skew).kind !== 'normal';
  const board = Boolean(blocks.tasks) || readerOn;
  // What the mounted board last reported; an unmounted board reports nothing, so it holds no takeover.
  const kind = board ? zone : 'normal';
  const zoneOn = kind !== 'normal';
  return (
    <div className={`wall-family${zoneOn ? ' is-zone' : ''}`} data-zone={kind}>
      {zoneOn ? null : <WallViewBar door="family" onHome={onHome} />}
      <div className="wall-view-body wall-family-tasks">
        {board ? (
          <TasksWall
            initial={blocks.tasks}
            hosted
            zoneEnabled={zoneEnabled}
            zone={reader}
            initialAsked={panelAsked}
            focusPerson={focusPerson}
            onTicked={() => { void reload(); }}
            onZoneScreen={setZone}
          />
        ) : <p className="wall-pane-empty">No task lists are on the wall today.</p>}
      </div>
    </div>
  );
}
