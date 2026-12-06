/**
 * THE HOUSE's Map, as a modern room dashboard (1920x1080).
 *
 * The old sheet was a parchment survey: a cartouche, spells, an ink key and
 * two hand-drawn floors. This is the same state in a Material-style shell: a
 * slim header, a row of quick actions, and the two floors as grids of room
 * cards. It holds no house state; `WallHouse.tsx` keeps the controller, sends
 * every command, and hands in the one open card.
 *
 * Layout is fixed to the wall's stage so nothing scrolls: the sheet is
 * 1888x998 under THE HOUSE's bar. The header and the quick actions take their
 * own height, and the two floors share the rest side by side, each filling its
 * panel so its rooms always fit.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { IntegrationHealth, MapDevice, MapPanelBlock, MapSpell, MapSpellVerb } from '../../api.ts';
import { WallHealthChip } from '../home/health.tsx';
import { mapSpellVerb } from '../../screens/Map.tsx';
import { WALL_MAP_DRAW_MS, WALL_MAP_WIPE_MS, WALL_MAP_WORDS, type WallMapInk } from './contract.ts';
import { WallMapFloor } from './WallMapFloor.tsx';
import './wall-map.css';

/** The sheet, in stage px: THE HOUSE's body under its slim bar. */
export const WALL_MAP_SHEET = { width: 1888, height: 998 } as const;

/** Kept for the shell's old consumers; the modern sheet has no fold. */
export const WALL_MAP_FOLD_STRIP = 0;
export const WALL_MAP_SIDE_BOX = { left: 0, top: 0, width: WALL_MAP_SHEET.width, height: WALL_MAP_SHEET.height, bound: 'width' as const };
export const WALL_MAP_SIDE_COLUMN = { left: 0, width: 0 } as const;

/** How long the house's reason for a refusal stays on the wall. */
export const WALL_MAP_REFUSAL_MS = 6_000;
/** How long an accepted quick action is confirmed on the wall. */
export const WALL_MAP_CAST_MS = 2_500;

/** A quick action on screen; `n` changes with every accepted one. */
export type WallMapCast = { name: string; n: number };
export type { WallMapAnchor } from './contract.ts';
import type { WallMapAnchor } from './contract.ts';

/** Where an open card sits: the modern sheet centres it over the floors. */
export type WallMapCardPlace = { floor: 1 | 2; anchor?: WallMapAnchor };

type DrawLife = { ink: WallMapInk; round: number; replay: () => void; leave: () => void };

export function useWallMapInk(onHome: () => void): DrawLife {
  const [ink, setInk] = useState<WallMapInk>('in');
  const [round, setRound] = useState(0);
  const timer = useRef<number | null>(null);
  const leaving = useRef(false);
  const home = useRef(onHome);
  home.current = onHome;
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const draw = useCallback(() => {
    clear();
    setInk('in');
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setInk('rest');
    }, WALL_MAP_DRAW_MS);
  }, []);
  useEffect(() => {
    if (!leaving.current) draw();
    return clear;
  }, [draw]);
  const replay = useCallback(() => {
    if (leaving.current) return;
    setRound((n) => n + 1);
    draw();
  }, [draw]);
  const leave = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    clear();
    setInk('out');
    timer.current = window.setTimeout(() => {
      timer.current = null;
      home.current();
    }, WALL_MAP_WIPE_MS);
  }, []);
  return { ink, round, replay, leave };
}

/** Spells on one page row: three fit the quick-actions strip; past three, two and a page turn. */
export function wallMapSpellPages(count: number): number {
  return count <= 3 ? 1 : Math.ceil(count / 2);
}

/** Lit lights on a floor, for its heading. */
export function wallMapLit(state: MapPanelBlock, floor: 1 | 2): number {
  return state.devices.filter((device) => device.floor === floor && device.kind === 'light' && device.state === 'on').length;
}

