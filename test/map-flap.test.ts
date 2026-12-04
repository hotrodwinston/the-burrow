import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Children,
  createElement,
  isValidElement,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapState } from '../client/src/api.ts';
import {
  FloorPlan,
  MapDeviceTile,
  MapRoomCard,
  MapRoomFlap,
  MapPresentation,
  mapRoomFlapKey,
  openMapRoomDevice,
  roomDeviceCoords,
  MapDeviceControl,
} from '../client/src/screens/Map.tsx';
import { roomCoords } from '../server/modules/map/roomart.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
type DeviceControlElement = ReactElement<{ onClick: () => void }>;

const kitchenCrop = { x: 40, y: 40, w: 340, h: 390 };
const livingCrop = { x: 545, y: 25, w: 450, h: 375 };
const state: MapState = {
  dogs: { room: 'living', at: null, mode: 'den' },
  spells: [],
  spellZones: [],
  roomArt: {
    kitchen: { crop: kitchenCrop, art: '/map/rooms/kitchen.webp' },
    living: { crop: livingCrop, art: '/map/rooms/living.webp' },
  },
  floors: [
    {
      floor: 1,
      rooms: [
        { id: 'kitchen', label: 'Kitchen', cx: 18, cy: 25 },
        { id: 'living', label: 'Living', cx: 76, cy: 30 },
      ],
    },
    { floor: 2, rooms: [] },
  ],
  devices: [
    {
      entity_id: 'light.kitchen_hero',
      kind: 'light',
      room: 'kitchen',
      floor: 1,
      x: 18,
      y: 25,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen hero candle',
      state: 'on',
    },
    {
      entity_id: 'light.kitchen_everyday',
      kind: 'light',
      room: 'kitchen',
      floor: 1,
      x: 22,
      y: 30,
      hero: 0,
      room_x: 91,
      room_y: 8,
      display_name: 'Kitchen everyday candle',
      state: 'off',
    },
    {
      entity_id: 'camera.starter_kitchen',
      kind: 'camera',
      room: 'kitchen',
      floor: 1,
      x: 17,
      y: 9,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen eye',
      state: 'idle',
    },
    {
      entity_id: 'media_player.living',
      kind: 'media',
      room: 'living',
      floor: 1,
      x: 80,
      y: 30,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Living gramophone',
      state: 'playing',
      extra: { title: 'A History of Magic', artist: 'The family playlist' },
    },
    {
      entity_id: 'binary_sensor.kitchen_door',
      kind: 'door',
      room: 'kitchen',
      floor: 1,
      x: 36,
      y: 64,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen door',
      state: 'on',
      extra: { open: true },
    },
    {
      entity_id: 'binary_sensor.starter_kitchen_motion',
      kind: 'motion',
      room: 'kitchen',
      floor: 1,
      x: 20,
      y: 28,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen motion',
      state: 'on',
    },
    {
      entity_id: 'sensor.kitchen_temperature',
      kind: 'temp',
      room: 'kitchen',
      floor: 1,
      x: 18,
      y: 25,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen temperature',
      state: '71',
    },
  ],
};

