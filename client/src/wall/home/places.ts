/**
 * The home board's new places (run ISA wall-kit, build plan
 * A-R2, ISC-102): one fixed box for each coming feature, so a lane fills its
 * own box and never moves a card another lane draws into.
 *
 * Each place belongs to a lane and is filled by that lane's slot component.
 * A place is on only while its lane's file says READY; while it is off the
 * board does not draw its box at all, and every card keeps the geometry it
 * has today. The shell names the places that are on in the stage's
 * `data-places`, and wall-places.css moves the cards to make room only under
 * that attribute.
 *
 * The boxes are the approved mockup's (beats-1-home.html at ?state=fullest,
 * approved on 2026-11-22): six balances, a countdown, the weather, the Timer
 * control and the running timers all at their longest.
 * test/wall-beats-places.test.ts holds them to the stage, to their cards and
 * to each other, and holds wall-places.css to these numbers.
 */
import { READY as WEATHER } from '../weather/HeaderWeather.tsx';
import { READY as TIMER } from '../timer-start/TimerControl.tsx';
import { READY as DINNER } from '../dinner/DinnerLine.tsx';
import { READY as COUNTDOWN } from '../countdowns/CountdownLine.tsx';
import { READY as KOIN } from '../koin/KoinBadge.tsx';
import { READY as PEOPLE } from '../people/EventPeople.tsx';
import { facesChosen } from '../people/faces.tsx';
import { TODAY_BUDGET, TODAY_BUDGET_IPAD, TODAY_BUDGET_SMALL, TODAY_ROW_PX, TODAY_ROW_PX_SMALL, type TodayRowKind } from './today.ts';
import { createContext } from 'react';
import type { CalendarCountdown, GroceryDinner, MapWeather, WallPerson } from '../../api.ts';
import { comingCountdowns } from '../countdowns/countdowns.ts';
import { dinnerOn } from '../dinner/dinner.ts';
import { currentWeather } from '../weather/sky.ts';

export const WALL_PLACE_IDS = ['weather', 'timer', 'dinner', 'countdown', 'koin', 'people'] as const;
export type WallPlaceId = (typeof WALL_PLACE_IDS)[number];

/** Each place's lane switch, read from the lane's own file. */
export const WALL_PLACE_READY: Readonly<Record<WallPlaceId, boolean>> = {
  weather: WEATHER, timer: TIMER, dinner: DINNER, countdown: COUNTDOWN, koin: KOIN, people: PEOPLE,
};

/** The places that are on, in a fixed order; empty while every lane is off. */
export function wallPlacesOn(ready: Readonly<Record<WallPlaceId, boolean>> = WALL_PLACE_READY): WallPlaceId[] {
  return WALL_PLACE_IDS.filter((id) => ready[id]);
}

/**
 * The places the board draws on this house day: those that are on, less the
 * dinner on a day that has none. A day with no dinner says nothing about
 * dinner (run ISA ISC-93; the lead's call of 2026-11-22 14:01), so its place,
 * its rule and the room the Today card gives it are all left out, and the card
 * keeps the rows it keeps with the lane off. The same holds for the header's
 * weather: while the wall has no reading to say (dormant, unavailable, or over
 * a day old on `now`; ISC-32) its place is left out, so the timers keep the
 * header row and the date stays where it is. With no `now` given, the weather
 * place is left out. The faces on Today's rows wait until a parent has chosen
 * a face for someone: with none chosen (or no people on the panel) the people
 * place is left out, so the card keeps exactly the live card's rows (the lead's
 * Today-card rule, 2026-11-22). The countdown takes the Tasks card's foot only
 * on a day with a countdown still to come; with none (none in reach, or the
 * calendar block withheld) the foot keeps its "Tap your name" line, as the live
 * card does. The shell names these in the stage's `data-places`; the
 * board draws these and hands them to its cards.
 */
export function wallPlacesToday(
  on: readonly WallPlaceId[],
  dinner: readonly GroceryDinner[] | null | undefined,
  day: string,
  weather?: MapWeather,
  now?: Date,
  people?: readonly WallPerson[] | null,
  countdowns?: readonly CalendarCountdown[] | null,
): WallPlaceId[] {
  return on.filter((id) => {
    if (id === 'dinner') return dinnerOn(dinner, day) !== null;
    if (id === 'countdown') return comingCountdowns(countdowns, day).length > 0;
    if (id === 'weather') return now !== undefined && currentWeather(weather, now) !== null;
    if (id === 'people') return facesChosen(people);
    return true;
  });
}