export type WallMapProps = {
  state: MapPanelBlock;
  busy: ReadonlySet<string>;
  ink: WallMapInk;
  /** Changes on "Draw it again", so the grid's entrance starts over. */
  round: number;
  onReplay: () => void;
  spellBusy: string | null;
  onCast: (spell: MapSpell, verb: MapSpellVerb) => void;
  onLamp: (device: MapDevice) => void;
  onSwitch: (device: MapDevice) => void;
  onCamera: (device: MapDevice, anchor?: WallMapAnchor) => void;
  onMedia: (device: MapDevice, anchor?: WallMapAnchor) => void;
  /** The one open card (music, a camera's still), and where it sits. */
  card: ReactNode;
  cardPlace: WallMapCardPlace | null;
  onCloseCard?: () => void;
  lostLine: string;
  refusalLine: string;
  cast?: WallMapCast | null;
  /** Sample or disconnected house: the sheet's header says so. */
  health?: IntegrationHealth;
};

/** The card's box: centred over the floors, always inside the sheet. */
const CARD_W = 560;
export function wallMapCardAt(_place: WallMapCardPlace, _folded = false): { left: number; top: number } {
  return {
    left: Math.round((WALL_MAP_SHEET.width - CARD_W) / 2),
    top: Math.round((WALL_MAP_SHEET.height - 520) / 2),
  };
}

/** The sheet's scale inside THE HOUSE's body: 1 on the wall; smaller only when the body is. */
export function wallMapFit(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 1;
  return Math.min(1, width / WALL_MAP_SHEET.width, height / WALL_MAP_SHEET.height);
}

const floorName = (floor: 1 | 2) => (floor === 1 ? WALL_MAP_WORDS.floor1 : WALL_MAP_WORDS.floor2);

