/**
 * The wall's new Map (wall run ISA F6; run ISA burrow-wall-map).
 * The seam between the floor canvas (WallMapFloor.tsx) and the view shell
 * (WallMap.tsx), fixed before either is built so the two lanes can work at once.
 *
 * The stage is the wall's own 1920x1080. Every length here is a stage pixel.
 */
import type { MapDevice, MapPanelBlock } from '../../api.ts';

/** No two marks a finger can press sit closer than this, centre to centre (parent ISC-110). */
export const WALL_MAP_MIN_MARK_GAP = 64;

/** The smallest a text label may render on the Map, in stage pixels. */
export const WALL_MAP_MIN_TEXT_PX = 18;

/**
 * The one exception (run ISA ISC-11, amended 2026-11-23 by Alex: "The room names are way too big"):
 * the room names and temperatures drawn on the floors may go down to this. The sheet's own text does not.
 */
export const WALL_MAP_MIN_NAME_PX = 15;

/**
 * The ink's life: 'in' draws walls and labels over WALL_MAP_DRAW_MS,
 * 'rest' holds them, 'out' wipes them over WALL_MAP_WIPE_MS.
 */
export type WallMapInk = 'in' | 'rest' | 'out';
// The approved mockup's last stroke ends at 2.34 s and its paint flood at 2.4 s (plan check).
export const WALL_MAP_DRAW_MS = 2400;
export const WALL_MAP_WIPE_MS = 700;

/** The house's own words, in the modern shell's plain language. */
export const WALL_MAP_WORDS = {
  cartoucheTop: 'Home',
  cartoucheTitle: 'Rooms',
  cartoucheSub: 'Lights, speakers and rooms at a glance',
  floor1: 'Ground floor',
  floor2: 'Upstairs',
} as const;

/** Where a mark sits, in stage px inside the floor box: the shell opens its card beside it. */
export type WallMapAnchor = { x: number; y: number };

/**
 * How the floor's plan lies in its box (run ISA ISC-19): 'upright' as drawn, or 'sideways', a quarter
 * turn so the house's long side runs across the screen (the folded Map, one floor filling the frame).
 * Only the drawing turns: every mark, name, print and the dogs sit where the turn puts them, upright.
 */
export type WallMapOrientation = 'upright' | 'sideways';

export type WallMapFloorProps = {
  floor: number;
  /** Upright when left out. */
  orientation?: WallMapOrientation;
  /** The whole panel block; the floor draws its own rooms and devices from it. */
  state: MapPanelBlock;
  /** Entity ids with a command in flight. */
  busy: ReadonlySet<string>;
  ink: WallMapInk;
  /** Which page of rooms this floor shows; the shell holds the page so the floor stays pure. */
  page?: number;
  /** Room cards on one page: four on the wide sheet, three on the small wall; four when left out. */
  pageSize?: number;
  onPage?: (page: number) => void;
  /** A lamp's own candle was pressed (every lamp has one, ISC-16): the shell sends the state it names. */
  onLamp: (device: MapDevice) => void;
  /** A switch (not a light) was pressed. */
  onSwitch: (device: MapDevice) => void;
  onCamera: (device: MapDevice, anchor?: WallMapAnchor) => void;
  onMedia: (device: MapDevice, anchor?: WallMapAnchor) => void;
};
