import type { IntegrationHealth } from '../../api.ts';
import './health.css';

/**
 * A small, honest word on a card that is not drawing live data.
 *
 * Every module falls back to an in-memory demo provider when it is not
 * configured, and a house whose openHAB link broke keeps drawing the last thing
 * it knew. The wall says "demo data" or "not connected" where that happens,
 * rather than letting sample rooms and sample events pass for the family's own.
 * Live data draws nothing at all.
 */
export function WallHealthChip({ health, what }: { health?: IntegrationHealth; what: string }) {
  if (!health || health.mode === 'live') return null;
  return (
    <span
      className={`wall-health wall-health-${health.mode}`}
      data-wall-health={health.mode}
      title={health.note}
    >
      {health.mode === 'demo' ? 'demo data' : `${what} not connected`}
    </span>
  );
}
