import { useEffect, useRef, useState } from 'react';
import {
  api,
  isRefusal,
  type MapMapping,
  type MapMappingDevice,
  type MapMappingPatch,
  type MapRemoteDriveBy,
} from '../api.ts';
import { kept } from '../kept.ts';
import { MapDeviceGlyph } from './Map.tsx';
import {
  MAP_DEMO_RESET_EVENT,
  MAP_KIND_WORDS,
  MapAreaLoading,
  MapDemoBanner,
  announceMapDemoReset,
  mapAreaMessage,
} from './MapArea.tsx';

/**
 * THE DEVICE DESK — edit how each smart home item appears on the family map.
 *
 * The Keeper can change the item's display name, hide or show it, mark it as a
 * hero mark, and choose who may drive a TV with a remote. Room assignment
 * lives on the Rooms desk and floor/room order lives under Rooms & floors.
 */

export type MapDeviceActions = {
  onRename: (device: MapMappingDevice, name: string) => void;
  onToggleHidden: (device: MapMappingDevice) => void;
  onToggleHero: (device: MapMappingDevice) => void;
  onDriveByChange: (device: MapMappingDevice, driveBy: MapRemoteDriveBy) => void;
};

function DeviceRow({
  device,
  roomLabel,
  busy,
  openhab,
  actions,
}: {
  device: MapMappingDevice;
  roomLabel: string;
  busy: boolean;
  openhab: boolean;
  actions: MapDeviceActions;
}) {
  const [name, setName] = useState(device.display_name);
  useEffect(() => {
    setName(device.display_name);
  }, [device.display_name]);
  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && trimmed !== device.display_name;

  return (
    <li
      className="card ad-card map-device-row"
      data-entity-id={device.entity_id}
    >
      <span className="map-device-kind" aria-hidden="true">
        <MapDeviceGlyph kind={device.kind} />
      </span>
      <div className="map-device-copy">
        <strong>{device.display_name}</strong>
        <small>
          {MAP_KIND_WORDS[device.kind]} · {device.entity_id} · {roomLabel}
          {device.hidden ? ' · hidden' : ''}
          {device.hero === 1 ? ' · hero' : ''}
        </small>
      </div>
      <form
        className="map-device-name-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) actions.onRename(device, trimmed);
        }}
      >
        <label className="ad-field">
          <span>Map name</span>
          <input
            type="text"
            aria-label={`Map name for ${device.display_name}`}
            maxLength={80}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <button
          className="ad-button ad-button-primary btn"
          type="submit"
          aria-label={`Save name for ${device.display_name}`}
          disabled={busy || !canSave}
        >
          Save name
        </button>
      </form>
      <div className="map-device-toggles">
        <button
          className="ad-button btn btn-quiet"
          type="button"
          aria-label={device.hidden
            ? `Show ${device.display_name} on the family map`
            : `Hide ${device.display_name} from the family map`}
          disabled={busy}
          onClick={() => actions.onToggleHidden(device)}
        >
          {device.hidden ? 'Hidden' : 'Shown'}
        </button>
        <button
          className="ad-button btn btn-quiet"
          type="button"
          aria-label={device.hero === 1
            ? `Remove hero: ${device.display_name}`
            : device.room === null
              ? `Assign a room first to make ${device.display_name} a hero`
              : `Make hero: ${device.display_name}`}
          disabled={busy || device.room === null}
          onClick={() => actions.onToggleHero(device)}
        >
          {device.hero === 1 ? 'Remove hero' : 'Make hero'}
        </button>
        {device.remote_capable ? (
          <label className="ad-field map-device-drive">
            <span>Who may drive</span>
            <select
              aria-label={`Who may drive ${device.display_name}`}
              value={device.drive_by ?? 'adults'}
              disabled={busy}
              onChange={(event) => {
                const driveBy = event.currentTarget.value as MapRemoteDriveBy;
                actions.onDriveByChange(device, driveBy);
              }}
            >
              <option value="adults">Adults only</option>
              <option value="all">Everyone</option>
            </select>
          </label>
        ) : null}
        {device.room === null ? (
          <a
            className="ad-button btn btn-quiet"
            href="/map/keeper"
            aria-label={`Assign a room for ${device.display_name}`}
          >
            Assign a room
          </a>
        ) : null}
        {device.kind === 'media' && !device.remote_capable ? (
          <p className="map-device-note">
            {openhab
              ? 'Remote control is not available with openHAB. Use the screen’s own remote or app.'
              : 'This screen has no remote.'}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function MapDevicesView({
  mapping,
  busyEntity = null,
  notice = null,
  actions,
}: {
  mapping: MapMapping;
  busyEntity?: string | null;
  notice?: string | null;
  actions: MapDeviceActions;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | MapMappingDevice['kind']>('all');
  const roomLabels = new Map<string, string>();
  for (const floor of mapping.floors) {
    for (const room of floor.rooms) roomLabels.set(room.id, room.label);
  }
  const devices = [...mapping.devices].toSorted((left, right) => (
    left.display_name.localeCompare(right.display_name)
    || left.entity_id.localeCompare(right.entity_id)
  ));
  const needle = query.trim().toLowerCase();
  const shown = devices.filter((device) => {
    if (kind !== 'all' && device.kind !== kind) return false;
    if (!needle) return true;
    const room = device.room === null ? 'No room yet' : roomLabels.get(device.room) ?? device.room;
    return device.display_name.toLowerCase().includes(needle)
      || device.entity_id.toLowerCase().includes(needle)
      || room.toLowerCase().includes(needle);
  });
  const openhab = mapping.openhab !== null && mapping.openhab !== undefined;
  return (
    <section className="ad-section ad-map-rooms map-devices" aria-labelledby="ad-map-devices-heading">
      <header className="ad-section-head">
        <div>
          <p className="label">Device settings</p>
          <h1 id="ad-map-devices-heading">Names, visibility, and remotes</h1>
          <p className="ad-map-rooms-note">
            Change how each item shows on the family map. Hide it, make it a hero,
            or choose who may drive a screen with a remote.
          </p>
        </div>
        <p>
          <a className="ad-button" href="/map/keeper">Assign items to rooms</a>
        </p>
      </header>
      {notice ? <p className="map-rooms-notice" role="status">{notice}</p> : null}
      {devices.length > 0 ? (
        <section className="card ad-card map-device-filters" aria-label="Filter devices">
          <label className="ad-field">
            <span>Find an item</span>
            <input
              type="search"
              value={query}
              placeholder="name, id, or room…"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          <label className="ad-field">
            <span>Kind</span>
            <select
              value={kind}
              onChange={(event) => setKind(event.currentTarget.value as 'all' | MapMappingDevice['kind'])}
            >
              <option value="all">All kinds</option>
              {(Object.keys(MAP_KIND_WORDS) as MapMappingDevice['kind'][]).map((entry) => (
                <option key={entry} value={entry}>{MAP_KIND_WORDS[entry]}</option>
              ))}
            </select>
          </label>
          <span className="meta">{shown.length} of {devices.length} {devices.length === 1 ? 'item' : 'items'}</span>
        </section>
      ) : null}
      {devices.length === 0 ? (
        <p className="card ad-card map-devices-empty">
          No smart home items yet. Ask the house to bring its items in.
        </p>
      ) : shown.length === 0 ? (
        <p className="card ad-card map-devices-empty">No items match this search.</p>
      ) : (
        <ul className="map-device-list">
          {shown.map((device) => (
            <DeviceRow
              key={device.entity_id}
              device={device}
              roomLabel={device.room === null ? 'No room yet' : roomLabels.get(device.room) ?? device.room}
              busy={busyEntity !== null}
              openhab={openhab}
              actions={actions}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function MapDevicesArea() {
  const [mapping, setMapping] = useState<MapMapping | null>(() => kept(() => api.mapMapping()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [busyEntity, setBusyEntity] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busyRef = useRef(false);

  function load(): void {
    api.mapMapping()
      .then((next) => setMapping(next))
      .catch((error: unknown) => {
        setMapping((current) => (isRefusal(error) ? null : current));
        setNotice(mapAreaMessage(error, 'The device desk did not answer.'));
      })
      .finally(() => setLoaded(true));
  }

  useEffect(() => {
    load();
    window.addEventListener(MAP_DEMO_RESET_EVENT, load);
    return () => window.removeEventListener(MAP_DEMO_RESET_EVENT, load);
  }, []);

  async function resetDemo(): Promise<void> {
    setNotice(null);
    try {
      await api.resetMapDemo();
      setMapping(await api.mapMapping());
      setNotice('Sample devices and actions are back.');
      announceMapDemoReset();
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The device desk did not answer.'));
    }
  }

  async function update(
    device: MapMappingDevice,
    patch: MapMappingPatch,
    done: (updated: MapMappingDevice) => string,
  ): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyEntity(device.entity_id);
    setNotice(null);
    try {
      const updated = await api.updateMapMapping(patch);
      setMapping((current) => current ? {
        ...current,
        devices: current.devices.map((row) => (
          row.entity_id === updated.entity_id ? updated : row
        )),
      } : current);
      setNotice(done(updated));
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The device desk did not answer.'));
    } finally {
      busyRef.current = false;
      setBusyEntity(null);
    }
  }

  if (!mapping) {
    return (
      <MapAreaLoading
        title="Device settings"
        sub="names, visibility, and remotes"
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

  const actions: MapDeviceActions = {
    onRename: (device, name) => {
      void update(
        device,
        { entity_id: device.entity_id, display_name: name },
        (updated) => `${updated.display_name} has its new map name.`,
      );
    },
    onToggleHidden: (device) => {
      void update(
        device,
        { entity_id: device.entity_id, hidden: !device.hidden },
        (updated) => updated.hidden
          ? `${updated.display_name} is hidden from the family map.`
          : `${updated.display_name} is visible again.`,
      );
    },
    onToggleHero: (device) => {
      void update(
        device,
        { entity_id: device.entity_id, hero: device.hero === 1 ? 0 : 1 },
        (updated) => updated.hero === 1
          ? `${updated.display_name} is now a hero mark.`
          : `${updated.display_name} stays inside its room.`,
      );
    },
    onDriveByChange: (device, driveBy) => {
      void update(
        device,
        { entity_id: device.entity_id, drive_by: driveBy },
        (updated) => updated.drive_by === 'all'
          ? `Everyone may drive ${updated.display_name}.`
          : `Only adults may drive ${updated.display_name}.`,
      );
    },
  };

  return (
    <>
      {mapping.demo ? <MapDemoBanner onReset={resetDemo} /> : null}
      <MapDevicesView
        mapping={mapping}
        busyEntity={busyEntity}
        notice={notice}
        actions={actions}
      />
    </>
  );
}
