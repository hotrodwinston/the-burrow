/**
 * THE HOUSE as a modern room grid.
 *
 * The old suite pinned the parchment plan's geometry: ink strokes, ribbons,
 * candles and dogs. That presentation is gone, so these tests hold the new
 * contract instead: one card per room, one labelled 64 px control per device,
 * the same callbacks, the same disabled-until-rest rule, and no plan art.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapPanelBlock } from '../client/src/api.ts';
import type { WallMapFloorProps } from '../client/src/wall/map/contract.ts';
import { WallMapFloor } from '../client/src/wall/map/WallMapFloor.tsx';
import { WallMap, wallMapLit, wallMapRoster } from '../client/src/wall/map/WallMap.tsx';
import { wallMapColumns } from '../client/src/wall/map/WallMapFloor.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function device(over: Partial<MapDevice> & Pick<MapDevice, 'entity_id' | 'kind' | 'display_name'>): MapDevice {
  return {
    room: null,
    floor: 1,
    x: null,
    y: null,
    hero: 1,
    room_x: null,
    room_y: null,
    state: 'off',
    ...over,
  };
}

const devices: MapDevice[] = [
  device({ entity_id: 'light.kitchen', kind: 'light', display_name: 'Kitchen light', room: 'kitchen', state: 'on' }),
  device({ entity_id: 'light.kitchen_spot', kind: 'light', display_name: 'Spotlight', room: 'kitchen', state: 'off' }),
  device({ entity_id: 'media_player.kitchen', kind: 'media', display_name: 'Kitchen speaker', room: 'kitchen', state: 'playing' }),
  device({ entity_id: 'camera.study', kind: 'camera', display_name: 'Study camera', room: 'study', state: 'idle' }),
  device({ entity_id: 'switch.porch', kind: 'switch', display_name: 'Porch light', room: 'porch', state: 'off' }),
  device({ entity_id: 'light.upstairs', kind: 'light', display_name: 'Landing light', room: 'landing', floor: 2, state: 'off' }),
  device({ entity_id: 'light.orphan', kind: 'light', display_name: 'Hallway light', room: null, state: 'off' }),
];

const state: MapPanelBlock = {
  floors: [
    {
      floor: 1,
      name: 'Ground floor',
      rooms: [
        { id: 'kitchen', label: 'Kitchen', cx: 0, cy: 0, temp: 21.4 },
        { id: 'study', label: 'Study', cx: 0, cy: 0 },
        { id: 'porch', label: 'Porch', cx: 0, cy: 0 },
      ],
    },
    { floor: 2, name: 'Upstairs', rooms: [{ id: 'landing', label: 'Landing', cx: 0, cy: 0 }] },
  ],
  devices,
  dogs: { room: 'kitchen', at: null, mode: 'den' },
  spells: [],
  spellZones: [],
};

function floorProps(over: Partial<WallMapFloorProps> = {}): WallMapFloorProps {
  return {
    floor: 1,
    state,
    busy: new Set<string>(),
    ink: 'rest',
    onLamp: () => {},
    onSwitch: () => {},
    onCamera: () => {},
    onMedia: () => {},
    ...over,
  };
}

/** Every element in a tree, depth first. */
function elements(node: ReactNode): ReactElement[] {
  const found: ReactElement[] = [];
  const walk = (child: ReactNode) => {
    if (Array.isArray(child)) { child.forEach(walk); return; }
    if (!isValidElement(child)) return;
    found.push(child);
    walk((child.props as { children?: ReactNode }).children);
  };
  walk(node);
  return found;
}

const buttons = (node: ReactNode) => elements(node)
  .filter((element) => element.type === 'button')
  .map((element) => element.props as {
    'aria-label'?: string;
    'aria-pressed'?: boolean;
    'aria-busy'?: boolean;
    disabled?: boolean;
    onClick?: () => void;
    children?: ReactNode;
  });

