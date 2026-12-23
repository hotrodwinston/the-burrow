/**
 * The one place a kit picture is drawn on the wall (run ISA
 * wall-kit ISC-5, ISC-120, ISC-153): never a glyph, because the Pi has no emoji
 * font. Its words are the entry's label.
 *
 * A picture with an inline drawing (art.ts) is drawn as inline SVG, coloured
 * by the design tokens; the masthead alone is a file served from /wall/kit/.
 * When the kit holds no such picture, or holds it only for the other ground, it
 * draws nothing at all: no glyph, no empty box, no broken image. A file that
 * fails to load is drawn as nothing too, from that moment on. A kit picture is
 * no photo; test/wall-memories.test.tsx names this file among the wall's
 * pictures that are not memories.
 */
import { useState } from 'react';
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
  const [failed, setFailed] = useState<string | null>(null);
  if (!picture) return null;
  if (picture.art !== null) return <KitArt id={picture.id} art={picture.art} label={picture.label} size={size} className="wall-kit-picture" />;
  if (failed === picture.src) return null;
  return (
    <img
      className="wall-kit-picture"
      src={picture.src}
      alt={picture.label}
      width={size}
      height={size}
      draggable={false}
      onError={() => setFailed(picture.src)}
    />
  );
}