/**
 * The places the home board draws today, for the cards that read them
 * themselves (the Today card, whose line on the board is pinned). A card drawn
 * outside the board knows no day's dinner, no weather, no chosen face and no
 * countdown, so it leaves none of them room.
 */
export const WallPlacesShown = createContext<readonly WallPlaceId[]>(wallPlacesOn().filter((id) => id !== 'dinner' && id !== 'weather' && id !== 'people' && id !== 'countdown'));

/** A box on the 1920 by 1080 stage, in CSS px; `rotate` in degrees about its centre. */
export type WallBox = { left: number; top: number; width: number; height: number; rotate?: number };

/**
 * Each place: the lane that fills it, the card it sits in, and its size. A
 * place inside a card is sized, not positioned: the card's own flow places it.
 */
export const WALL_PLACES = {
  /** The header, between the timers and the date: the sky mark, the temperature and its word (ISC-30). */
  weather: { lane: 'D3', in: 'header', width: 340, height: 104 },
  /** The header, after the running timers' pills: the wide TIMER control, or 80 by 80 when timers run (ISC-95). */
  timer: { lane: 'I', in: 'header', width: 240, minWidth: 80, height: 80 },
  /** Over the Today card's foot, inside its padding: the dinner mark, DINNER and tonight's dish (ISC-92). */
  dinner: { lane: 'D10', in: 'today', left: 76, top: 800, width: 640, height: 66 },
  /** The Tasks card's foot, in place of "Tap your name": the nearest countdown (ISC-37). */
  countdown: { lane: 'D4', in: 'tasks', width: 496, height: 62 },
  /** Under each girl's name: her balance (ISC-79). */
  koin: { lane: 'G', in: 'tasks', width: 160, height: 52 },
  /** Each Today row, between the time and the title: the event's faces (ISC-12); `pastHeight` on a struck row. */
  people: { lane: 'C', in: 'today', width: 120, height: 54, pastHeight: 48 },
} as const satisfies Record<WallPlaceId, {
  lane: string;
  in: 'header' | 'today' | 'tasks' | 'stage';
  width: number;
  height: number;
  minWidth?: number;
  pastHeight?: number;
  left?: number;
  top?: number;
  rotate?: number;
}>;

/** The cards as wall.css draws them today, for the fit claims. */
export const WALL_CARDS = {
  header: { left: 44, top: 26, width: 1832, height: 104 },
  /** Today sits at the left foot, beside Today's verse; the shorter dock gives it 52 px more height. */
  today: { left: 44, top: 560, width: 704, height: 332 },
  /** 20 px shorter than the old card, ending at 532 above Today and Today's verse (top 560). */
  tasks: { left: 44, top: 152, width: 1268, height: 380 },
  /** The photo fills the right column down to the dock, less the pinned strip's room when it shows. */
  photo: { left: 1340, top: 152, width: 536, height: 740, rotate: 1.1 },
  verse: { left: 776, top: 560, width: 536, height: 332 },
  dock: { left: 44, top: 920, width: 1832, height: 120 },
} as const satisfies Record<string, WallBox>;

/**
 * The iPad 7th gen edition's board: a 4:3 stage of the same 1920 width and
 * 1440 height (size.ts). The header stays at the top, the dock keeps its
 * 40 px foot, and the cards use the extra 360 px of stage height;
 * wall-ipad.css draws these boxes and test/wall-ipad.test.ts holds the two
 * to each other.
 */
export const WALL_IPAD_CARDS = {
  header: { left: 44, top: 26, width: 1832, height: 104 },
  today: { left: 44, top: 740, width: 704, height: 512 },
  tasks: { left: 44, top: 152, width: 1268, height: 560 },
  photo: { left: 1340, top: 152, width: 536, height: 1100, rotate: 1.1 },
  verse: { left: 776, top: 740, width: 536, height: 512 },
  dock: { left: 44, top: 1280, width: 1832, height: 120 },
} as const satisfies Record<string, WallBox>;

/**
 * The small edition's board: a 1024 by 600 stage drawn 1:1 (size.ts). The
 * cards keep the wide board's order in two columns, the header and dock are
 * 64 px tall like every other target, and wall-small.css draws these boxes;
 * the boxes sit inside the stage and do not overlap.
 */
