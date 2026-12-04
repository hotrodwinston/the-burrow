/**
 * THE WALL'S LIVE EARS — a light changed at the switch shows at once.
 *
 * The shell still reads GET /api/panel on its 45-second tick (ISC-20's ceiling),
 * and that read stays the only source of what the wall shows. This module adds
 * a second reason to read it: the house says an item changed, so the wall reads
 * now. It is deliberately re-read-late, not patched in place, so every value on
 * screen still comes from one authorised panel answer.
 *
 * Three rules keep it honest:
 *   - Debounced: at most one read per two seconds, with a trailing read so a
 *     burst ("all lights off" touches ten items) still ends with the last state.
 *   - Reconnecting: EventSource retries on its own, but a wall whose stream was
 *     never built (demo, or a proxy refusing it) would retry forever. The error
 *     path closes the source and reopens on a doubling delay, capped at a
 *     minute, so a quiet house costs one request a minute at most.
 *   - Silent: a stream that never fires changes nothing at all.
 */

export const WALL_LIVE_PATH = '/api/panel/events';
/** At most one panel read per this many milliseconds. */
export const WALL_LIVE_DEBOUNCE_MS = 2_000;
/** The first reopen delay after the stream drops; doubles to the cap. */
export const WALL_LIVE_RETRY_MS = 2_000;
export const WALL_LIVE_RETRY_MAX_MS = 60_000;

/** The slice of EventSource this module uses, so a test can stand in for one. */
export interface WallLiveSource {
  addEventListener(type: 'change' | 'error', listener: () => void): void;
  close(): void;
}

export type WallLiveOptions = {
  /** Where the stream lives; defaults to WALL_LIVE_PATH. */
  path?: string;
  debounceMs?: number;
  retryMs?: number;
  retryMaxMs?: number;
  /** Injected by tests: the clock the debounce counts on. */
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  /** Injected by tests: what opens the stream. */
  open?: (path: string) => WallLiveSource;
};

/**
 * Follow the house's item changes and call `reload` for them. Returns the stop
 * function; call it when the wall unmounts (it closes the stream and any timer).
 */
export function startWallLive(reload: () => void, options: WallLiveOptions = {}): () => void {
  const open =
    options.open ??
    ((path: string) => new EventSource(path) as unknown as WallLiveSource);
  if (options.open === undefined && typeof EventSource === 'undefined') {
    // Server-rendered markup has no stream; the poll still runs once mounted.
    return () => {};
  }

  const path = options.path ?? WALL_LIVE_PATH;
  const debounceMs = options.debounceMs ?? WALL_LIVE_DEBOUNCE_MS;
  const retryMs = options.retryMs ?? WALL_LIVE_RETRY_MS;
  const retryMaxMs = options.retryMaxMs ?? WALL_LIVE_RETRY_MAX_MS;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));

  let stopped = false;
  let source: WallLiveSource | null = null;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = retryMs;
  let lastRead = Number.NEGATIVE_INFINITY;

  const read = () => {
    lastRead = now();
    reload();
  };

  /** One read at once, or one trailing read when the last was under two seconds ago. */
  const changed = () => {
    if (stopped) return;
    // The house answered: the stream is good, so the next drop starts over.
    retryDelay = retryMs;
    const wait = debounceMs - (now() - lastRead);
    if (wait <= 0) {
      read();
      return;
    }
    if (pending !== undefined) return;
    pending = setTimer(() => {
      pending = undefined;
      if (!stopped) read();
    }, wait);
  };

  const connect = () => {
    if (stopped) return;
    let next: WallLiveSource;
    try {
      next = open(path);
    } catch {
      scheduleReconnect();
      return;
    }
    source = next;
    next.addEventListener('change', changed);
    next.addEventListener('error', () => {
      if (stopped || source !== next) return;
      next.close();
      source = null;
      scheduleReconnect();
    });
  };

  const scheduleReconnect = () => {
    if (stopped || retry !== undefined) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, retryMaxMs);
    retry = setTimer(() => {
      retry = undefined;
      connect();
    }, delay);
  };

  connect();

  return () => {
    stopped = true;
    source?.close();
    source = null;
    if (pending !== undefined) {
      clearTimer(pending);
      pending = undefined;
    }
    if (retry !== undefined) {
      clearTimer(retry);
      retry = undefined;
    }
  };
}
