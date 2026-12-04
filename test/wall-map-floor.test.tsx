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
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapPanelBlock } from '../client/src/api.ts';
import type { WallMapFloorProps } from '../client/src/wall/map/contract.ts';
import { WallMapFloor } from '../client/src/wall/map/WallMapFloor.tsx';
import { WallMap, wallMapLit } from '../client/src/wall/map/WallMap.tsx';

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
      rooms: [
        { id: 'kitchen', label: 'Kitchen', cx: 0, cy: 0, temp: 21.4 },
        { id: 'study', label: 'Study', cx: 0, cy: 0 },
        { id: 'porch', label: 'Porch', cx: 0, cy: 0 },
      ],
    },
    { floor: 2, rooms: [{ id: 'landing', label: 'Landing', cx: 0, cy: 0 }] },
  ],
  devices,
  dogs: { room: 'kitchen', at: null, mode: 'den' },
  roomArt: {},
  spells: [],
  spellZones: [],
};

function floorProps(over: Partial<WallMapFloorProps> = {}): WallMapFloorProps {
  return {
    floor: 1,
    state,
    busy: new Set<string>(),
    ink: 'rest',
    width: 660,
    height: 800,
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
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(css).not.toMatch(/transition:[^;]*background/);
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
});
