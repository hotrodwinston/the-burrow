/**
 * The wall's picture kit (run ISA wall-kit ISC-5, ISC-8, ISC-120, ISC-153):
 * every picture the wall screens draw. The Pi has no emoji font, so a picture
 * is always one of these entries, never a glyph.
 *
 * The Material-style set: each entry is drawn as inline SVG on a 24 x 24 grid
 * by art.ts (`<place>/<key>`), coloured by CSS classes in kit-art.css that read
 * the design tokens, so every theme recolours the icons and one drawing serves
 * the cream card and the jewel ground alike. The masthead is the exception: it
 * is the family's painted title, still a file the Burrow serves from
 * `client/public/wall/kit/` (`root/masthead.svg`), and the only entry with no
 * inline drawing.
 *
 * The root pictures are the coin, the whole family's mark and the masthead.
 */

import { KIT_ART } from './art.ts';

/** Where the kit's files are served from: client/public/wall/kit/ in the build (the masthead). */
export const KIT_ROOT = '/wall/kit';


/** Task pictures, shop prizes, weather marks and the small marks (dinner, note, countdown, timer). */
export const KIT_GROUPS = ['task', 'shop', 'wx', 'mark'] as const;
export type KitGroup = (typeof KIT_GROUPS)[number];
/** A picture at the kit's root rather than in a group. */
export type KitPlace = KitGroup | 'root';

export type KitEntry = {
  /** The file's name without `.svg`: lower case, words joined by `-`. */
  key: string;
  /** What it shows, in words, for a person who cannot see it. */
  label: string;
  /** True when a second file is drawn for the jewel ground. */
  ground: boolean;
};

/**
 * The lists, now drawn in the Material style: each entry is inline SVG in art.ts (generated from
 * var/visual/gen_art.py), coloured by the design tokens; the masthead is still a file. A task key
 * matches its group in `shared/tasks-pictures.ts` where that list has one; `any` is the fallback in
 * both the tasks and the shop.
 */
