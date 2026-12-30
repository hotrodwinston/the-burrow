import { useEffect, useState } from 'react';
import {
  api,
  isRefusal,
  type MapDevice,
  type MapMapping,
  type MapMappingDevice,
  type MapMappingPatch,
  type MapRefreshReport,
  type Person,
} from '../api.ts';
import { kept } from '../kept.ts';
import { Masthead } from '../ui.tsx';
import { MapDeviceGlyph } from './Map.tsx';
import '../map-keeper.css';

/**
 * THE ROOMS DESK — assign each smart home item to a room.
 *
 * The Keeper's Desk has the floor plan for fine placement. This page is the
 * short way there from the family map: one list of every item the house
 * knows, with a room picker on each row. Picking a room keeps the item in
 * the middle of that room so it shows on the family map at once.
 */

export const MAP_KEEPER_PATH = '/map/keeper';

export function canOpenMapKeeper(role: Person['role']): boolean {
  return role === 'admin';
}

const KIND_WORDS: Record<MapDevice['kind'], string> = {
  light: 'Light',
  switch: 'Switch',
  media: 'Media',
  camera: 'Camera',
  door: 'Door',
  motion: 'Motion',
  temp: 'Temperature',
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The rooms desk did not answer.';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The room's name, for notices. */
export function roomLabel(mapping: MapMapping, roomId: string): string | null {
  for (const floor of mapping.floors) {
    const room = floor.rooms.find(({ id }) => id === roomId);
    if (room) return room.label;
  }
  return null;
}

/**
 * The change to send when a room is picked for an item, or null when nothing
 * would change. A room keeps the item at its centre so it is visible on the
 * family map; "No room yet" sends it back to the drawer.
 */
export function roomPatch(
  device: MapMappingDevice,
  mapping: MapMapping,
  roomId: string,
): MapMappingPatch | null {
  if (roomId === '') {
    if (
      device.room === null
      && device.floor === null
      && device.x === null
      && device.y === null
      && device.room_x === null
      && device.room_y === null
    ) return null;
    return {
      entity_id: device.entity_id,
      room: null,
      floor: null,
      x: null,
      y: null,
      room_x: null,
      room_y: null,
    };
  }
  if (device.room === roomId) return null;
  const floor = mapping.floors.find(({ rooms }) => rooms.some((room) => room.id === roomId));
  const room = floor?.rooms.find(({ id }) => id === roomId);
  if (!floor || !room) return null;
  return {
    entity_id: device.entity_id,
    room: room.id,
    floor: floor.floor,
    x: round2(room.cx),
    y: round2(room.cy),
    room_x: null,
    room_y: null,
  };
}

/** Items with no room first, then by floor, room and name. */
export function orderedItems(
  devices: readonly MapMappingDevice[],
  mapping: MapMapping,
): MapMappingDevice[] {
  const where = new Map<string, { floor: number; label: string }>();
  for (const floor of mapping.floors) {
    for (const room of floor.rooms) {
      where.set(room.id, { floor: floor.floor, label: room.label });
    }
  }
  return [...devices].toSorted((left, right) => {
    const a = left.room ? where.get(left.room) : undefined;
    const b = right.room ? where.get(right.room) : undefined;
    if (!a && b) return -1;
    if (a && !b) return 1;
    if (a && b && (a.floor !== b.floor || a.label !== b.label)) {
      return a.floor - b.floor || a.label.localeCompare(b.label);
    }
    return left.display_name.localeCompare(right.display_name)
      || left.entity_id.localeCompare(right.entity_id);
  });
}

export function refreshWord(report: MapRefreshReport): string {
  const parts: string[] = [];
  if (report.inserted > 0) {
    parts.push(`${report.inserted} new ${report.inserted === 1 ? 'item' : 'items'} added`);
  }
  if (report.renamed > 0) {
    parts.push(`${report.renamed} ${report.renamed === 1 ? 'name' : 'names'} updated`);
  }
  if (report.missing.length > 0) {
    parts.push(
      `${report.missing.length} no longer ${report.missing.length === 1 ? 'answers' : 'answer'} the house`,
    );
  }
  return parts.length > 0 ? `${parts.join(', ')}.` : 'The house has nothing new.';
}

export type MapKeeperFilter = 'all' | 'none';

export function MapKeeperView({
  mapping,
  busyEntity = null,
  notice = null,
  refreshing = false,
  onAssign,
  onRefresh,
}: {
  mapping: MapMapping;
  busyEntity?: string | null;
  notice?: string | null;
  refreshing?: boolean;
  onAssign: (device: MapMappingDevice, roomId: string) => void;
  onRefresh?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MapKeeperFilter>('all');
  const needle = query.trim().toLowerCase();
  const ordered = orderedItems(mapping.devices, mapping);
  const noRoom = ordered.filter((device) => device.room === null).length;
  const visible = ordered.filter((device) => (
    (filter === 'all' || device.room === null)
    && (
      needle === ''
      || device.display_name.toLowerCase().includes(needle)
      || device.entity_id.toLowerCase().includes(needle)
    )
  ));
  const busy = busyEntity !== null;

  return (
    <main className="map-keeper">
      <Masthead title="Rooms" sub="the Keeper's desk — assign each smart home item to a room" />
      <div className="map-keeper-stack">
        <div className="map-keeper-head">
          <p className="map-keeper-count" role="status">
            {ordered.length} {ordered.length === 1 ? 'item' : 'items'}
            {' · '}
            {noRoom === 0 ? 'every item has a room' : `${noRoom} with no room yet`}
          </p>
          {onRefresh ? (
            <button
              className="map-keeper-refresh"
              type="button"
              disabled={refreshing || busy}
              onClick={onRefresh}
            >
              {refreshing ? 'Asking the house…' : 'Ask the house'}
            </button>
          ) : null}
        </div>
        {notice ? <p className="map-keeper-notice" role="status">{notice}</p> : null}
        <section className="card map-keeper-filters">
          <label className="map-keeper-search">
            <span>Find an item</span>
            <input
              type="search"
              value={query}
              placeholder="name or entity id…"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          <div className="map-keeper-filter-buttons" role="group" aria-label="Filter items">
            <button
              type="button"
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              All items
            </button>
            <button
              type="button"
              aria-pressed={filter === 'none'}
              onClick={() => setFilter('none')}
            >
              No room yet
            </button>
          </div>
        </section>
        {ordered.length === 0 ? (
          <p className="map-keeper-empty">
            No smart home items yet. Ask the house to bring its items in.
          </p>
        ) : visible.length === 0 ? (
          <p className="map-keeper-empty">No items match.</p>
        ) : (
          <ul className="map-keeper-list">
            {visible.map((device) => (
              <li
                key={device.entity_id}
                className="card map-keeper-row"
                data-entity-id={device.entity_id}
              >
                <div className="map-keeper-item">
                  <span className="map-keeper-kind" aria-hidden="true">
                    <MapDeviceGlyph kind={device.kind} />
                  </span>
                  <span className="map-keeper-copy">
                    <strong>{device.display_name}</strong>
                    <small>
                      {KIND_WORDS[device.kind]} · {device.entity_id}
                      {device.hidden ? ' · hidden from the family map' : ''}
                    </small>
                  </span>
                </div>
                <label className="map-keeper-room">
                  <span>Room</span>
                  <select
                    value={device.room ?? ''}
                    aria-label={`Room for ${device.display_name}`}
                    disabled={busy}
                    onChange={(event) => onAssign(device, event.currentTarget.value)}
                  >
                    <option value="">No room yet</option>
                    {mapping.floors.map((floor) => (
                      <optgroup
                        key={floor.floor}
                        label={floor.floor === 1 ? 'Ground floor' : 'Upstairs'}
                      >
                        {floor.rooms.map((room) => (
                          <option key={room.id} value={room.id}>{room.label}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

export function MapKeeper() {
  const [mapping, setMapping] = useState<MapMapping | null>(() => kept(() => api.mapMapping()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [busyEntity, setBusyEntity] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  function load(): void {
    api.mapMapping()
      .then((next) => setMapping(next))
      .catch((error: unknown) => {
        // A refused page comes down; any other failure keeps what is showing.
        setMapping((current) => (isRefusal(error) ? null : current));
        setNotice(message(error));
      })
      .finally(() => setLoaded(true));
  }

  useEffect(load, []);

  function assign(device: MapMappingDevice, roomId: string): void {
    if (!mapping || busyEntity !== null) return;
    const patch = roomPatch(device, mapping, roomId);
    if (!patch) return;
    const label = roomId === '' ? null : roomLabel(mapping, roomId) ?? roomId;
    setBusyEntity(device.entity_id);
    setNotice(null);
    api.updateMapMapping(patch)
      .then((updated) => {
        setMapping((current) => current
          ? {
              ...current,
              devices: current.devices.map((row) => (
                row.entity_id === updated.entity_id ? updated : row
              )),
            }
          : current);
        setNotice(
          label === null
            ? `${updated.display_name} has no room now.`
            : `${updated.display_name} is now in the ${label}.`,
        );
      })
      .catch((error: unknown) => setNotice(message(error)))
      .finally(() => setBusyEntity(null));
  }

  function refresh(): void {
    if (refreshing || busyEntity !== null) return;
    setRefreshing(true);
    setNotice(null);
    api.refreshMapMapping()
      .then((report) => api.mapMapping().then((next) => {
        setMapping(next);
        setNotice(refreshWord(report));
      }))
      .catch((error: unknown) => setNotice(message(error)))
      .finally(() => setRefreshing(false));
  }

  if (!mapping) {
    return (
      <main className="map-keeper">
        <Masthead title="Rooms" sub="the Keeper's desk — assign each smart home item to a room" />
        <div className="map-keeper-stack">
          <p className="map-keeper-notice" role={notice ? 'alert' : 'status'}>
            {notice ?? 'Opening the item list…'}
          </p>
          {loaded && notice ? (
            <button
              className="map-keeper-action"
              type="button"
              onClick={() => {
                setLoaded(false);
                setNotice(null);
                load();
              }}
            >
              Try again
            </button>
          ) : null}
        </div>
      </main>
    );
  }

  return (
    <MapKeeperView
      mapping={mapping}
      busyEntity={busyEntity}
      notice={notice}
      refreshing={refreshing}
      onAssign={assign}
      onRefresh={refresh}
    />
  );
}
