import { createContext } from 'react';

/**
 * The two wall stages. The wide one is the TV's: 1920 by 1080 (contract.ts).
 * The iPad 7th gen edition is 4:3 like its screen (2160 by 1620 px, 1080 by
 * 810 points): the same 1920 width and 1440 tall, so on the iPad at 1080 by
 * 810 it fills the screen at 0.5625 with no bands top or bottom. The board
 * is the same board, with every card given the extra 360 px of height:
 * home/places.ts holds the iPad boxes and wall-ipad.css draws them.
 */
export type WallSize = 'wide' | 'ipad';
export const WALL_IPAD_W = 1920;
export const WALL_IPAD_H = 1440;
/** A window narrower than 16:10 (width over height under 1.6) gets the 4:3 stage; 16:10 and wider keep the wide one. */
export const WALL_IPAD_BELOW = 1.6;

/**
 * The stage a window gets. `?size=ipad` or `?size=tv` asks for one outright,
 * `/panel/ipad` asks for the iPad edition, and else the window's shape
 * decides: the iPad in landscape (with or without the browser's bars) and
 * any 4:3 screen are under 1.6; a TV, laptop or 16:10 monitor are not.
 */
export function wallSizeFor(width: number, height: number, pathname = '', search = ''): WallSize {
  const asked = new URLSearchParams(search).get('size');
  if (asked === 'ipad') return 'ipad';
  if (asked === 'tv') return 'wide';
  if (pathname === '/panel/ipad') return 'ipad';
  return width / Math.max(1, height) < WALL_IPAD_BELOW ? 'ipad' : 'wide';
}

/** The stage the wall is drawing on, for the cards that fit text to their box (Today's rows, This week's verse, a memory photo). */
export const WallSizeShown = createContext<WallSize>('wide');
