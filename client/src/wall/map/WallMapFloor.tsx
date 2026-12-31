/**
 * One floor of the wall's Map as a modern, simple grid of room cards.
 *
 * The old sheet drew the house as an iron-gall plan on parchment: ribbons,
 * candles, footprints and dogs over a traced painting. This draws the same
 * state as a Material-style grid of rooms: each room is a card carrying its
 * name, its temperature when the house gives one, and one large control per
 * device. There is no plan art and nothing is positioned over a painting.
 *
 * The cards are packed into balanced columns rather than a fixed row grid. A
 * room with five devices no longer stretches every card beside it, and the
 * tall rooms each take a column of their own while the short rooms fill in
 * under them, so the floor fills whatever height its panel has and the lowest
 * card is never cut off. The shell measures each card once it is drawn and
 * hands the heights in, so the pack follows the real heights of the names and
 * controls rather than a guess.
 *
 * Behaviour is unchanged: every mark a finger presses is still an HTML
 * <button> at least 64 px, it names the device and what a press does, it is
 * disabled until the ink rests and while its own command is out, and it hands
 * the shell the same callback and the same device.
 */
import type { ReactElement } from 'react';
import type { MapDevice } from '../../api.ts';
import type { WallMapFloorProps } from './contract.ts';
import './wall-map-floor.css';

export type { WallMapFloorProps, WallMapAnchor } from './contract.ts';

/** The order a room's controls are read in: lights first, then the rest. */
const KIND_ORDER: Record<string, number> = {
  light: 0,
  switch: 1,
  media: 2,
  camera: 3,
  door: 4,
};

const CONTROL_KINDS = new Set(['light', 'switch', 'media', 'camera', 'door']);

const isControl = (device: MapDevice) => CONTROL_KINDS.has(device.kind);

/** A device's state in the house's own words, never a colour alone. */
function stateWord(device: MapDevice): string {
  if (device.kind === 'media') {
    if (device.state === 'playing') return 'playing';
    if (device.state === 'paused') return 'paused';
    if (device.state === 'standby' || device.state === 'off') return 'off';
  }
  if (device.kind === 'camera') return device.state === 'unavailable' ? 'out of reach' : 'ready';
  if (device.kind === 'door') return device.extra?.open ? 'open' : 'closed';
  if (device.state === 'unavailable') return 'out of reach';
  return device.state;
}

/** What a press does, in words, for the screen reader. */
function actionLabel(device: MapDevice): string {
  const state = stateWord(device);
  if (device.kind === 'light' || device.kind === 'switch') {
    return `${device.display_name}: ${state}. Press to turn it ${device.state === 'on' ? 'off' : 'on'}`;
  }
  if (device.kind === 'camera') return `${device.display_name}: ${state}. Press to look through it`;
  if (device.kind === 'door') return `${device.display_name}: ${state}`;
  return `${device.display_name}: ${state}. Press to open what is playing`;
}

/**
 * One drawn mark per kind, in the same simple line language as the rest of the
 * dashboard: a bulb, a power symbol, a speaker, a camera, a door.
 */
export function DeviceIcon({ kind }: { kind: MapDevice['kind'] }): ReactElement {
  if (kind === 'light') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5.9 1.1.9 1.8V16h5.2v-.3c0-.7.3-1.3.9-1.8A6 6 0 0 0 12 3z" />
      </svg>
    );
  }
  if (kind === 'switch') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v9" />
        <path d="M6.4 6.4a8 8 0 1 0 11.2 0" />
      </svg>
    );
  }
  if (kind === 'media') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9h4l6-4v14l-6-4H4z" />
        <path d="M17 9a4 4 0 0 1 0 6" />
      </svg>
    );
  }
  if (kind === 'camera') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="6" width="13" height="12" rx="2" />
        <path d="M16 10l5-3v10l-5-3z" />
      </svg>
    );
  }
  if (kind === 'door') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 21V4h10l4 3v14z" />
        <path d="M11 12h.01" />
      </svg>
    );
  }
  if (kind === 'motion') {
    return (
      <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 18c3-8 13-8 16 0M8 18c2-5 6-5 8 0" />
      </svg>
    );
  }
  return (
    <svg className="wmf-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

type RoomRow = {
  id: string;
  label: string;
  temp?: number;
  motionRecent?: boolean;
  /** The house reports motion here, so this card can grow a "Someone is about" chip. */
  hasMotion: boolean;
  devices: MapDevice[];
};

/**
 * How much taller a card gets when its motion chip appears: one line of the meta row, plus the row
 * itself when the room had nothing there before. Measured at 26-28 px on the wall's own type; 30
 * leaves a margin.
 */
const CHIP_ALLOWANCE = 30;

function roomRows(state: WallMapFloorProps['state'], floor: number): RoomRow[] {
  const rooms = state.floors.find((entry) => entry.floor === floor)?.rooms ?? [];
  const onFloor = state.devices.filter((device) => device.floor === floor);
  const known = new Set(rooms.map((room) => room.id));
  const motionRooms = new Set(onFloor.filter((device) => device.kind === 'motion').map((device) => device.room));
  const rows: RoomRow[] = rooms.map((room) => ({
    id: room.id,
    label: room.label,
    temp: room.temp,
    motionRecent: room.motionRecent,
    hasMotion: motionRooms.has(room.id),
    devices: onFloor
      .filter((device) => device.room === room.id && isControl(device))
      .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)),
  }));
  // Devices the house has not placed in a room still deserve a control of
  // their own: they collect in one tile at the end rather than disappearing.
  const elsewhere = onFloor.filter((device) => (
    isControl(device) && (device.room === null || !known.has(device.room))
  ));
  if (elsewhere.length) {
    rows.push({ id: 'elsewhere', label: 'Elsewhere', hasMotion: false, devices: elsewhere });
  }
  return rows;
}