function QuickActions({
  spells,
  busy,
  leaving,
  onCast,
}: {
  spells: readonly MapSpell[];
  busy: string | null;
  leaving: boolean;
  onCast: (spell: MapSpell, verb: MapSpellVerb) => void;
}) {
  const castable = spells.flatMap((spell) => {
    const verb = mapSpellVerb(spell.entity_id);
    return verb ? [{ spell, verb }] : [];
  });
  const pages = wallMapSpellPages(castable.length);
  const per = pages === 1 ? 3 : 2;
  const [page, setPage] = useState(0);
  const shown = Math.min(page, pages - 1);
  const list = castable.slice(shown * per, shown * per + per);
  if (castable.length === 0) {
    return <p className="wall-map-quiet">No quick actions are set up yet.</p>;
  }
  return (
    <>
      {list.map(({ spell, verb }) => {
        const casting = busy === spell.entity_id;
        return (
          <button
            key={spell.id}
            type="button"
            className="wall-map-action"
            aria-label={`Run ${spell.display_name}`}
            aria-busy={casting}
            disabled={busy !== null || leaving}
            data-wall-map-spell={spell.entity_id}
            onClick={() => onCast(spell, verb)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
            </svg>
            <span>{spell.display_name}</span>
            <em>{casting ? 'running…' : 'run'}</em>
          </button>
        );
      })}
      {pages > 1 ? (
        <button type="button" className="wall-map-action wall-map-action-page" onClick={() => setPage((shown + 1) % pages)}>
          More actions {shown + 1} of {pages}
        </button>
      ) : null}
    </>
  );
}

function CastMoment({ cast }: { cast: WallMapCast }) {
  return (
    <div className="wall-map-cast" role="status" data-wall-map-cast="">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
      <b>{cast.name}</b>
    </div>
  );
}

/**
 * Everything a floor's card heights depend on, and nothing they do not: the rooms on each floor,
 * whether the house gives each one a temperature, and every device's id and name. A device's state,
 * or a motion chip arriving, changes a card's words but not the pack (the floors allow for the
 * chip), so the columns must not be measured again for one.
 */
export function wallMapRoster(state: WallMapProps['state']): string {
  const floors = state.floors
    .map((floor) => `${floor.floor}:${floor.rooms.map((room) => `${room.id}${room.temp === undefined ? '' : '+'}`).join(',')}`)
    .join('|');
  const devices = state.devices.map((device) => `${device.entity_id}~${device.display_name}`).sort().join(',');
  return `${floors}|${devices}`;
}

export function WallMap(props: WallMapProps) {
  const { state, busy, ink, round, onReplay, spellBusy, onCast, card, cardPlace, lostLine, refusalLine, health } = props;
  const fit = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  // Each room card's drawn height, so the floors can pack their columns without leaving a card
  // hanging below the panel. A card's width never changes with the pack, so one measurement holds.
  const [heights, setHeights] = useState<Record<string, number>>({});
  const measuredFor = useRef('');
  const roster = wallMapRoster(state);
  useLayoutEffect(() => {
    const box = fit.current?.parentElement;
    if (!box) return;
    const measure = () => setScale(wallMapFit(box.clientWidth, box.clientHeight));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useLayoutEffect(() => {
    // Once per roster. Remeasuring on every read would re-pack the columns over a chip's words and
    // move cards that nothing structural changed.
    if (measuredFor.current === roster) return;
    measuredFor.current = roster;
    const next: Record<string, number> = {};
    // A device button carries the room id too (the shell finds its opener by it): only the card counts.
    for (const card of sheet.current?.querySelectorAll<HTMLElement>('.wmf-room[data-wmf-room]') ?? []) {
      const floor = card.closest('[data-floor]')?.getAttribute('data-floor') ?? '1';
      next[`${floor}:${card.dataset.wmfRoom ?? ''}`] = card.offsetHeight;
    }
    setHeights(next);
  });
  const cardAt = cardPlace ? wallMapCardAt(cardPlace) : null;
  const cardShown = Boolean(card && cardAt);

  return (
    <div className="wall-map-fit" ref={fit} style={scale === 1 ? undefined : { transform: `scale(${scale})` }}>
      <div
        key={round}
        ref={sheet}
        className="wall-map"
        data-ink={ink}
        data-wall-map-ink={ink}
        role="region"
        aria-label={WALL_MAP_WORDS.cartoucheTitle}
      >
        <header className="wall-map-head">
          <div>
            <p className="wall-map-eyebrow">{WALL_MAP_WORDS.cartoucheTop}</p>
            <h2 className="wall-map-title">{WALL_MAP_WORDS.cartoucheTitle}</h2>
          </div>
          <div className="wall-map-head-meta">
            <p>{WALL_MAP_WORDS.cartoucheSub}</p>
            <WallHealthChip health={health} what="house" />
            <button type="button" className="wall-map-replay" data-wall-map-replay="" onClick={onReplay}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5" /></svg>
              Refresh
            </button>
          </div>
        </header>

        <section className="wall-map-actions" aria-label="Quick actions">
          <h3>Quick actions</h3>
          <QuickActions spells={state.spells} busy={spellBusy} leaving={ink === 'out'} onCast={onCast} />
        </section>

        <div className="wall-map-lines">
          {lostLine ? <p className="wall-map-line wall-map-lost" role="status">{lostLine}</p> : null}
          {refusalLine ? <p className="wall-map-line wall-map-refusal" role="alert" data-wall-map-refusal="">{refusalLine}</p> : null}
        </div>

        <div className="wall-map-floors">
          {([1, 2] as const).map((floor) => {
            const lit = wallMapLit(state, floor);
            const rooms = state.floors.find((entry) => entry.floor === floor)?.rooms.length ?? 0;
            return (
              <section key={floor} className="wall-map-floor-panel" aria-label={floorName(floor)}>
                <header className="wall-map-floor-head" data-wall-map-floor-head={floor}>
                  <h3>{floorName(floor)}</h3>
                  <p>{rooms} {rooms === 1 ? 'room' : 'rooms'} · {lit} {lit === 1 ? 'light' : 'lights'} on</p>
                </header>
                <WallMapFloor
                  floor={floor}
                  state={state}
                  busy={busy}
                  ink={ink}
                  heights={heights}
                  onLamp={props.onLamp}
                  onSwitch={props.onSwitch}
                  onCamera={props.onCamera}
                  onMedia={props.onMedia}
                />
              </section>
            );
          })}
        </div>

        {props.cast ? <CastMoment key={props.cast.n} cast={props.cast} /> : null}

        {cardShown && cardAt ? (
          <>
            <button
              type="button"
              className="wall-map-scrim"
              aria-label="Close"
              tabIndex={-1}
              onClick={() => props.onCloseCard?.()}
            />
            <div className="wall-map-card-place" style={{ left: cardAt.left, top: cardAt.top, width: CARD_W }}>
              {card}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
