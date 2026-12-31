import { useState } from 'react';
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

export const MAP_DEMO_RESET_EVENT = 'burrow:map-demo-reset';
/** Tell every mounted house or Automations pane that the curated actions changed. */
export const HOUSE_ACTIONS_CHANGED_EVENT = 'burrow:house-actions-changed';

/** Tell every mounted map admin pane to read the restored sample copy again. */
export function announceMapDemoReset(): void {
  window.dispatchEvent(new Event(MAP_DEMO_RESET_EVENT));
}

export function announceHouseActionsChanged(): void {
  window.dispatchEvent(new Event(HOUSE_ACTIONS_CHANGED_EVENT));
}

export function MapDemoBanner({ onReset }: { onReset: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <aside className="card ad-card map-demo-banner" role="note">
      <p>
        <strong>Sample house is active.</strong> Edits stay in this copy. Sample actions
        do not control real devices.
      </p>
      <button
        type="button"
        className="ad-button btn btn-quiet"
        disabled={busy}
        onClick={() => {
          if (busy) return;
          if (!window.confirm('Restore the sample devices and actions? This removes changes made in this demo copy.')) return;
          setBusy(true);
          void onReset().finally(() => setBusy(false));
        }}
      >
        {busy ? 'Restoring…' : 'Restore sample data'}
      </button>
    </aside>
  );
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