function findElement(
  node: ReactNode,
  predicate: (element: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> {
  const pending = Children.toArray(node);
  while (pending.length) {
    const candidate = pending.shift();
    if (!isValidElement<Record<string, unknown>>(candidate)) continue;
    if (predicate(candidate)) return candidate;
    pending.push(...Children.toArray(candidate.props.children as ReactNode));
  }
  throw new Error('expected React element was not rendered');
}

describe("Marauder's Map room flap", () => {
  test('a room card opens the matching room', () => {
    const opened: string[] = [];
    const floor = FloorPlan({
      floor: { ...state.floors[0]!, devices: state.devices },
      dogs: state.dogs,
      floors: state.floors,
      roomArt: state.roomArt,
      renderLabelsAsHtml: false,
      busyDevices: new Set(),
      activeMediaId: null,
      snapshotEntityId: null,
      onRoomOpen: (roomId) => { opened.push(roomId); },
    });
    const html = renderToStaticMarkup(floor);
    expect(html).toContain('data-map-room="kitchen"');
    expect(html).toContain('aria-label="Open Kitchen"');

    const room = state.floors[0]!.rooms.find((candidate) => candidate.id === 'kitchen')!;
    const card = MapRoomCard({
      room,
      devices: state.devices.filter((device) => device.room === 'kitchen'),
      busyDevices: new Set(),
      activeMediaId: null,
      snapshotEntityId: null,
      onRoomOpen: (roomId) => { opened.push(roomId); },
    });
    const open = findElement(
      card,
      (element) => element.type === 'button' && element.props['aria-label'] === 'Open Kitchen',
    );
    (open.props.onClick as () => void)();
    expect(opened).toEqual(['kitchen']);

    const flapHtml = renderToStaticMarkup(createElement(MapPresentation, {
      state,
      still: true,
      problem: '',
      openRoomId: 'kitchen',
    }));
    expect(flapHtml).toContain('role="dialog"');
    expect(flapHtml).toContain('aria-labelledby="map-room-flap-title"');
    expect(flapHtml).toContain('id="map-room-flap-title">Kitchen');
    expect(flapHtml).toContain('map-room-flap-still');
    expect(flapHtml).not.toContain('/map/rooms/kitchen.webp');
  });

  test('the room inventory includes non-heroes and listens to the same callbacks', () => {
    const hero = state.devices[0]!;
    const everyday = state.devices[1]!;
    // The plan-coordinate helpers still exist for the Keeper's editor.
    const expected = roomCoords({
      room: hero.room,
      x: hero.x!,
      y: hero.y!,
      room_x: hero.room_x,
      room_y: hero.room_y,
    }, kitchenCrop);
    expect(roomDeviceCoords(hero, kitchenCrop)).toEqual(expected);

    const toggled: string[] = [];
    const flap = MapRoomFlap({
      state,
      roomId: 'kitchen',
      still: false,
      activeMediaId: null,
      snapshotCard: null,
      busyDevices: new Set(),
      onToggle: (device) => { toggled.push(device.entity_id); },
      onClose: () => undefined,
    });
    const children = (flap as ReactElement<{ planChildren: ReactNode }>).props.planChildren;
    const tiles = Children.toArray(children) as ReactElement<{ device: MapDevice }>[];
    const ids = tiles.map((tile) => tile.props.device.entity_id);
    // Every device in the room gets a tile, hero or not; temp and motion do not.
    expect(ids).toContain('light.kitchen_hero');
    expect(ids).toContain('light.kitchen_everyday');
    expect(ids).not.toContain('sensor.kitchen_temperature');
    expect(ids).not.toContain('binary_sensor.starter_kitchen_motion');
    expect(ids).toHaveLength(new Set(ids).size);

    const everydayTile = tiles.find((tile) => tile.props.device.entity_id === everyday.entity_id)!;
    const button = MapDeviceTile(
      everydayTile.props as Parameters<typeof MapDeviceTile>[0],
    ) as DeviceControlElement;
    button.props.onClick();
    expect(toggled).toEqual([everyday.entity_id]);
  });

  test('flap candles scale from the flap while the full-floor target stays unchanged', () => {
    const batchCss = source('client/src/map-batch.css');
    const appCss = source('client/src/app.css');
    const flapRule = batchCss.match(
      /\.map-room-flap-plan \.map-device-light\s*\{([^}]*)\}/s,
    )?.[1];
    expect(flapRule).toBeDefined();
    expect(batchCss).toMatch(
      /\.map-room-flap-plan\s*\{[^}]*container-type:\s*inline-size/s,
    );

    const size = flapRule?.match(
      /inline-size:\s*clamp\((\d+)px,\s*(\d+)cqi,\s*(\d+)px\)/,
    );
    expect(size).not.toBeNull();
    const [, minimum, containerPercent, maximum] = size!.map(Number);
    const computedFlapSize = Math.min(
      maximum!,
      Math.max(minimum!, 880 * containerPercent! / 100),
    );
    expect(computedFlapSize).toBeGreaterThanOrEqual(44);
    expect(computedFlapSize).toBeGreaterThan(44);
    expect(flapRule).toMatch(
      new RegExp(`block-size:\\s*clamp\\(${minimum}px,\\s*${containerPercent}cqi,\\s*${maximum}px\\)`),
    );
    expect(batchCss).toMatch(
      /\.map-room-flap-plan \.map-device-light \.map-candle-stick\s*\{[^}]*width:\s*18%[^}]*height:\s*30%/s,
    );

    expect(appCss).toMatch(
      /\.map-device\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s,
    );
  });

  test('an eye opens only the camera contract while snapshot-card props stay compatible', () => {
    const events: string[] = [];
    const camera = state.devices[2]!;
    openMapRoomDevice(camera, {
      onRoomOpen: (roomId) => events.push(`room:${roomId}`),
      onCameraOpen: (device) => events.push(`camera:${device.entity_id}`),
    });
    expect(events).toEqual(['camera:camera.starter_kitchen']);

    const html = renderToStaticMarkup(createElement(MapPresentation, {
      state,
      problem: '',
      openRoomId: 'kitchen',
      snapshotCard: {
          entityId: camera.entity_id,
          name: camera.display_name,
          src: 'blob:kitchen-eye',
          loading: false,
          problem: '',
      },
    }));
    expect(html).toContain('src="blob:kitchen-eye"');
    expect(html).toContain('A live look through Kitchen eye');
    expect(html.indexOf('map-room-flap-card')).toBeGreaterThan(
      html.indexOf('map-room-flap-plan'),
    );
  });

  test('a camera inside an open room flap invokes the same camera modal callback', () => {
    const opened: MapDevice[] = [];
    const flap = MapRoomFlap({
      state,
      roomId: 'kitchen',
      still: true,
      activeMediaId: null,
      snapshotCard: null,
      busyDevices: new Set(),
      onCameraOpen: (device) => { opened.push(device); },
      onClose: () => undefined,
    });
    const cameraComponent = findElement(
      (flap as ReactElement<{ planChildren: ReactNode }>).props.planChildren,
      (element) => element.type === MapDeviceTile
        && (element.props.device as MapDevice).entity_id === 'camera.starter_kitchen',
    );
    const camera = MapDeviceTile(
      cameraComponent.props as Parameters<typeof MapDeviceTile>[0],
    ) as DeviceControlElement | null;
    if (!camera) throw new Error('the room camera did not render');
    (camera.props.onClick as () => void)();
    expect(opened).toEqual([state.devices[2]!]);
  });

  test('a gramophone opens its room with now-playing active', () => {
    const events: string[] = [];
    const media = state.devices[3]!;
    openMapRoomDevice(media, {
      onRoomOpen: (roomId) => events.push(`room:${roomId}`),
      onMediaOpen: (device) => events.push(`media:${device.entity_id}`),
    });
    expect(events).toEqual(['room:living', 'media:media_player.living']);

    const html = renderToStaticMarkup(createElement(MapPresentation, {
      state,
      problem: '',
      openRoomId: 'living',
      activeMediaId: media.entity_id,
    }));
    expect(html).toContain('A History of Magic');
    expect(html).toContain('The family playlist');
    expect(html).toContain('Pause the music');
  });

  test('fold, Escape, and backdrop close paths are wired with the unfold escape hatch', () => {
    let closes = 0;
    let prevented = false;
    mapRoomFlapKey({
      key: 'Escape',
      defaultPrevented: false,
      preventDefault: () => { prevented = true; },
    } as KeyboardEvent<HTMLElement>, () => { closes += 1; });
    expect(prevented).toBe(true);
    expect(closes).toBe(1);

    const map = source('client/src/screens/Map.tsx');
    expect(map).toContain('event.target === event.currentTarget');
    expect(map).toContain('Close ×');
    expect(map).not.toMatch(/function LiveCard|map-live-card/);
    const css = source('client/src/app.css');
    expect(css).not.toContain('map-live-card');
    expect(css).toContain('@keyframes map-room-unfold');
    expect(css).toMatch(
      /\.map-room-flap-still \.map-room-flap\s*\{[^}]*animation:\s*none/s,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.map-room-flap\s*\{[^}]*animation:\s*none/s,
    );
  });
});
