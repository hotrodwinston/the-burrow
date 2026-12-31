import { createContext } from 'react';

/**
 * The three wall stages. The wide one is the TV's: 1920 by 1080 (contract.ts).
 * The iPad 7th gen edition is 4:3 like its screen (2160 by 1620 px, 1080 by
 * 810 points): the same 1920 width and 1440 tall, so on the iPad at 1080 by
 * 810 it fills the screen at 0.5625 with no bands top or bottom. The board
 * is the same board, with every card given the extra 360 px of height:
 * home/places.ts holds the iPad boxes and wall-ipad.css draws them.
 *
 * The small edition is the 1024 by 600 touchscreen's: its own stage at
 * 1024 by 600, drawn 1:1 so its words and buttons keep the wall's 20 px and
 * 64 px floor. The board is laid out again for that room (home/places.ts
 * WALL_SMALL_CARDS, wall-small.css), not the 1920 board scaled down.
 */
export type WallSize = 'wide' | 'ipad' | 'small';
export const WALL_IPAD_W = 1920;
export const WALL_IPAD_H = 1440;
/** A window narrower than 16:10 (width over height under 1.6) gets the 4:3 stage; 16:10 and wider keep the wide one. */
export const WALL_IPAD_BELOW = 1.6;
export const WALL_SMALL_W = 1024;
export const WALL_SMALL_H = 600;
/** The small edition's widest window: a 1024 by 600 screen, with or without the browser's bars. */
export const WALL_SMALL_MAX_W = 1100;
export const WALL_SMALL_MAX_H = 640;

/**
 * The stage a window gets. `?size=ipad`, `?size=small` or `?size=tv` asks for
 * one outright; `/panel/ipad` and `/panel/small` ask for an edition. Else
 * the window's shape decides: under 16:10 gets the iPad stage; a small
 * landscape window (1024 by 600 and its class) gets the small stage; a TV,
 * laptop or 16:10 monitor keeps the wide one.
 */
export function wallSizeFor(width: number, height: number, pathname = '', search = ''): WallSize {
  const asked = new URLSearchParams(search).get('size');
  if (asked === 'ipad') return 'ipad';
  if (asked === 'small') return 'small';
  if (asked === 'tv') return 'wide';
  if (pathname === '/panel/ipad') return 'ipad';
  if (pathname === '/panel/small') return 'small';
  if (width / Math.max(1, height) < WALL_IPAD_BELOW) return 'ipad';
  if (width <= WALL_SMALL_MAX_W && height <= WALL_SMALL_MAX_H) return 'small';
  return 'wide';
}

/** The stage the wall is drawing on, for the cards that fit text to their box (Today's rows, Today's verse, a memory photo). */
export const WallSizeShown = createContext<WallSize>('wide');
