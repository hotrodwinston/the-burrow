import type { MapMappingDevice } from '../api.ts';
import { Masthead } from '../ui.tsx';
import '../map-admin.css';

export const MAP_KIND_WORDS: Record<MapMappingDevice['kind'], string> = {
  light: 'Light',
  switch: 'Switch',
  media: 'Media',
  camera: 'Camera',
  door: 'Door',
  motion: 'Motion',
  temp: 'Temperature',
};

export function mapAreaMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function MapAreaLoading({
  title,
  sub,
  notice,
  loaded,
  onRetry,
}: {
  title: string;
  sub: string;
  notice: string | null;
  loaded: boolean;
  onRetry: () => void;
}) {
  return (
    <section className="ad-section ad-map-rooms">
      <Masthead title={title} sub={sub} />
      <p className="map-rooms-notice" role={notice ? 'alert' : 'status'}>
        {notice ?? `Opening ${title.toLowerCase()}…`}
      </p>
      {loaded && notice ? (
        <button type="button" className="ad-button" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </section>
  );
}