export const WALL_SMALL_CARDS = {
  header: { left: 16, top: 8, width: 992, height: 64 },
  today: { left: 16, top: 336, width: 604, height: 176 },
  tasks: { left: 16, top: 82, width: 604, height: 242 },
  photo: { left: 632, top: 82, width: 376, height: 96, rotate: 0.6 },
  verse: { left: 632, top: 186, width: 376, height: 326 },
  dock: { left: 16, top: 524, width: 992, height: 64 },
} as const satisfies Record<string, WallBox>;

/** The pinned quick actions on the small edition: directly under the Memories button; the verse fills the space below them. */
export const PINNED_ACTIONS_SMALL: WallBox = { left: 632, top: 186, width: 376, height: 64 };

/** The dinner line on the small edition, inside Today's foot: 512 less its 12 px padding and the place's 44. */
export const DINNER_SMALL: WallBox = { left: 32, top: 456, width: 572, height: 44 };

/** The small edition's Today card with the dinner at its foot: TODAY_BUDGET_SMALL less the dinner place. */
export const TODAY_BUDGET_WITH_DINNER_SMALL = TODAY_BUDGET_SMALL - DINNER_SMALL.height;

/** The small edition's Today rows with faces: the 36 px faces' row, never less than the row's own height. */
export const TODAY_ROW_PX_WITH_PEOPLE_SMALL: Readonly<Record<TodayRowKind, number>> = {
  allday: Math.max(TODAY_ROW_PX_SMALL.allday, 36 + 15),
  past: Math.max(TODAY_ROW_PX_SMALL.past, 32 + 15),
  next: Math.max(TODAY_ROW_PX_SMALL.next, 36 + 15),
  later: Math.max(TODAY_ROW_PX_SMALL.later, 36 + 15),
};

/**
 * The pinned quick actions: the household's first few scenes, scripts and
 * automations on the front page (pinned.tsx). It sits at the right foot under
 * the photo, and it exists only while the house has a castable spell; when it
 * shows, the photo gives up its room, and when it does not, the photo fills
 * the column down to the dock.
 */
export const PINNED_ACTIONS: WallBox = { left: 1340, top: 828, width: 536, height: 64 };

/** The pinned quick actions on the iPad edition: at the right foot under the photo, as on the wide board. */
export const PINNED_ACTIONS_IPAD: WallBox = { left: 1340, top: 1188, width: 536, height: 64 };

/** The dinner line on the iPad edition, inside Today's foot: the card's bottom 1252 less its 26 px padding and the place's 66. */
export const DINNER_IPAD: WallBox = { left: 76, top: 1160, width: 640, height: 66 };

/** The Today card's room for rows with the dinner at its foot (TODAY_BUDGET less the dinner place). */
export const TODAY_BUDGET_WITH_DINNER = TODAY_BUDGET - WALL_PLACES.dinner.height;

/** The iPad edition's Today card with the dinner at its foot: TODAY_BUDGET_IPAD less the dinner place. */
export const TODAY_BUDGET_WITH_DINNER_IPAD = TODAY_BUDGET_IPAD - WALL_PLACES.dinner.height;

/**
 * A Today row's height with faces on it: the faces' box and 15 px above and
 * below, never less than the row's own height today.
 */
export const TODAY_ROW_PX_WITH_PEOPLE: Readonly<Record<TodayRowKind, number>> = {
  allday: Math.max(TODAY_ROW_PX.allday, WALL_PLACES.people.height + 30),
  past: Math.max(TODAY_ROW_PX.past, WALL_PLACES.people.pastHeight + 30),
  next: Math.max(TODAY_ROW_PX.next, WALL_PLACES.people.height + 30),
  later: Math.max(TODAY_ROW_PX.later, WALL_PLACES.people.height + 30),
};

/**
 * A girl's column on the Tasks card with her balance under her name (the
 * mockup's): the ring a little smaller, the count on a ribbon over the ring's
 * foot, then her name and her balance. Two rows of three fit with the
 * countdown at the foot; seven or more lists have no Koin place yet.
 */
export const TASKS_WITH_KOIN = {
  padTop: 18, padBottom: 12, label: 27.5, girlsTop: 12, rowGap: 16,
  ring: 132, ribbon: 34, ribbonOverlap: 22, nameGap: 6, name: 37.4, koinGap: 6,
  /** The most rows of three the Koin place is laid out for. */
  rows: 2,
} as const;