describe('the wall floor as a room grid', () => {
  test('one card per room on the floor, named as the house names them', () => {
    const tree = WallMapFloor(floorProps());
    const cards = elements(tree).filter((element) => element.type === 'section');
    const markup = renderToStaticMarkup(tree);
    // Three rooms, plus one card for the device the house has not placed.
    expect(cards.length).toBe(4);
    for (const label of ['Kitchen', 'Study', 'Porch', 'Elsewhere']) expect(markup).toContain(label);
    expect(markup).not.toContain('Landing');
  });

  test('every device gets one labelled button of its own, and a press sends it', () => {
    const sent: string[] = [];
    const tree = WallMapFloor(floorProps({
      onLamp: (d) => sent.push(`lamp:${d.entity_id}`),
      onSwitch: (d) => sent.push(`switch:${d.entity_id}`),
      onCamera: (d) => sent.push(`camera:${d.entity_id}`),
      onMedia: (d) => sent.push(`media:${d.entity_id}`),
    }));
    const list = buttons(tree);
    expect(list.length).toBe(6);
    expect(new Set(list.map((b) => b['aria-label'])).size).toBe(6);
    for (const button of list) button.onClick?.();
    expect(sent).toEqual([
      'lamp:light.kitchen',
      'lamp:light.kitchen_spot',
      'media:media_player.kitchen',
      'camera:camera.study',
      'switch:switch.porch',
      'lamp:light.orphan',
    ]);
  });

  test('a toggle says the state it will reach, and carries aria-pressed', () => {
    const list = buttons(WallMapFloor(floorProps()));
    const kitchen = list.find((b) => b['aria-label']?.startsWith('Kitchen light'))!;
    expect(kitchen['aria-label']).toContain('on');
    expect(kitchen['aria-label']).toContain('off');
    expect(kitchen['aria-pressed']).toBe(true);
    const spotlight = list.find((b) => b['aria-label']?.startsWith('Spotlight'))!;
    expect(spotlight['aria-pressed']).toBe(false);
  });

  test('no button works until the ink rests, and a busy device waits alone', () => {
    const drawing = buttons(WallMapFloor(floorProps({ ink: 'in' })));
    expect(drawing.every((button) => button.disabled === true)).toBe(true);
    const resting = buttons(WallMapFloor(floorProps({ busy: new Set(['light.kitchen']) })));
    expect(resting.find((b) => b['aria-label']?.startsWith('Kitchen light'))!.disabled).toBe(true);
    expect(resting.find((b) => b['aria-label']?.startsWith('Spotlight'))!.disabled).toBe(false);
  });

  test('a room temperature is shown, rounded, in degrees', () => {
    expect(renderToStaticMarkup(WallMapFloor(floorProps()))).toContain('21°');
  });

  test('a device the house has not placed keeps a control, under Elsewhere', () => {
    const markup = renderToStaticMarkup(WallMapFloor(floorProps()));
    expect(markup).toContain('Elsewhere');
    expect(markup).toContain('Hallway light');
  });

  test('no plan art, no parchment and no candles survive on the floor', () => {
    const markup = renderToStaticMarkup(WallMapFloor(floorProps()));
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('wmf-etch');
    expect(markup).not.toContain('candle');
    expect(markup).not.toContain('ribbon');
  });

  test('the controls are wall-sized: 64 px targets and readable words', () => {
    const css = source('client/src/wall/map/wall-map-floor.css');
    expect(css).toMatch(/min-height:\s*64px/);
    expect(css).toMatch(/\.wmf-device\s*\{[^}]*min-height:\s*84px/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(css).not.toMatch(/transition:[^;]*background/);
  });

  test('a floor with more than four rooms turns the page', () => {
    const many = {
      ...state,
      floors: [
        {
          ...state.floors[0]!,
          rooms: Array.from({ length: 6 }, (_, index) => ({
            id: `room-${index}`,
            label: `Room ${index}`,
            cx: 0,
            cy: 0,
          })),
        },
        state.floors[1]!,
      ],
    };
    const asked: number[] = [];
    const first = WallMapFloor(floorProps({ state: many, page: 0, onPage: (page) => asked.push(page) }));
    expect(elements(first).filter((element) => element.type === 'section').length).toBe(4);
    const more = buttons(first).find((button) => button['aria-label'] === 'More rooms on this floor')!;
    more.onClick?.();
    expect(asked).toEqual([1]);
    const second = WallMapFloor(floorProps({ state: many, page: 1 }));
    expect(elements(second).filter((element) => element.type === 'section').length).toBe(3);
    expect(renderToStaticMarkup(first)).toContain('Page 1 of 2');
  });

  test('the floor fills its panel in balanced columns, so no card is cut off', () => {
    // The floor used to be handed a fixed 936x612 box inside an 884 px panel, in a row grid that
    // stretched every card to the tallest in its row: the lowest row spilled out of both floors.
    const css = source('client/src/wall/map/wall-map-floor.css');
    expect(css).toMatch(/\.wmf-grid\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.wmf-col\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.wmf\s*\{[^}]*flex:\s*1/);
    const markup = renderToStaticMarkup(WallMapFloor(floorProps()));
    expect(markup).not.toContain('style="width:');
    expect(markup).not.toContain('style="height:');
  });

  test('the tallest room seeds a column and the short rooms fill in under it', () => {
    const items = [100, 80, 60, 40, 20].map((h, index) => ({ id: String(index), h }));
    const columns = wallMapColumns(items, 2, (item) => item.h);
    expect(columns.length).toBe(2);
    expect(columns.flat().map((item) => item.id).sort()).toEqual(['0', '1', '2', '3', '4']);
    // Each column keeps the house's own room order.
    for (const column of columns) {
      expect(column.map((item) => Number(item.id))).toEqual(column.map((item) => Number(item.id)).sort((a, b) => a - b));
    }
    const totals = columns.map((column) => column.reduce((sum, item) => sum + item.h, 0));
    expect(Math.max(...totals)).toBeLessThanOrEqual(160);
  });
});

describe('the columns are packed once, for the house rather than its weather', () => {
  test('a device turning on, or a motion chip arriving, leaves the roster as it was', () => {
    const base = wallMapRoster(state);
    const chipped = {
      ...state,
      floors: state.floors.map((floor) => ({ ...floor, rooms: floor.rooms.map((room) => ({ ...room, motionRecent: true })) })),
    };
    expect(wallMapRoster(chipped)).toBe(base);
    const quiet = { ...state, devices: state.devices.map((item) => ({ ...item, state: 'off' })) };
    expect(wallMapRoster(quiet)).toBe(base);
  });

  test('a new device, a renamed one, a removed room or a room gaining a temperature is a new roster', () => {
    const base = wallMapRoster(state);
    const extra = device({ entity_id: 'light.new', kind: 'light', display_name: 'New light' });
    expect(wallMapRoster({ ...state, devices: [...state.devices, extra] })).not.toBe(base);
    const renamed = state.devices.map((item) => (item.entity_id === 'light.kitchen' ? { ...item, display_name: 'Kitchen lamp' } : item));
    expect(wallMapRoster({ ...state, devices: renamed })).not.toBe(base);
    const [ground, upstairs] = state.floors;
    expect(wallMapRoster({ ...state, floors: [{ ...ground!, rooms: ground!.rooms.slice(1) }, upstairs!] })).not.toBe(base);
    const warmed = {
      ...state,
      floors: [{ ...ground!, rooms: ground!.rooms.map((room) => (room.id === 'study' ? { ...room, temp: 20 } : room)) }, upstairs!],
    };
    expect(wallMapRoster(warmed)).not.toBe(base);
  });
});

describe('the wall shell', () => {
  test('says Rooms, names both floors and counts the lights', () => {
    expect(wallMapLit(state, 1)).toBe(1);
    const markup = renderToStaticMarkup(
      <WallMap
        state={state}
        busy={new Set()}
        ink="rest"
        round={0}
        onReplay={() => {}}
        spellBusy={null}
        onCast={() => {}}
        onLamp={() => {}}
        onSwitch={() => {}}
        onCamera={() => {}}
        onMedia={() => {}}
        card={null}
        cardPlace={null}
        lostLine=""
        refusalLine=""
      />,
    );
    expect(markup).toContain('Rooms');
    expect(markup).toContain('Ground floor');
    expect(markup).toContain('Upstairs');
    expect(markup).toContain('Quick actions');
    const custom = renderToStaticMarkup(
      <WallMap
        state={{
          ...state,
          floors: [{ ...state.floors[0]!, name: 'Attic' }],
        }}
        busy={new Set()}
        ink="rest"
        round={0}
        onReplay={() => {}}
        spellBusy={null}
        onCast={() => {}}
        onLamp={() => {}}
        onSwitch={() => {}}
        onCamera={() => {}}
        onMedia={() => {}}
        card={null}
        cardPlace={null}
        lostLine=""
        refusalLine=""
      />,
    );
    expect(custom).toContain('Attic');
    expect(custom).not.toContain('Upstairs');
    expect(markup).not.toContain('Marauder');
    expect(markup).not.toContain('Spells');
    expect(markup).not.toContain('parchment');
  });

  test('an open card rides over the grid with a scrim, and closes', () => {
    const markup = renderToStaticMarkup(
      <WallMap
        state={state}
        busy={new Set()}
        ink="rest"
        round={0}
        onReplay={() => {}}
        spellBusy={null}
        onCast={() => {}}
        onLamp={() => {}}
        onSwitch={() => {}}
        onCamera={() => {}}
        onMedia={() => {}}
        card={<p>Card body</p>}
        cardPlace={{ floor: 1 }}
        onCloseCard={() => {}}
        lostLine=""
        refusalLine=""
      />,
    );
    expect(markup).toContain('Card body');
    expect(markup).toContain('wall-map-scrim');
  });

  test('the old sheet’s words are gone from the shell stylesheet', () => {
    const css = source('client/src/wall/map/wall-map.css');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).not.toContain('parchment');
  });

  test('the open card is drawn as a wall card: a surface, padding and 64 px buttons', () => {
    // The speaker, camera and remote cards were left on an unstyled sheet: bare text, a photo at
    // full size in a scrolling box, and a Close that ran past the sheet's bottom edge.
    const css = source('client/src/wall/map/wall-map.css');
    expect(css).toMatch(/\.wall-map-card\s*\{[^}]*padding:\s*20px/);
    expect(css).toMatch(/\.wall-map-card\s*\{[^}]*background:\s*var\(--surface\)/);
    expect(css).toMatch(/\.wall-map-card-action,\s*\n?\.wall-map-card-close\s*\{[^}]*min-height:\s*64px/);
    expect(css).toMatch(/\.wall-map-card-shot img\s*\{[^}]*max-height:\s*300px/);
  });
});
