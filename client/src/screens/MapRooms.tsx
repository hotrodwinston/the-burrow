import { useEffect, useState } from 'react';
import {
  api,
  isRefusal,
  type MapFloor,
  type MapMapping,
  type MapRoom,
} from '../api.ts';
import { kept } from '../kept.ts';
import {
  MAP_DEMO_RESET_EVENT,
  MapAreaLoading,
  MapDemoBanner,
  announceMapDemoReset,
  mapAreaMessage,
} from './MapArea.tsx';

/**
 * THE ROOM DESK — edit the house's floors and rooms.
 *
 * Floors and rooms live in the database. This menu renames them, changes
 * their order, moves rooms between floors, and removes them. Items assigned
 * to a removed room go back to the drawer so the Keeper can place them again.
 */

export type MapRoomsActions = {
  onAddFloor: (name: string) => void;
  onRenameFloor: (floor: number, name: string) => void;
  onMoveFloor: (floor: number, direction: 'up' | 'down') => void;
  onRemoveFloor: (floor: number) => void;
  onAddRoom: (label: string, floor: number) => void;
  onRenameRoom: (id: string, label: string) => void;
  onMoveRoomFloor: (id: string, floor: number) => void;
  onMoveRoom: (id: string, direction: 'up' | 'down') => void;
  onRemoveRoom: (id: string) => void;
};

function NameForm({
  initial,
  label,
  addLabel,
  submitLabel,
  disabled,
  onSubmit,
}: {
  initial?: string;
  label: string;
  addLabel?: string;
  submitLabel: string;
  disabled: boolean;
  onSubmit: (name: string) => void;
}) {
  const [value, setValue] = useState(initial ?? '');
  useEffect(() => {
    setValue(initial ?? '');
  }, [initial]);
  const trimmed = value.trim();
  const canSave = trimmed.length > 0 && trimmed !== (initial ?? '');
  return (
    <form
      className="map-rooms-name-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (addLabel ? trimmed.length > 0 : canSave) onSubmit(trimmed);
        if (addLabel) setValue('');
      }}
    >
      <input
        type="text"
        aria-label={label}
        placeholder={addLabel}
        maxLength={60}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.currentTarget.value)}
      />
      <button
        type="submit"
        disabled={disabled || (addLabel ? trimmed.length === 0 : !canSave)}
      >
        {submitLabel}
      </button>
    </form>
  );
}

function RoomRow({
  room,
  floors,
  floorIndex,
  roomIndex,
  roomCount,
  disabled,
  actions,
}: {
  room: MapRoom;
  floors: readonly MapFloor[];
  floorIndex: number;
  roomIndex: number;
  roomCount: number;
  disabled: boolean;
  actions: MapRoomsActions;
}) {
  return (
    <li className="map-rooms-room" data-room-id={room.id}>
      <NameForm
        initial={room.label}
        label={`Name for ${room.label}`}
        submitLabel="Save"
        disabled={disabled}
        onSubmit={(name) => actions.onRenameRoom(room.id, name)}
      />
      <label className="map-rooms-field">
        <span>Floor</span>
        <select
          aria-label={`Floor for ${room.label}`}
          value={room.floor}
          disabled={disabled}
          onChange={(event) => actions.onMoveRoomFloor(room.id, Number(event.currentTarget.value))}
        >
          {floors.map((floor) => (
            <option key={floor.floor} value={floor.floor}>{floor.name}</option>
          ))}
        </select>
      </label>
      <div className="map-rooms-row-actions">
        <button
          type="button"
          aria-label={`Move ${room.label} up`}
          disabled={disabled || roomIndex === 0}
          onClick={() => actions.onMoveRoom(room.id, 'up')}
        >
          Up
        </button>
        <button
          type="button"
          aria-label={`Move ${room.label} down`}
          disabled={disabled || roomIndex === roomCount - 1}
          onClick={() => actions.onMoveRoom(room.id, 'down')}
        >
          Down
        </button>
        <button
          type="button"
          className="map-rooms-remove"
          aria-label={`Remove ${room.label}`}
          disabled={disabled}
          onClick={() => actions.onRemoveRoom(room.id)}
        >
          Remove
        </button>
      </div>
      <span className="map-rooms-order" aria-hidden="true">
        Floor {floorIndex + 1} · room {roomIndex + 1}
      </span>
    </li>
  );
}