/**
 * Split the rooms into `columns` columns, each as short as it can be: the
 * tallest rooms are placed first, each in the currently shortest column, so a
 * room with five devices stands beside four others instead of pushing a whole
 * row down. Each column keeps the house's own room order.
 */
export function wallMapColumns<T>(items: readonly T[], columns: number, height: (item: T) => number): T[][] {
  const count = Math.max(1, Math.min(Math.floor(columns), items.length || 1));
  const buckets: T[][] = Array.from({ length: count }, () => []);
  const totals = buckets.map(() => 0);
  const order = new Map(items.map((item, index) => [item, index]));
  const tallestFirst = [...items].sort((a, b) => height(b) - height(a) || (order.get(a) ?? 0) - (order.get(b) ?? 0));
  for (const item of tallestFirst) {
    let pick = 0;
    for (let index = 1; index < buckets.length; index += 1) {
      if (totals[index]! < totals[pick]!) pick = index;
    }
    buckets[pick]!.push(item);
    totals[pick]! += height(item);
  }
  for (const bucket of buckets) bucket.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return buckets;
}

/** Five columns fit the sheet's floor panel; a small house with fewer rooms uses one column per room. */
const FLOOR_COLUMNS = 5;

export function WallMapFloor(props: WallMapFloorProps): ReactElement {
  const { floor, state, busy, ink } = props;
  const rest = ink === 'rest';
  const rows = roomRows(state, floor);
  const columns = Math.max(1, Math.min(FLOOR_COLUMNS, rows.length));
  // Pack against the tallest a card can be, not the height it happens to have: a room with a motion
  // sensor gets room for its "Someone is about" chip now, so the chip can arrive later without
  // pushing the card past the panel or shuffling the columns. A card's real height comes from the
  // shell once it is drawn; until then a device count is a good guess (64-78 px a device, about
  // 60 px of head and padding).
  const packHeight = (room: RoomRow) => (props.heights?.[`${floor}:${room.id}`] ?? 60 + room.devices.length * 76)
    + (room.hasMotion && !room.motionRecent ? CHIP_ALLOWANCE : 0);
  const packed = wallMapColumns(rows, columns, packHeight);

  const send = (device: MapDevice) => {
    if (device.kind === 'light') props.onLamp(device);
    else if (device.kind === 'switch' || device.kind === 'door') props.onSwitch(device);
    else if (device.kind === 'camera') props.onCamera(device);
    else if (device.kind === 'media') props.onMedia(device);
  };

  const card = (room: RoomRow) => (
    <section key={room.id} className="wmf-room" data-wmf-room={room.id}>
      <header className="wmf-room-head">
        <h4 className="wmf-room-name">{room.label}</h4>
      </header>
      <div className="wmf-room-meta">
        {room.temp !== undefined ? <span className="wmf-room-temp">{Math.round(room.temp)}°</span> : null}
        {room.motionRecent ? <span className="wmf-room-chip">Someone is about</span> : null}
        {room.devices.length === 0 ? <span className="wmf-room-chip">No devices</span> : null}
      </div>
      <div className="wmf-room-devices">
        {room.devices.map((device) => {
          const isBusy = busy.has(device.entity_id);
          const on = device.state === 'on' || device.state === 'playing' || device.extra?.open === true;
          return (
            <button
              key={device.entity_id}
              type="button"
              className={`wmf-device${on ? ' is-on' : ''}${isBusy ? ' is-busy' : ''}`}
              data-wmf-devices={device.entity_id}
              data-wmf-room={room.id}
              aria-label={actionLabel(device)}
              aria-pressed={device.kind === 'light' || device.kind === 'switch' ? on : undefined}
              aria-busy={isBusy || undefined}
              disabled={!rest || isBusy}
              onClick={() => send(device)}
            >
              <span className="wmf-device-name">{device.display_name}</span>
              <span className="wmf-device-state">
                <DeviceIcon kind={device.kind} />
                {stateWord(device)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );

  return (
    <div
      className={`wmf wmf-ink-${ink}`}
      data-floor={floor}
      data-wmf-orientation={props.orientation ?? 'upright'}
    >
      <div className="wmf-grid">
        {packed.map((bucket, index) => (
          <div className="wmf-col" key={index}>
            {bucket.map(card)}
          </div>
        ))}
      </div>
    </div>
  );
}
