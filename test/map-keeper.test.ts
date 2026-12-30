import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapMapping, MapMappingDevice } from '../client/src/api.ts';
import {
  MapKeeperView,
  MAP_KEEPER_PATH,
  canOpenMapKeeper,
  orderedItems,
  refreshWord,
  roomPatch,
} from '../client/src/screens/MapKeeper.tsx';

const source = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

function device(overrides: Partial<MapMappingDevice> = {}): MapMappingDevice {
  return {
    entity_id: 'light.kitchen_lamp',
    kind: 'light',
    room: null,
    floor: null,
    x: null,
    y: null,
    hero: 0,
    room_x: null,
    room_y: null,
    display_name: 'Kitchen lamp',
    hidden: false,
    placed_by: null,
    named_by: null,
    updated_at: '2026-12-30T10:00:00.000Z',
    ...overrides,
  };
}

const mapping: MapMapping = {
  floors: [
    {
      floor: 1,
      rooms: [
        { id: 'kitchen', label: 'Kitchen', cx: 42.5, cy: 38.25 },
        { id: 'living', label: 'Living Room', cx: 20, cy: 55 },
      ],
    },
    {
      floor: 2,
      rooms: [{ id: 'study', label: 'Study', cx: 60, cy: 30 }],
    },
  ],
  devices: [],
  roomArt: {},
  spells: [],
  spellZones: [],
  spellEntities: [],
};

describe("the Keeper's rooms desk", () => {
  test('only a Keeper may open the desk', () => {
    expect(canOpenMapKeeper('admin')).toBe(true);
    expect(canOpenMapKeeper('member')).toBe(false);
    expect(canOpenMapKeeper('guest')).toBe(false);
    expect(MAP_KEEPER_PATH).toBe('/map/keeper');
  });

  test('picking a room puts an unplaced item at the room centre and clears its old spots', () => {
    expect(roomPatch(device(), mapping, 'kitchen')).toEqual({
      entity_id: 'light.kitchen_lamp',
      room: 'kitchen',
      floor: 1,
      x: 42.5,
      y: 38.25,
      room_x: null,
      room_y: null,
    });
  });

  test('moving to another room sends the new room and floor; same room sends nothing', () => {
    const placed = device({
      entity_id: 'light.hall',
      room: 'living',
      floor: 1,
      x: 20,
      y: 55,
      room_x: 30,
      room_y: 40,
    });
    expect(roomPatch(placed, mapping, 'living')).toBeNull();
    expect(roomPatch(placed, mapping, 'study')).toEqual({
      entity_id: 'light.hall',
      room: 'study',
      floor: 2,
      x: 60,
      y: 30,
      room_x: null,
      room_y: null,
    });
    expect(roomPatch(placed, mapping, 'no-such-room')).toBeNull();
  });

  test('"No room yet" clears the room and its place on the map', () => {
    const placed = device({ room: 'kitchen', floor: 1, x: 42.5, y: 38.25 });
    expect(roomPatch(placed, mapping, '')).toEqual({
      entity_id: 'light.kitchen_lamp',
      room: null,
      floor: null,
      x: null,
      y: null,
      room_x: null,
      room_y: null,
    });
    expect(roomPatch(device(), mapping, '')).toBeNull();
  });

  test('items with no room come first, then by floor, room and name', () => {
    const list = [
      device({ entity_id: 'light.study', display_name: 'Study lamp', room: 'study', floor: 2 }),
      device({ entity_id: 'light.living', display_name: 'Living lamp', room: 'living', floor: 1 }),
      device({ entity_id: 'light.waiting', display_name: 'Waiting lamp' }),
    ];
    expect(orderedItems(list, mapping).map((item) => item.entity_id)).toEqual([
      'light.waiting',
      'light.living',
      'light.study',
    ]);
  });

  test('the view lists every item with a room picker', () => {
    const html = renderToStaticMarkup(createElement(MapKeeperView, {
      mapping: {
        ...mapping,
        devices: [
          device(),
          device({
            entity_id: 'light.stove',
            display_name: 'Stove light',
            room: 'kitchen',
            floor: 1,
            x: 42.5,
            y: 38.25,
          }),
        ],
      },
      onAssign: () => undefined,
      onRefresh: () => undefined,
    }));
    expect(html).toContain('2 items');
    expect(html).toContain('1 with no room yet');
    expect(html).toContain('Kitchen lamp');
    expect(html).toContain('Stove light');
    expect(html).toContain('aria-label="Room for Kitchen lamp"');
    expect(html).toContain('aria-label="Room for Stove light"');
    expect(html).toContain('No room yet');
    expect(html).toContain('Ground floor');
    expect(html).toContain('Upstairs');
    expect(html).toContain('assign each smart home item to a room');
    expect(html).not.toContain('undefined');
  });

  test('an ask-the-house report reads in plain words', () => {
    expect(refreshWord({ inserted: 0, existing: 4, renamed: 0, missing: [] }))
      .toBe('The house has nothing new.');
    expect(refreshWord({ inserted: 2, existing: 4, renamed: 1, missing: ['light.old'] }))
      .toBe('2 new items added, 1 name updated, 1 no longer answers the house.');
  });

  test('the family map shows the button to Keepers and the app gates the page', () => {
    const map = source('client/src/screens/Map.tsx');
    expect(map).toContain('Assign items to rooms');
    expect(map).toContain('onKeeper={keeper ? onKeeper : undefined}');
    const app = source('client/src/App.tsx');
    expect(app).toContain("path === '/map/keeper' && canOpenMapKeeper(me.role)");
    expect(app).toContain("<Map keeper={canOpenMapKeeper(me.role)} onKeeper={() => go('/map/keeper')} />");
    const css = source('client/src/screens/map-modern.css');
    expect(css).toContain('.map-screen .map-keeper-link');
  });
});