export function MapRoomsView({
  mapping,
  busy = false,
  notice = null,
  actions,
}: {
  mapping: MapMapping;
  busy?: boolean;
  notice?: string | null;
  actions: MapRoomsActions;
}) {
  return (
    <section className="ad-section ad-map-rooms" aria-labelledby="ad-map-rooms-heading">
      <header className="ad-section-head">
        <div>
          <p className="label">Rooms &amp; floors</p>
          <h1 id="ad-map-rooms-heading">Shape the house</h1>
          <p className="ad-map-rooms-note">
            Rename floors, add or move rooms, and put them in the order the family sees.
            Items in a removed room go back to the drawer.
          </p>
        </div>
        <p>
          <a className="ad-button" href="/map/keeper">Assign items to rooms</a>
        </p>
      </header>
      {notice ? <p className="map-rooms-notice" role="status">{notice}</p> : null}
      <div className="map-rooms-floors">
        {mapping.floors.map((floor, floorIndex) => (
          <article
            key={floor.floor}
            className="card ad-card map-rooms-floor"
            data-floor={floor.floor}
          >
            <div className="map-rooms-floor-head">
              <NameForm
                initial={floor.name}
                label={`Name for ${floor.name}`}
                submitLabel="Save"
                disabled={busy}
                onSubmit={(name) => actions.onRenameFloor(floor.floor, name)}
              />
              <div className="map-rooms-row-actions">
                <button
                  type="button"
                  aria-label={`Move ${floor.name} up`}
                  disabled={busy || floorIndex === 0}
                  onClick={() => actions.onMoveFloor(floor.floor, 'up')}
                >
                  Up
                </button>
                <button
                  type="button"
                  aria-label={`Move ${floor.name} down`}
                  disabled={busy || floorIndex === mapping.floors.length - 1}
                  onClick={() => actions.onMoveFloor(floor.floor, 'down')}
                >
                  Down
                </button>
                <button
                  type="button"
                  className="map-rooms-remove"
                  aria-label={`Remove ${floor.name}`}
                  disabled={busy}
                  onClick={() => actions.onRemoveFloor(floor.floor)}
                >
                  Remove
                </button>
              </div>
            </div>
            <ul className="map-rooms-list">
              {floor.rooms.map((room, roomIndex) => (
                <RoomRow
                  key={room.id}
                  room={room}
                  floors={mapping.floors}
                  floorIndex={floorIndex}
                  roomIndex={roomIndex}
                  roomCount={floor.rooms.length}
                  disabled={busy}
                  actions={actions}
                />
              ))}
            </ul>
            <NameForm
              label={`New room on ${floor.name}`}
              addLabel="New room name"
              submitLabel={`Add room to ${floor.name}`}
              disabled={busy}
              onSubmit={(label) => actions.onAddRoom(label, floor.floor)}
            />
          </article>
        ))}
      </div>
      <div className="card ad-card map-rooms-add-floor">
        <h2>Add a floor</h2>
        <NameForm
          label="New floor name"
          addLabel="New floor name"
          submitLabel="Add floor"
          disabled={busy}
          onSubmit={(name) => actions.onAddFloor(name)}
        />
      </div>
    </section>
  );
}

export function MapRoomsArea() {
  const [mapping, setMapping] = useState<MapMapping | null>(() => kept(() => api.mapMapping()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function load(): void {
    api.mapMapping()
      .then((next) => setMapping(next))
      .catch((error: unknown) => {
        setMapping((current) => (isRefusal(error) ? null : current));
        setNotice(mapAreaMessage(error, 'The room desk did not answer.'));
      })
      .finally(() => setLoaded(true));
  }

  useEffect(() => {
    load();
    window.addEventListener(MAP_DEMO_RESET_EVENT, load);
    return () => window.removeEventListener(MAP_DEMO_RESET_EVENT, load);
  }, []);

  async function run(action: () => Promise<unknown>, done: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await action();
      const next = await api.mapMapping();
      setMapping(next);
      setNotice(done);
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The room desk did not answer.'));
    } finally {
      setBusy(false);
    }
  }

  async function resetDemo(): Promise<void> {
    setNotice(null);
    try {
      await api.resetMapDemo();
      setMapping(await api.mapMapping());
      setNotice('Sample devices and actions are back.');
      announceMapDemoReset();
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The room desk did not answer.'));
    }
  }

  if (!mapping) {
    return (
      <MapAreaLoading
        title="Rooms & floors"
        sub="shape the house"
        notice={notice}
        loaded={loaded}
        onRetry={() => {
          setLoaded(false);
          setNotice(null);
          load();
        }}
      />
    );
  }

  const floorName = (id: number): string => (
    mapping.floors.find((floor) => floor.floor === id)?.name ?? 'this floor'
  );
  const roomLabel = (id: string): string => {
    for (const floor of mapping.floors) {
      const room = floor.rooms.find((entry) => entry.id === id);
      if (room) return room.label;
    }
    return id;
  };

  const actions: MapRoomsActions = {
    onAddFloor: (name) => {
      void run(() => api.addMapFloor(name), `Added ${name}.`);
    },
    onRenameFloor: (floor, name) => {
      const old = floorName(floor);
      void run(() => api.updateMapFloor(floor, { name }), `Renamed ${old} to ${name}.`);
    },
    onMoveFloor: (floor, direction) => {
      void run(() => api.updateMapFloor(floor, { direction }), `Moved ${floorName(floor)}.`);
    },
    onRemoveFloor: (floor) => {
      const name = floorName(floor);
      if (!window.confirm(`Remove ${name}?`)) return;
      void run(() => api.removeMapFloor(floor), `Removed ${name}.`);
    },
    onAddRoom: (label, floor) => {
      void run(() => api.addMapRoom(label, floor), `Added ${label} to ${floorName(floor)}.`);
    },
    onRenameRoom: (id, label) => {
      const old = roomLabel(id);
      void run(() => api.updateMapRoom(id, { label }), `Renamed ${old} to ${label}.`);
    },
    onMoveRoomFloor: (id, floor) => {
      const label = roomLabel(id);
      void run(() => api.updateMapRoom(id, { floor }), `Moved ${label} to ${floorName(floor)}.`);
    },
    onMoveRoom: (id, direction) => {
      const label = roomLabel(id);
      void run(() => api.updateMapRoom(id, { direction }), `Moved ${label}.`);
    },
    onRemoveRoom: (id) => {
      const label = roomLabel(id);
      if (!window.confirm(`Remove ${label}? Items in this room will go back to the drawer.`)) return;
      void run(() => api.removeMapRoom(id), `Removed ${label}.`);
    },
  };

  return (
    <>
      {mapping.demo ? <MapDemoBanner onReset={resetDemo} /> : null}
      <MapRoomsView
        mapping={mapping}
        busy={busy}
        notice={notice}
        actions={actions}
      />
    </>
  );
}