export const KIT: Readonly<Record<KitPlace, readonly KitEntry[]>> = {
  root: [
    { key: 'koin', label: 'Burrow Koin: a gold coin with a 1', ground: true },
    { key: 'koin-small', label: 'Burrow Koin, small: a gold coin with a 1', ground: true },
    { key: 'family', label: 'The whole family: two adults and two children', ground: false },
    { key: 'masthead', label: 'The Daily Burrow, the front page title', ground: false },
  ],
  task: [
    { key: 'bed', label: 'Make the bed: a bed with a moon on the headboard', ground: true },
    { key: 'teeth', label: 'Brush teeth: a smiling tooth and a toothbrush', ground: true },
    { key: 'kitchen', label: 'The kitchen: a stove with two lit burners and an oven', ground: true },
    { key: 'dishes', label: 'Dishes: a plate, a sponge and soap bubbles', ground: true },
    { key: 'bathroom', label: 'The bathroom: a shining toilet', ground: true },
    { key: 'laundry', label: 'Laundry: a basket of clothes', ground: true },
    { key: 'book', label: 'Read: an open book with stars rising from it', ground: true },
    { key: 'piano', label: 'Piano: a piano with music notes', ground: true },
    { key: 'plants', label: 'Water the plants: a watering can and a flower pot', ground: true },
    { key: 'toys', label: 'Toys: a toy box with a teddy bear and a block', ground: true },
    { key: 'shoes', label: 'Shoes: a pair of shoes side by side', ground: true },
    { key: 'broom', label: 'Sweep: a broom and a dust pile', ground: true },
    { key: 'dogs', label: 'Feed the dogs: a dog and a full food bowl', ground: true },
    { key: 'cat', label: 'Feed the cat: a cat and a full food bowl', ground: true },
    { key: 'dressed', label: 'Get dressed: a shirt', ground: true },
    { key: 'hair', label: 'Brush hair: a hairbrush', ground: true },
    { key: 'school', label: 'Schoolwork: a slate, a pencil and an apple', ground: true },
    { key: 'table', label: 'Set the table: a plate, a cup and a candle', ground: true },
    { key: 'fold', label: 'Fold clothes: a stack of folded clothes', ground: true },
    { key: 'bath', label: 'Bath time: a bathtub with bubbles and a duck', ground: true },
    { key: 'wipe', label: 'Wipe: a spray bottle and a cloth', ground: true },
    { key: 'trash', label: 'Take out the trash: a bin with its lid', ground: true },
    { key: 'any', label: 'Any other task: a list with ticks and a star', ground: true },
  ],
  shop: [
    { key: 'dice', label: 'A board game: two dice', ground: true },
    { key: 'moon', label: 'Stay up late: a sleepy moon and a clock', ground: true },
    { key: 'ice-cream', label: 'Ice cream: a cone with two scoops and a cherry', ground: true },
    { key: 'popcorn', label: 'A movie: a box of popcorn', ground: true },
    { key: 'cupcake', label: 'A sweet treat: a cupcake with a cherry', ground: true },
    { key: 'paint', label: 'Paint: a paint palette', ground: true },
    { key: 'pizza', label: 'Pick dinner: a slice of pizza', ground: true },
    { key: 'fort', label: 'Fort night: a blanket fort with a flag', ground: true },
    { key: 'campfire', label: 'A campfire: logs and flames', ground: true },
    { key: 'gift', label: 'A surprise: a wrapped present with a bow', ground: true },
    { key: 'kite', label: 'The park: a kite with a tail', ground: true },
    { key: 'any', label: 'Anything else: a golden ticket with a star', ground: true },
  ],
  wx: [
    { key: 'clear', label: 'Clear: a sun', ground: true },
    { key: 'clear-night', label: 'Clear night: a crescent moon and stars', ground: true },
    { key: 'partly-cloudy', label: 'Partly cloudy: a sun behind a cloud', ground: true },
    { key: 'cloudy', label: 'Cloudy: two clouds', ground: true },
    { key: 'rain', label: 'Rain: a cloud with raindrops', ground: true },
    { key: 'storm', label: 'Storm: a cloud with lightning', ground: true },
    { key: 'snow', label: 'Snow: a cloud with snowflakes', ground: true },
    { key: 'fog', label: 'Fog: a cloud above three bands of mist', ground: true },
    { key: 'wind', label: 'Wind: curling gusts and a blown leaf', ground: true },
  ],
  mark: [
    { key: 'dinner', label: 'Dinner: a plate between a fork and a knife', ground: true },
    { key: 'countdown', label: 'Countdown: a calendar page with a star', ground: true },
    { key: 'timer', label: 'Timer: a stopwatch', ground: true },
    { key: 'note', label: 'The note: a pinned paper and a pen', ground: true },
  ],
};

/** The kit's lists as kitPicture reads them: KIT itself, or a test's own lists. */
export type KitLists = Readonly<Record<KitPlace, readonly KitEntry[]>>;

/**
 * A kit picture as it is drawn: its id (`<place>/<key>`), its inline drawing
 * (art.ts; null for the masthead, which is a file), the file it is served from
 * and its words. Null when the kit holds no such picture, or holds it only for
 * the other ground.
 */
export function kitPicture(place: KitPlace, key: string, on: 'card' | 'ground' = 'card', kit: KitLists = KIT): { src: string; label: string; id: string; art: string | null } | null {
  const entry = kit[place].find((item) => item.key === key);
  if (!entry) return null;
  if (on === 'ground' && !entry.ground) return null;
  const folder = place === 'root' ? KIT_ROOT : `${KIT_ROOT}/${place}`;
  const id = `${place}/${key}`;
  return { src: `${folder}/${key}${on === 'ground' ? '.ground' : ''}.svg`, label: entry.label, id, art: KIT_ART[id] ?? null };
}
