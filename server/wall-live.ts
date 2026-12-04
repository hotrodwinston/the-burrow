/**
 * WALL LIVE — the house's push path to the kitchen wall.
 *
 * The wall reads GET /api/panel on a 45-second tick (ISC-20's ceiling). That is
 * fine for the calendar, but a light switched at the switch would take up to
 * three quarters of a minute to show. openHAB already streams item changes to
 * this server over /rest/events (`OpenHabClient.connectEvents`); this module
 * carries those changes to the wall, so the wall can read the panel at once.
 *
 * One feed, two ways to reach it:
 *   - `wallFeed` is a plain publish/subscribe pair, so a test can publish
 *     without a house.
 *   - `wallEventStream` is the Server-Sent Events route: it subscribes the
 *     wall's connection to the feed and keeps it warm with a comment heartbeat.
 *
 * A transport that pushes nothing yet (Home Assistant or the demo house) simply
 * never publishes: the stream stays open and quiet, and the wall's normal poll
 * still runs. No route ever fails because a house cannot push.
 *
 * This is not a data channel. The event body names one item only; the wall
 * responds by reading the panel through the usual path, so every value the wall
 * shows still comes from one authorised read.
 */
import { sharedHomeAssistant } from './ha.ts';

export type WallChange = { entity: string; at: number };

export type WallFeed = {
  /** Listen for item changes; returns the unsubscribe. */
  subscribe: (listener: (change: WallChange) => void) => () => void;
  /** A house item changed. `at` is stamped here, for tests. */
  publish: (entity: string, at?: number) => void;
};

export function createWallFeed(clock: () => number = Date.now): WallFeed {
  const listeners = new Set<(change: WallChange) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(entity, at = clock()) {
      if (!entity) return;
      const change = { entity, at };
      // Copied before the walk: a listener that unsubscribes itself (a wall
      // closing mid-send) must not disturb the others.
      for (const listener of [...listeners]) {
        try {
          listener(change);
        } catch {
          /* a closed wall stream is not the house's problem */
        }
      }
    },
  };
}

/** The process's one feed: openHAB publishes here, every wall connection reads it. */
export const wallFeed = createWallFeed();

type ItemPush = {
  onStateChange: (listener: (entity: string) => void) => () => void;
};

function canPushItems(house: unknown): house is ItemPush {
  return !!house && typeof (house as ItemPush).onStateChange === 'function';
}

let connecting = false;

/**
 * Attach the live transport's item changes to the feed, once per process.
 * Called when the first wall connects to the stream, so a house that never
 * opens the wall pays nothing.
 */
export function connectWallFeed(feed: WallFeed = wallFeed): void {
  if (connecting) return;
  connecting = true;
  void (async () => {
    const house = await sharedHomeAssistant();
    // Home Assistant and the demo house have no item push wired yet: staying
    // silent is the honest answer, and the 45-second read still covers them.
    // Asked by feature, not by class: the openHAB client carries the listener
    // registry, and the Home Assistant one deliberately does not.
    if (!canPushItems(house)) return;
    house.onStateChange((entity) => feed.publish(entity));
  })().catch(() => {
    // The house was not reachable just now. The next wall connection tries again.
    connecting = false;
  });
}

/** How often the stream sends a comment, so a proxy never times it out. */
export const WALL_HEARTBEAT_MS = 25_000;

/**
 * GET /api/panel/events: one wall's Server-Sent Events connection.
 *
 * The route inherits the panel's proxy-header 404 and is GET-only with no
 * body. Each event is `change` with `{ entity, at }`; the wall debounces and
 * re-reads the panel. Closing the connection (or the client going away) is the
 * only cleanup there is.
 */
export function wallEventStream(
  request: Request,
  feed: WallFeed = wallFeed,
  options: { heartbeatMs?: number } = {},
): Response {
  connectWallFeed(feed);
  const heartbeatMs = options.heartbeatMs ?? WALL_HEARTBEAT_MS;
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        unsubscribe = undefined;
        if (heartbeat !== undefined) clearInterval(heartbeat);
        heartbeat = undefined;
        try {
          controller.close();
        } catch {
          /* already closed by the runtime */
        }
      };
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          stop();
        }
      };

      unsubscribe = feed.subscribe(({ entity, at }) => {
        write(`event: change\ndata: ${JSON.stringify({ entity, at })}\n\n`);
      });

      if (heartbeatMs > 0) {
        heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs);
        // A heartbeat must never hold the process (or a test) open.
        (heartbeat as { unref?: () => void }).unref?.();
      }

      request.signal.addEventListener('abort', stop, { once: true });
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      unsubscribe = undefined;
      if (heartbeat !== undefined) clearInterval(heartbeat);
      heartbeat = undefined;
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      // nginx and friends would otherwise buffer the events into silence.
      'x-accel-buffering': 'no',
    },
  });
}
