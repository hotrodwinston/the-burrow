/**
 * The wall's live ears: openHAB item changes pushed to /api/panel/events, and
 * the wall reading the panel once for them instead of waiting for its tick.
 *
 * The server half is tested without a house (a feed anyone can publish to), the
 * openHAB bridge against a fake openHAB, and the client half against a fake
 * EventSource with an injected clock, so none of it depends on wall time.
 */
import { describe, expect, test } from 'bun:test';
import { OpenHabClient, type OpenHabItem } from '../server/openhab.ts';
import { createWallFeed, wallEventStream } from '../server/wall-live.ts';
import { startWallLive, WALL_LIVE_DEBOUNCE_MS } from '../client/src/wall/home/live.ts';

const item = (over: Partial<OpenHabItem> & { name: string; type: string; state: string }): OpenHabItem => over;

const readChunk = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => {
  const read = reader.read();
  const timeout = new Promise<never>((_, reject) => {
    const id = setTimeout(() => reject(new Error('no chunk within 1 s')), 1_000);
    (id as { unref?: () => void }).unref?.();
  });
  const { value } = await Promise.race([read, timeout]);
  return new TextDecoder().decode(value);
};

describe('the wall live feed', () => {
  test('a published change reaches every subscriber once, then stops after unsubscribe', () => {
    const feed = createWallFeed(() => 42);
    const first: string[] = [];
    const second: string[] = [];
    const stopFirst = feed.subscribe((change) => first.push(change.entity));
    feed.subscribe((change) => second.push(change.entity));

    feed.publish('light.kitchen');
    expect(first).toEqual(['light.kitchen']);
    expect(second).toEqual(['light.kitchen']);

    stopFirst();
    feed.publish('light.study');
    expect(first).toEqual(['light.kitchen']);
    expect(second).toEqual(['light.kitchen', 'light.study']);
  });

  test('a subscriber that throws (a closed wall) does not stop the others', () => {
    const feed = createWallFeed();
    const seen: string[] = [];
    feed.subscribe(() => {
      throw new Error('stream already closed');
    });
    feed.subscribe((change) => seen.push(change.entity));

    expect(() => feed.publish('light.kitchen')).not.toThrow();
    expect(seen).toEqual(['light.kitchen']);
  });

  test('an empty entity is not a change', () => {
    const feed = createWallFeed();
    const seen: string[] = [];
    feed.subscribe((change) => seen.push(change.entity));
    feed.publish('');
    expect(seen).toEqual([]);
  });
});

describe('the wall event stream', () => {
  test('a change written to the feed arrives as a Server-Sent Event', async () => {
    const feed = createWallFeed(() => 1_700_000_000_000);
    const controller = new AbortController();
    const response = wallEventStream(
      new Request('http://wall.test/api/panel/events', { signal: controller.signal }),
      feed,
      { heartbeatMs: 0 },
    );
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const reader = response.body!.getReader();
    feed.publish('light.kitchen');
    const chunk = await readChunk(reader);
    expect(chunk).toContain('event: change');
    expect(chunk).toContain('"entity":"light.kitchen"');
    expect(chunk).toContain('"at":1700000000000');

    controller.abort();
    await reader.cancel();
  });

  test('a quiet house keeps the stream open and warm with a comment heartbeat', async () => {
    const feed = createWallFeed();
    const controller = new AbortController();
    const response = wallEventStream(
      new Request('http://wall.test/api/panel/events', { signal: controller.signal }),
      feed,
      { heartbeatMs: 10 },
    );
    const reader = response.body!.getReader();
    const chunk = await readChunk(reader);
    expect(chunk).toBe(': ping\n\n');

    controller.abort();
    await reader.cancel();
  });

  test('closing the stream unsubscribes it from the feed', async () => {
    const feed = createWallFeed();
    const controller = new AbortController();
    const response = wallEventStream(
      new Request('http://wall.test/api/panel/events', { signal: controller.signal }),
      feed,
      { heartbeatMs: 0 },
    );
    const reader = response.body!.getReader();
    controller.abort();
    await reader.cancel();
    // The listener is gone: publishing must not throw into a closed controller.
    expect(() => feed.publish('light.kitchen')).not.toThrow();
  });
});

