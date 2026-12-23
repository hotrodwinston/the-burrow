/**
 * One inline kit drawing (art.ts): an SVG on the 24 x 24 grid whose colours are
 * CSS classes (kit-art.css) that read the design tokens. One drawing serves the
 * cream card and the jewel ground, and each theme recolours it.
 *
 * The markup comes from art.ts alone, never from a person or the network.
 */
import './kit-art.css';

export type KitArtProps = {
  /** `<place>/<key>` as KIT (kit.ts) names them; drawn as `data-kit`. */
  id: string;
  /** The drawing: SVG children, from KIT_ART. */
  art: string;
  /** What it shows, in words. */
  label: string;
  /** Its width and height in CSS px: the drawings are square. */
  size: number;
  /** The class the wall's CSS sizes and places it by (wall-kit-picture, tasks-kit-img). */
  className: string;
};

export function KitArt({ id, art, label, size, className }: KitArtProps) {
  return (
    <svg
      className={`${className} kit-art`}
      data-kit={id}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role="img"
      aria-label={label}
      focusable="false"
      dangerouslySetInnerHTML={{ __html: art }}
    />
  );
}
