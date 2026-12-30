import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  COOKIE,
  createUser,
  setGrants,
} from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { claimOwl } from '../server/modules/owlery/index.ts';
import { seed, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

let tmp: string;

function request(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers: Record<string, string> = {
    host: 'burrow.local',
    origin: 'http://burrow.local',
  };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(app: App, user: string): string {
  const raw = `${rid('guest-exclusion-session')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      user,
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'guest-exclusion-test',
    );
  return `${COOKIE}=${raw}`;
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guests-exclusion-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('guest exclusion from every family-facing surface', () => {
  test('one Map-only guest is absent from every non-empty family corpus and cannot be selected', async () => {
    const app = createApp(join(tmp, `${rid('guest-exclusion')}.sqlite`));
    seed(app.db);
    const guest = createUser(app.db, {
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
      sort: 70,
    });
    expect(setGrants(app.db, guest.id, ['map'])).toEqual(['map']);


    const now = new Date();
    const keeper = sessionFor(app, userId('Alex'));
    claimOwl(app.db, userId('Alex'), 1, 'Hedwig');
    expect(() => claimOwl(app.db, guest.id, 2, 'Guest owl')).toThrow(
      'choose somebody who lives here',
    );
    // Simulate an owl retained when an existing member becomes a guest.
    app.db.query(
      `INSERT INTO owlery_owls (user_id, portrait, name, claimed_at)
       VALUES (?, 2, 'Guest owl', ?)`,
    ).run(guest.id, now.toISOString());

    const rosterMailbox = await app.fetch(request('/api/m/owlery/mailbox', { cookie: keeper }));
    expect(rosterMailbox.status).toBe(200);
    expect((await json<{ owl: { user_id: string } | null }>(rosterMailbox)).owl?.user_id).toBe(
      userId('Alex'),
    );

    const addressGuest = await app.fetch(request('/api/m/owlery/letters', {
      method: 'POST',
      cookie: keeper,
      body: { audience: guest.id, body_text: 'Welcome.' },
    }));
    expect(addressGuest.status).toBe(400);
    expect(await addressGuest.text()).toContain('choose somebody who lives here');

    const peopleResponse = await app.fetch(request('/api/people', { cookie: keeper }));
    expect(peopleResponse.status).toBe(200);
    const people = await json<{ id: string; slug: string }[]>(peopleResponse);
    expect(people.length).toBeGreaterThan(0);
    // Profile.tsx resolves /family/:slug from this exact family-only payload.
    expect(people.find((person) => person.slug === guest.slug)).toBeUndefined();

    const panelResponse = await app.fetch(request('/api/panel'));
    expect(panelResponse.status).toBe(200);
    const panel = await json<{ blocks: Record<string, unknown> }>(panelResponse);
    expect(Object.keys(panel.blocks).length).toBeGreaterThan(0);

    const perchResponse = await app.fetch(request('/api/perch', { cookie: keeper }));
    expect(perchResponse.status).toBe(200);
    const perch = await json<{
      letters: number;
      prayers: { count: number };
      copywork: { count: number };
    }>(perchResponse);

    const familyPayloads: unknown[] = [people, panel, perch];
    expect(familyPayloads.length).toBeGreaterThan(0);
    for (const payload of familyPayloads) {
      const serialized = JSON.stringify(payload);
      expect(serialized.length).toBeGreaterThan(2);
      expect(serialized).not.toContain(guest.id);
      expect(serialized).not.toContain(guest.name);
    }
  });
});