describe('openHAB tells the wall when an item changes', () => {
  function fakeOpenHab() {
    let events: ReadableStreamDefaultController<Uint8Array> | undefined;
    const inventory = [
      item({ name: 'Kitchen_Light', type: 'Dimmer', state: '40' }),
      item({ name: 'Study_Light', type: 'Switch', state: 'OFF' }),
    ];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/items') return Response.json(inventory);
      if (url.pathname === '/rest/events') {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { events = controller; },
          cancel() { events = undefined; },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    return {
      fetchFn,
      push: (frame: string) => events?.enqueue(new TextEncoder().encode(frame)),
    };
  }

  test('a state-changed frame reaches the listener once, with its entity id', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    const heard: string[] = [];
    const stop = client.onStateChange((entityId) => heard.push(entityId));
    await client.start();

    fake.push('data: {"topic":"openhab/items/Kitchen_Light/statechanged","payload":"{\\"value\\":\\"80\\"}","type":"ItemStateChangedEvent"}\n\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heard).toEqual(['light.kitchen']);

    stop();
    fake.push('data: {"topic":"openhab/items/Kitchen_Light/statechanged","payload":"{\\"value\\":\\"90\\"}","type":"ItemStateChangedEvent"}\n\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heard).toEqual(['light.kitchen']);
    client.stop();
  });

  test('an item the app does not map is not announced', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    const heard: string[] = [];
    client.onStateChange((entityId) => heard.push(entityId));
    await client.start();

    fake.push('data: {"topic":"openhab/items/Unknown_Thing/statechanged","payload":"{\\"value\\":\\"ON\\"}","type":"ItemStateChangedEvent"}\n\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heard).toEqual([]);
    client.stop();
  });
});

/** A stand-in EventSource: the test fires its events by hand. */
class FakeSource {
  readonly listeners = new Map<string, () => void>();
  closed = false;
  addEventListener(type: 'change' | 'error', listener: () => void): void {
    this.listeners.set(type, listener);
  }
  close(): void {
    this.closed = true;
  }
  fire(type: 'change' | 'error'): void {
    this.listeners.get(type)?.();
  }
}

function harness() {
  const opened: FakeSource[] = [];
  const timers: { id: number; run: () => void; ms: number }[] = [];
  let nextId = 0;
  let clock = 0;
  return {
    opened,
    timers,
    open: () => {
      const source = new FakeSource();
      opened.push(source);
      return source;
    },
    setTimer: (run: () => void, ms: number) => {
      const id = ++nextId;
      timers.push({ id, run, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id: ReturnType<typeof setTimeout>) => {
      const index = timers.findIndex((timer) => timer.id === (id as unknown as number));
      if (index >= 0) timers.splice(index, 1);
    },
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
    flush: () => {
      const timer = timers.shift();
      if (!timer) throw new Error('no timer scheduled');
      clock += timer.ms;
      timer.run();
    },
  };
}

describe('the wall follows the stream without a read storm', () => {
  test('the first change reads at once; a burst ends in one trailing read', () => {
    const h = harness();
    let reads = 0;
    const stop = startWallLive(() => { reads += 1; }, {
      open: h.open,
      setTimer: h.setTimer,
      clearTimer: h.clearTimer,
      now: h.now,
    });
    expect(h.opened).toHaveLength(1);

    h.opened[0]!.fire('change');
    expect(reads).toBe(1);

    // A second change inside the window waits; a third does not queue a second wait.
    h.advance(300);
    h.opened[0]!.fire('change');
    h.opened[0]!.fire('change');
    expect(reads).toBe(1);
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(WALL_LIVE_DEBOUNCE_MS - 300);

    h.flush();
    expect(reads).toBe(2);

    // Once the window has passed, the next change is immediate again.
    h.advance(WALL_LIVE_DEBOUNCE_MS);
    h.opened[0]!.fire('change');
    expect(reads).toBe(3);
    stop();
  });

  test('a dropped stream closes and reopens on a doubling delay, capped', () => {
    const h = harness();
    const stop = startWallLive(() => {}, {
      open: h.open,
      setTimer: h.setTimer,
      clearTimer: h.clearTimer,
      now: h.now,
      retryMs: 2_000,
      retryMaxMs: 5_000,
    });

    h.opened[0]!.fire('error');
    expect(h.opened[0]!.closed).toBe(true);
    expect(h.timers[0]!.ms).toBe(2_000);
    h.flush();
    expect(h.opened).toHaveLength(2);

    h.opened[1]!.fire('error');
    expect(h.timers[0]!.ms).toBe(4_000);
    h.flush();
    expect(h.opened).toHaveLength(3);

    h.opened[2]!.fire('error');
    expect(h.timers[0]!.ms).toBe(5_000);
    h.flush();
    expect(h.opened).toHaveLength(4);
    stop();
  });

  test('a change resets the reconnect delay', () => {
    const h = harness();
    const stop = startWallLive(() => {}, {
      open: h.open,
      setTimer: h.setTimer,
      clearTimer: h.clearTimer,
      now: h.now,
      retryMs: 1_000,
      retryMaxMs: 8_000,
    });
    h.opened[0]!.fire('error');
    h.flush();
    h.opened[1]!.fire('error');
    // Delay has doubled to 2 s; a change proves the stream healthy again.
    h.opened[1]!.fire('change');
    h.flush();
    h.opened[2]!.fire('error');
    expect(h.timers[0]!.ms).toBe(1_000);
    stop();
  });

  test('stopping closes the stream and forgets every timer', () => {
    const h = harness();
    const stop = startWallLive(() => {}, {
      open: h.open,
      setTimer: h.setTimer,
      clearTimer: h.clearTimer,
      now: h.now,
    });
    h.opened[0]!.fire('change');
    h.advance(10);
    h.opened[0]!.fire('change');
    expect(h.timers).toHaveLength(1);

    stop();
    expect(h.opened[0]!.closed).toBe(true);
    expect(h.timers).toHaveLength(0);
  });
});
