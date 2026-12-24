/**
 * The one place a kit picture is drawn on the wall (run ISA
 * wall-kit ISC-5, ISC-120, ISC-153): never a glyph, because the Pi has no emoji
 * font. Its words are the entry's label.
 *
 * Every picture is inline SVG from art.ts, coloured by the design tokens. When
 * the kit holds no such picture, or holds it only for the other ground, it
 * draws nothing at all: no glyph and no empty box. A kit picture is no photo.
 */
import { KIT, kitPicture, type KitLists, type KitPlace } from './kit.ts';
import { KitArt } from './KitArt.tsx';

export type KitPictureProps = {
  place: KitPlace;
  /** The entry's key in its place's list. */
  name: string;
  /** The cream card or the jewel ground: the inline drawings serve both. */
  on: 'card' | 'ground';
  /** Its width and height in CSS px: the kit's pictures are square. */
  size: number;
  /** The lists to read: KIT on the wall, a test's own lists in a test. */
  kit?: KitLists;
};

export function KitPicture({ place, name, on, size, kit = KIT }: KitPictureProps) {
  const picture = kitPicture(place, name, on, kit);
  if (!picture) return null;
  return <KitArt id={picture.id} art={picture.art} label={picture.label} size={size} className="wall-kit-picture" />;
}
