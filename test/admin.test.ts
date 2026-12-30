import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { DB } from '../server/db.ts';
import {
  COOKIE,
  createUser,
  KEEPER_SCOPES,
  mintToken,
  mintableScopes,
  setSecret,
} from '../server/auth.ts';
import { collectExport } from '../server/export.ts';
import { did, rid, sha256, slugify } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { FAMILY, seed, seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;
type RequestInit = {
  method?: string;
  body?: unknown;
  cookie?: string;
  bearer?: string;
  userAgent?: string;
};

let tmp: string;

function freshApp(content = false): App {
  const app = createApp(join(tmp, `${rid('keeper-app')}.sqlite`));
  if (content) seed(app.db);
  else seedUsers(app.db);
  return app;
}

/** The same same-origin, cookie-bearing request shape the household UI sends. */
function req(path: string, init: RequestInit = {}): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.userAgent) headers['user-agent'] = init.userAgent;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(
  app: App,
  name: string,
  userAgent = 'keeper-test',
  created = new Date(),
): { cookie: string; raw: string; id: string } {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const id = sha256(raw);
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId(name),
      created.toISOString(),
      new Date(created.getTime() + 30 * 86_400_000).toISOString(),
      userAgent,
    );
  return { cookie: `${COOKIE}=${raw}`, raw, id };
}

function household(content = false) {
  const app = freshApp(content);
  return {
    app,
    alex: sessionFor(app, 'Alex').cookie,
    nora: sessionFor(app, 'Nora').cookie,
  };
}

const adminCall = (app: App, cookie: string, path: string, init: RequestInit = {}) =>
  app.fetch(req(`/api/admin${path}`, { ...init, cookie }));

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-admin-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * THE HUMAN-ONLY WALL, WITH THE WIDEST TOKEN THAT CAN EXIST (2026-09-06).
 *
 * The 2026-09-06 directive opened a keeper-by-proxy lane through every MODULE's
 * grown-up gate. Core identity and security administration is deliberately not
 * part of that: people, passwords, sessions, tokens, impersonation and the
 * audit log stay a signed-in person's, and `isAdmin` — which no minted token
 * can satisfy, because `*` and `admin` are not mintable — is what keeps them
 * that way.
 *
 * The probe is the widest token the system can produce: EVERY scope in
 * `mintableScopes()`, all thirteen keeper scopes included, bound to a real
 * enabled Keeper. If a lane ever leaked from a module gate to the desk, this is
 * the token that would find it.
 */
describe("the Keeper's Desk is human-only, even to the widest token", () => {
  /** Every route `handleAdmin` dispatches, plus the audit log beside it. */
  const DESK: [string, string][] = [
    ['GET', '/api/admin/stats/overview'],
    ['GET', '/api/admin/stats/log'],
    ['GET', '/api/admin/people'],
    ['POST', '/api/admin/people'],
    ['GET', '/api/admin/house/openhab'],
    ['POST', '/api/admin/people/placeholder/secret'],
    ['POST', '/api/admin/people/placeholder/unlock'],
    ['PUT', '/api/admin/people/placeholder/grants'],
    ['POST', '/api/admin/people/placeholder/disable'],
    ['POST', '/api/admin/people/placeholder/enable'],
    ['PATCH', '/api/admin/people/placeholder'],
    ['GET', '/api/admin/sessions'],
    ['DELETE', '/api/admin/sessions/placeholder'],
    ['POST', '/api/admin/impersonate/placeholder'],
    ['DELETE', '/api/admin/impersonate'],
    ['GET', '/api/admin/audit'],
    ['GET', '/api/admin/tokens'],
    ['POST', '/api/admin/tokens'],
    ['POST', '/api/admin/tokens/placeholder/revoke'],
    ['GET', '/api/admin/scopes'],
    ['GET', '/api/audit'],
  ];

  test('every mintable scope at once still opens nothing at the desk', async () => {
    const { app, alex } = household();
    // Audit the audit: the list covers the desk, and the desk answers a real
    // Keeper on every one of them — so the refusals below are the wall talking.
    expect(DESK.length).toBeGreaterThanOrEqual(20);
    const humanStatuses: string[] = [];
    for (const [method, path] of DESK) {
      const response = await app.fetch(req(path, { method, cookie: alex, body: {} }));
      humanStatuses.push(`${method} ${path} → ${response.status}`);
    }
    // One deliberate exception: ending an impersonation refuses a Keeper who
    // is not impersonating anybody, which is the route working, not a wall.
    expect(
      humanStatuses.filter(
        (line) => /→ (401|403)$/.test(line) && !line.startsWith('DELETE /api/admin/impersonate'),
      ),
    ).toEqual([]);

    const widest = mintableScopes();
    expect(widest.filter((scope) => scope.endsWith(':keeper')).length).toBe(MODULES.filter((m) => m.routes?.length).length);
    expect(widest).not.toContain('*');
    expect(widest).not.toContain('admin');
    const minted = mintToken(app.db, 'the widest token', widest, userId('Alex'));
    // It really is live: a module's grown-up gate opens for it.
    expect(
      (await app.fetch(req('/api/m/calendar/keeper', { bearer: minted.token }))).status,
    ).toBe(200);

    const opened: string[] = [];
    for (const [method, path] of DESK) {
      const response = await app.fetch(req(path, { method, bearer: minted.token, body: {} }));
      if (response.status !== 403) opened.push(`${method} ${path} → ${response.status}`);
    }
    expect(opened).toEqual([]);

    // Nothing was created, disabled, revoked or ended along the way.
    expect(
      app.db
        .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM agent_tokens WHERE revoked_at IS NOT NULL")
        .get()!.n,
    ).toBe(0);
    app.db.close();
  });
});

describe("the Keeper's Desk — people and lockouts", () => {
  test('ISC-200 a reset returns no secret, audits no secret, and the child signs in with the new password', async () => {
    const { app, alex } = household();
    const newPassword = 'starlight-9071';

    const short = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
      method: 'POST',
      body: { secret: '1234567' },
    });
    expect(short.status).toBe(400);
    expect((await json<{ message: string }>(short)).message).toBe(
      'a password needs at least 8 characters',
    );

    const reset = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
      method: 'POST',
      body: { secret: newPassword },
    });
    expect(reset.status).toBe(200);
    expect(await json<{ ok: boolean }>(reset)).toEqual({ ok: true });
    expect(JSON.stringify(await json(await adminCall(app, alex, '/people')))).not.toContain(
      'secret_hash',
    );

    const people = await json<
      { id: string; has_secret: boolean; locked: boolean; secret_hash?: string }[]
    >(await adminCall(app, alex, '/people'));
    expect(people).toHaveLength(FAMILY.length);
    expect(people.every((person) => !('secret_hash' in person))).toBe(true);
    expect(people.find((person) => person.id === userId('Nora'))).toMatchObject({
      has_secret: true,
      locked: false,
    });

    const signedIn = await app.fetch(
      req('/api/session', {
        method: 'POST',
        body: { username: 'nora', secret: newPassword },
      }),
      '198.51.100.91',
    );
    expect(signedIn.status).toBe(200);

    const audit = app.db
      .query<{ action: string; target: string | null; meta: string | null }, []>(
        "SELECT action, target, meta FROM audit_log WHERE action = 'admin.secret.reset'",
      )
      .all();
    expect(audit).toEqual([
      { action: 'admin.secret.reset', target: userId('Nora'), meta: '{}' },
    ]);
    expect(JSON.stringify(audit)).not.toContain(newPassword);
  });

  test('ISC-201 one unlock clears the spent person and shared-address budgets', async () => {
    const { app, alex } = household();
    const sharedIp = '198.51.100.42';
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    await setSecret(app.db, userId('Leo'), 'badger-den-3141');

    // Ten failures spend Nora's one password budget. Ten more, spread below
    // each sister's personal ceiling, spend this shared iPad address budget.
    for (let i = 0; i < 10; i++) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: 'nora', secret: 'wrong-password' },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(401);
    }
    for (const [name, attempts] of [
      ['Leo', 4],
      ['Eli', 3],
      ['Maya', 3],
    ] as const) {
      for (let i = 0; i < attempts; i++) {
        expect(
          (
            await app.fetch(
              req('/api/session', {
                method: 'POST',
                body: { username: name.toLowerCase(), secret: 'wrong-password' },
              }),
              sharedIp,
            )
          ).status,
        ).toBe(401);
      }
    }

    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ok = 0',
        )
        .get(sharedIp)!.n,
    ).toBe(20);
    for (const [name, secret] of [
      ['Nora', 'cathedral-4821'],
      ['Leo', 'badger-den-3141'],
    ] as const) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: name.toLowerCase(), secret },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(429);
    }

    const peopleResponse = await adminCall(app, alex, '/people');
    expect(peopleResponse.status).toBe(200);
    const locked = await json<{ id: string; locked: boolean }[]>(peopleResponse);
    expect(locked.find((person) => person.id === userId('Nora'))?.locked).toBe(true);
    expect(locked.find((person) => person.id === userId('Leo'))?.locked).toBe(true);

    const unlock = await adminCall(app, alex, `/people/${userId('Nora')}/unlock`, {
      method: 'POST',
    });
    expect(unlock.status).toBe(200);
    expect(await json<{ ok: boolean }>(unlock)).toEqual({ ok: true });
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ok = 0',
        )
        .get(sharedIp)!.n,
    ).toBe(0);

    for (const [name, secret] of [
      ['Nora', 'cathedral-4821'],
      ['Leo', 'badger-den-3141'],
    ] as const) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: name.toLowerCase(), secret },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(200);
    }
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.unlock' AND target = ?",
        )
        .get(userId('Nora'))!.n,
    ).toBe(1);
  });

  test('ISC-201 concurrent password attempts cannot outrun either lockout budget', async () => {
    const app = freshApp();
    const target = userId('Nora');
    const sharedIp = '198.51.100.43';
    await setSecret(app.db, target, 'cathedral-4821');

    // Start nineteen failures first and the correct password last. Every request
    // reaches the same real login path; a read-check-hash-write race must not
    // let the final request open a session after the budget was spent.
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        app.fetch(
          req('/api/session', {
            method: 'POST',
            body: {
              username: 'nora',
              secret: index === 19 ? 'cathedral-4821' : 'wrong-password',
            },
          }),
          sharedIp,
        ),
      ),
    );
    const statuses = responses.map((response) => response.status);
    const unauthorized = statuses.filter((status) => status === 401).length;
    const throttled = statuses.filter((status) => status === 429).length;
    expect(statuses.filter((status) => status === 200)).toHaveLength(0);
    expect(unauthorized).toBeLessThanOrEqual(10);
    expect(throttled).toBe(20 - unauthorized);
    expect(statuses.every((status) => status === 401 || status === 429)).toBe(true);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?',
        )
        .get(target)!.n,
    ).toBe(0);
  });

  test('ISC-202 create supplies a live secret and freezes the deterministic id and slug', async () => {
    const { app, alex } = household();
    const secret = 'moon-rabbit-2468';
    for (const missingSecret of [undefined, '1234567']) {
      const refused = await adminCall(app, alex, '/people', {
        method: 'POST',
        body: {
          name: `Dead Glyph ${missingSecret ?? 'empty'}`,
          username: missingSecret === undefined ? 'dead.empty' : 'dead.short',
          role: 'member',
          auth_kind: 'password',
          glyph: '◌',
          ...(missingSecret === undefined ? {} : { secret: missingSecret }),
        },
      });
      expect(refused.status).toBe(400);
    }

    const created = await adminCall(app, alex, '/people', {
      method: 'POST',
      body: {
        name: 'Luna Lovegood',
        username: 'luna.lovegood',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        birthday: '2018-06-13',
        blurb: 'a family friend',
        sort: 70,
        secret,
      },
    });
    expect(created.status).toBe(200);
    expect(JSON.stringify(await json(created))).not.toContain(secret);

    const expectedId = did('user', slugify('Luna Lovegood'));
    expect((await app.fetch(req('/api/users'))).status).toBe(404);
    expect((await app.fetch(req('/api/users', { cookie: alex }))).status).toBe(404);
    expect(
      (
        await app.fetch(
          req('/api/session', {
            method: 'POST',
            body: { username: 'luna.lovegood', secret },
          }),
        )
      ).status,
    ).toBe(200);

    const duplicate = await adminCall(app, alex, '/people', {
      method: 'POST',
      body: {
        name: 'Luna Lovegood',
        username: 'luna.copy',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        secret: 'moon-rabbit-1357',
      },
    });
    expect(duplicate.status).toBe(400);
    expect((await json<{ message: string }>(duplicate)).message).toMatch(/slug|taken|already/i);

    const row = app.db
      .query<{ id: string; slug: string; username: string; secret_hash: string | null }, [string]>(
        'SELECT id, slug, username, secret_hash FROM users WHERE id = ?',
      )
      .get(expectedId)!;
    expect(row).toMatchObject({
      id: expectedId,
      slug: 'luna-lovegood',
      username: 'luna.lovegood',
    });
    expect(row.secret_hash).not.toBe(secret);

    const createAudit = app.db
      .query<{ meta: string | null }, []>(
        "SELECT meta FROM audit_log WHERE action = 'admin.person.create'",
      )
      .get();
    expect(createAudit).toBeDefined();
    expect(JSON.stringify(createAudit)).not.toContain(secret);
  });

  test('ISC-202 create is atomic: no public roster exists and no admin row appears while hashing', async () => {
    const { app, alex } = household();
    const name = 'Atomic Rabbit';
    const secret = 'atomic-rabbit-9753';
    const preparedHash = await Bun.password.hash(secret);
    let releaseHash!: () => void;
    let hashingStarted!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseHash = resolve;
    });
    const started = new Promise<void>((resolve) => {
      hashingStarted = resolve;
    });
    const hash = spyOn(Bun.password, 'hash').mockImplementation(async () => {
      hashingStarted();
      await release;
      return preparedHash;
    });

    try {
      const creating = adminCall(app, alex, '/people', {
        method: 'POST',
        body: {
          name,
          username: 'atomic.rabbit',
          role: 'member',
          auth_kind: 'password',
          glyph: '🐇',
          secret,
        },
      });
      await started;

      const anonymousRosterDuring = await app.fetch(req('/api/users'));
      const adminRosterDuring = await app.fetch(req('/api/users', { cookie: alex }));
      const adminDuring = await json<{ name: string; has_secret: boolean }[]>(
        await adminCall(app, alex, '/people'),
      );
      const absentFromAdmin = !adminDuring.some((person) => person.name === name);

      releaseHash();
      const created = await creating;
      expect(created.status).toBe(200);
      expect(anonymousRosterDuring.status).toBe(404);
      expect(adminRosterDuring.status).toBe(404);
      expect(absentFromAdmin).toBe(true);
      const after = await json<Record<string, unknown>[]>(
        await adminCall(app, alex, '/people'),
      );
      expect(after.find((person) => person.name === name)).toEqual({
        name,
        has_secret: true,
        id: expect.any(String),
        slug: 'atomic-rabbit',
        username: 'atomic.rabbit',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        birthday: null,
        blurb: null,
        sort: 0,
        created_at: expect.any(String),
        disabled_at: null,
        // Phase 48 (ISA ISC-15, ISC-28): the desk reads and sets both words.
        pronoun: 'her',
        called: null,
        grants: [],
        locked: false,
      });
    } finally {
      releaseHash();
      hash.mockRestore();
    }
  });

  test('ISC-202 a full edit survives seedUsers and its audit names changed keys without sensitive values', async () => {
    const { app, alex } = household();
    const patch = {
      name: 'Nora Reed',
      username: 'nora2',
      glyph: '🦁',
      birthday: '2017-03-01',
      blurb: 'PRIVATE-BLURB-FIXTURE',
      sort: 31,
      role: 'admin',
    };
    const edited = await adminCall(app, alex, `/people/${userId('Nora')}`, {
      method: 'PATCH',
      body: patch,
    });
    expect(edited.status).toBe(200);

    const beforeSeed = app.db
      .query<Record<string, unknown>, [string]>(
        `SELECT id, slug, username, name, glyph, birthday, blurb, sort, role, auth_kind
           FROM users WHERE id = ?`,
      )
      .get(userId('Nora'))!;
    expect(beforeSeed).toEqual({
      id: userId('Nora'),
      slug: 'nora',
      auth_kind: 'password',
      ...patch,
    });

    seedUsers(app.db);
    expect(
      app.db
        .query<Record<string, unknown>, [string]>(
          `SELECT id, slug, username, name, glyph, birthday, blurb, sort, role, auth_kind
             FROM users WHERE id = ?`,
        )
        .get(userId('Nora')),
    ).toEqual(beforeSeed);

    const audit = app.db
      .query<{ meta: string }, []>(
        "SELECT meta FROM audit_log WHERE action = 'admin.person.edit' ORDER BY id DESC LIMIT 1",
      )
      .get()!;
    const meta = JSON.parse(audit.meta) as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(Object.keys(patch).sort());
    expect(meta.name).toBe(patch.name);
    expect(meta.glyph).toBe(patch.glyph);
    expect(meta.birthday).toBe(true);
    expect(meta.blurb).toBe(true);
    expect(audit.meta).not.toContain(patch.birthday);
    expect(audit.meta).not.toContain(patch.blurb);

    // A fresh clone still bootstraps all eight; create-only changes conflict
    // handling, not first-run population.
    const clone = freshApp();
    expect(clone.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(
      FAMILY.length,
    );

    const oneChanged = await adminCall(app, alex, `/people/${userId('Nora')}`, {
      method: 'PATCH',
      body: { name: patch.name, glyph: '🐯' },
    });
    expect(oneChanged.status).toBe(200);
    expect(
      JSON.parse(
        app.db
          .query<{ meta: string }, []>(
            "SELECT meta FROM audit_log WHERE action = 'admin.person.edit' ORDER BY id DESC LIMIT 1",
          )
          .get()!.meta,
      ),
    ).toEqual({ glyph: '🐯' });
  });

  test('ISC-203 the final keeper cannot demote themself', async () => {
    const { app, alex } = household();
    expect(
      (
        await adminCall(app, alex, `/people/${userId('Sam')}`, {
          method: 'PATCH',
          body: { role: 'member' },
        })
      ).status,
    ).toBe(200);

    const last = await adminCall(app, alex, `/people/${userId('Alex')}`, {
      method: 'PATCH',
      body: { role: 'member' },
    });
    expect(last.status).toBe(400);
    expect((await json<{ message: string }>(last)).message).toBe(
      'that would leave nobody holding the keys — make someone else a keeper first',
    );
    expect(
      app.db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?').get(
        userId('Alex'),
      )!.role,
    ).toBe('admin');
  });
});

describe("the Keeper's Desk — sessions, audit, and agent keys", () => {
  test('ISC-205 sessions expose the stored fingerprint and device, and ending one is audited', async () => {
    const app = freshApp();
    const alex = sessionFor(app, 'Alex', 'keeper-browser').cookie;
    const created = new Date(Date.now() - 3_600_000);
    const nora = sessionFor(app, 'Nora', 'Family iPad / Safari', created);

    const response = await adminCall(app, alex, '/sessions');
    expect(response.status).toBe(200);
    const sessions = await json<
      {
        id: string;
        name: string;
        user_agent: string | null;
        created_at: string;
        expires_at: string;
      }[]
    >(response);
    const target = sessions.find((session) => session.id === nora.id);
    expect(target).toEqual({
      id: nora.id,
      name: 'Nora',
      user_agent: 'Family iPad / Safari',
      created_at: created.toISOString(),
      expires_at: new Date(created.getTime() + 30 * 86_400_000).toISOString(),
    });
    expect(JSON.stringify(sessions)).not.toContain(nora.raw);

    const ended = await adminCall(app, alex, `/sessions/${nora.id}`, { method: 'DELETE' });
    expect(ended.status).toBe(200);
    expect(await json<{ ok: boolean }>(ended)).toEqual({ ok: true });
    expect(
      await json<{ user: null }>(await app.fetch(req('/api/session', { cookie: nora.cookie }))),
    ).toEqual({ user: null });
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.session.end' AND target = ?",
        )
        .get(nora.id)!.n,
    ).toBe(1);
  });

  test('ISC-205 audit reads filter by action prefix and exact actor, newest first, capped at 500', async () => {
    const { app, alex } = household();
    const actor = `user:${userId('Alex')}`;
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 510; i++) {
      app.db
        .query('INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)')
        .run(
          new Date(start + i * 1_000).toISOString(),
          actor,
          `admin.fixture.${i % 2 ? 'odd' : 'even'}`,
          String(i),
          '{}',
        );
    }
    app.db
      .query('INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)')
      .run(new Date(start + 999_000).toISOString(), 'user:someone-else', 'admin.fixture.odd', 'x', '{}');

    const response = await adminCall(
      app,
      alex,
      `/audit?limit=999&action=admin.fixture&actor=${encodeURIComponent(actor)}`,
    );
    expect(response.status).toBe(200);
    const rows = await json<{ at: string; actor: string; action: string; target: string }[]>(
      response,
    );
    expect(rows).toHaveLength(500);
    expect(rows.every((row) => row.actor === actor && row.action.startsWith('admin.fixture'))).toBe(
      true,
    );
    expect(rows[0]!.target).toBe('509');
    expect(rows.at(-1)!.target).toBe('10');
    expect(rows.every((row, index) => index === 0 || row.at <= rows[index - 1]!.at)).toBe(true);
  });

  test('ISC-206 a hash-only token works, records use, lists safely, and stops after revoke', async () => {
    const { app, alex } = household();
    const before = new Date().toISOString();
    const minted = await adminCall(app, alex, '/tokens', {
      method: 'POST',
      // Bound to Nora since ISC-530 — the owlery call below is the
      // VEHICLE for this test's claim (hashing, last_used_at, revoke), and an
      // unbound token now stops at the door for an unrelated reason.
      body: { name: 'morning helper', scopes: ['owlery:read'], user_id: userId('Nora') },
    });
    expect(minted.status).toBe(200);
    const reveal = await json<{ token: string }>(minted);
    expect(Object.keys(reveal)).toEqual(['token']);
    expect(reveal.token).toMatch(/^bt_[0-9a-f]{48}$/);

    const stored = app.db
      .query<
        {
          id: string;
          token_hash: string;
          scopes: string;
          last_used_at: string | null;
          revoked_at: string | null;
        },
        [string]
      >('SELECT id, token_hash, scopes, last_used_at, revoked_at FROM agent_tokens WHERE name = ?')
      .get('morning helper')!;
    expect(stored.token_hash).toBe(sha256(reveal.token));
    expect(stored.scopes).toBe('owlery:read');
    expect(JSON.stringify(stored)).not.toContain(reveal.token);
    expect(stored.last_used_at).toBeNull();

    const moduleGet = await app.fetch(
      req(`/api/m/owlery/mailbox?user=${userId('Nora')}`, { bearer: reveal.token }),
    );
    expect(moduleGet.status).toBe(200);
    const usedAt = app.db
      .query<{ last_used_at: string | null }, [string]>(
        'SELECT last_used_at FROM agent_tokens WHERE id = ?',
      )
      .get(stored.id)!.last_used_at;
    expect(usedAt).not.toBeNull();
    expect(usedAt! >= before).toBe(true);

    const listed = await json<Record<string, unknown>[]>(
      await adminCall(app, alex, '/tokens'),
    );
    const listRow = listed.find((row) => row.id === stored.id)!;
    expect(listRow).toMatchObject({
      id: stored.id,
      name: 'morning helper',
      scopes: ['owlery:read'],
      revoked_at: null,
    });
    expect(listRow.last_used_at).toBe(usedAt);
    expect('token_hash' in listRow).toBe(false);
    expect(JSON.stringify(listed)).not.toContain(reveal.token);

    const revoked = await adminCall(app, alex, `/tokens/${stored.id}/revoke`, {
      method: 'POST',
    });
    expect(revoked.status).toBe(200);
    expect(await json<{ ok: boolean }>(revoked)).toEqual({ ok: true });
    expect(
      (
        await app.fetch(
          req(`/api/m/owlery/mailbox?user=${userId('Nora')}`, { bearer: reveal.token }),
        )
      ).status,
    ).toBe(401);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.token.revoke' AND target = ?",
        )
        .get(stored.id)!.n,
    ).toBe(1);
    const afterRevoke = await json<Record<string, unknown>[]>(
      await adminCall(app, alex, '/tokens'),
    );
    expect(afterRevoke.find((row) => row.id === stored.id)?.revoked_at).not.toBeNull();
  });

  test('ISC-206 mintable scopes come only from the registry, use titles, and reject privileged names', async () => {
    const { app, alex } = household();
    const response = await adminCall(app, alex, '/scopes');
    expect(response.status).toBe(200);
    const scopes = await json<{ scope: string; label: string; family_only: boolean }[]>(response);
    // The registry-derived half — every module's read and write, and nothing
    // else derived. The ONE exception to "only from the registry" is the
    // hand-enumerated keeper-by-proxy list in `auth.ts`, which is deliberately
    // NOT a `${module.id}:keeper` convention: registering a module must never
    // by itself open a lane through a grown-up gate. It is added here from that
    // exported const rather than restated, so the two can never drift apart.
    // Panel-only modules have no routes, so they mint no scopes.
    const derived = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'core:write', label: 'The Burrow (core) — write' },
      ...MODULES.filter((module) => module.routes?.length).flatMap((module) => [
        { scope: `${module.id}:read`, label: `${module.title} — read` },
        { scope: `${module.id}:write`, label: `${module.title} — write` },
      ]),
    ];
    const expected = [
      ...derived,
      ...KEEPER_SCOPES.map((scope) => ({
        scope,
        label: scopes.find((option) => option.scope === scope)!.label,
      })),
    ].map((option) => ({
      ...option,
      // Parents-only implies family-only, including both explicit keeper lanes.
      family_only: ['videos:read', 'videos:write', 'videos:keeper', 'cycle:read', 'cycle:write', 'cycle:keeper', 'gringotts:read', 'gringotts:write', 'gringotts:keeper', 'tasks:read', 'tasks:write', 'tasks:keeper', 'pensieve:read', 'pensieve:write', 'pensieve:keeper', 'christmas:read', 'christmas:write', 'christmas:keeper'].includes(option.scope),
    }));
    expect([...scopes].sort((a, b) => a.scope.localeCompare(b.scope))).toEqual(
      expected.sort((a, b) => a.scope.localeCompare(b.scope)),
    );
    // Tighter than the inventory above: the ONLY scopes that are not derived
    // from the registry convention are the enumerated keeper ones. A second
    // hand-written scope could not slip in behind this.
    const derivedNames = new Set(derived.map((option) => option.scope));
    expect(derivedNames.size).toBeGreaterThan(2);
    expect(
      scopes.map(({ scope }) => scope).filter((scope) => !derivedNames.has(scope)),
    ).toEqual([...KEEPER_SCOPES]);
    // Every keeper scope is labelled, and no keeper scope is admin by another
    // name — the wall `isAdmin` guards is untouched by any of this.
    expect(KEEPER_SCOPES.length).toBeGreaterThan(0);
    for (const scope of KEEPER_SCOPES) {
      expect(`${scope} → ${scopes.find((option) => option.scope === scope)?.label ?? ''}`)
        .not.toBe(`${scope} → `);
    }
    expect(scopes.some(({ scope }) => scope === '*' || scope === 'admin')).toBe(false);
    expect(scopes.find(({ scope }) => scope === 'owlery:read')?.label).toBe(
      'Mail — read',
    );
    expect(scopes.find(({ scope }) => scope === 'owlery:read')?.label).not.toContain(
      'owlery:read',
    );

    for (const forbiddenScope of ['*', 'admin', 'not-a-module:read']) {
      const refused = await adminCall(app, alex, '/tokens', {
        method: 'POST',
        body: { name: `bad ${forbiddenScope}`, scopes: [forbiddenScope] },
      });
      expect(refused.status).toBe(400);
      expect((await json<{ message: string }>(refused)).message).toContain(forbiddenScope);
    }
    expect(
      app.db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM agent_tokens WHERE name LIKE 'bad %'",
        )
        .get()!.n,
    ).toBe(0);
  });

  test('ISC-40/207 every core admin route refuses members and guests before dispatch', async () => {
    const { app, nora } = household();
    const guest = createUser(app.db, {
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });
    const nana = sessionFor(app, guest.name).cookie;
    const routes: { method: string; path: string; body?: unknown }[] = [
      { method: 'GET', path: '/people' },
      { method: 'POST', path: '/people', body: {} },
      { method: 'PATCH', path: `/people/${userId('Alex')}`, body: {} },
      { method: 'PUT', path: `/people/${guest.id}/grants`, body: { grants: [] } },
      { method: 'POST', path: `/people/${guest.id}/disable` },
      { method: 'POST', path: `/people/${guest.id}/enable` },
      { method: 'POST', path: `/people/${userId('Nora')}/secret`, body: {} },
      { method: 'POST', path: `/people/${userId('Nora')}/unlock` },
      { method: 'GET', path: '/sessions' },
      { method: 'DELETE', path: '/sessions/session_nobody' },
      { method: 'POST', path: `/impersonate/${userId('Alex')}` },
      { method: 'DELETE', path: '/impersonate' },
      { method: 'GET', path: '/audit' },
      { method: 'GET', path: '/stats/overview' },
      { method: 'GET', path: '/stats/log' },
      { method: 'GET', path: '/tokens' },
      { method: 'POST', path: '/tokens', body: {} },
      { method: 'POST', path: '/tokens/token_nobody/revoke' },
      { method: 'GET', path: '/scopes' },
    ];
    expect(routes.length).toBeGreaterThan(0);
    for (const cookie of [nora, nana]) {
      for (const route of routes) {
        const response = await adminCall(app, cookie, route.path, {
          method: route.method,
          body: route.body,
        });
        expect(response.status).toBe(403);
        expect((await json<{ message: string }>(response)).message).toBe(
          "the keeper's desk is for grown-ups",
        );
      }
    }
  });

  test('ISC-207 both server nav payloads add Keeper only for a user admin, never a member or agent', async () => {
    const { app, alex, nora } = household();
    for (const path of ['/api/session', '/api/home']) {
      const adminPayload = await json<{ nav: { href: string }[] }>(
        await app.fetch(req(path, { cookie: alex })),
      );
      const memberPayload = await json<{ nav: { href: string }[] }>(
        await app.fetch(req(path, { cookie: nora })),
      );
      expect(adminPayload.nav.some((entry) => entry.href === '/admin')).toBe(true);
      expect(memberPayload.nav.some((entry) => entry.href === '/admin')).toBe(false);
    }

    // Bound since ISC-532 — an unbound token no longer reaches /api/home at all,
    // and this test's claim is about the NAV, so it needs to get through the
    // door to make it. Probed at its strongest: a token holding '*' (which
    // cannot be minted, only planted) bound to a MEMBER and to a KEEPER. Neither
    // is ever handed the Keeper entry, because that entry is for a person.
    const plant = (name: string, boundTo: string, scopes = '*'): string => {
      const raw = `bt_${crypto.randomUUID().replaceAll('-', '')}${crypto
        .randomUUID()
        .replaceAll('-', '')
        .slice(0, 16)}`;
      app.db
        .query(
          `INSERT INTO agent_tokens
             (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(rid('agent'), name, sha256(raw), scopes, boundTo, new Date().toISOString());
      return raw;
    };
    // The member case uses a REAL scope set, because `resolveActor` caps a bound
    // token by its person's live access — a planted '*' bound to a member is
    // capped to nothing and would 403 before reaching the nav at all.
    for (const [who, boundTo, scopes] of [
      ['a member', userId('Nora'), 'core:read'],
      ['a Keeper', userId('Alex'), '*'],
    ] as const) {
      const agentHome = await json<{ nav: { href: string }[] }>(
        await app.fetch(
          req(`/api/home?user=${boundTo}`, {
            bearer: plant(`legacy agent for ${who}`, boundTo, scopes),
          }),
        ),
      );
      expect(`${who} → ${agentHome.nav.some((entry) => entry.href === '/admin')}`).toBe(
        `${who} → false`,
      );
    }
  });

  test('ISC-200 plaintext reset and token material reach neither logs, audits, nor the full export', async () => {
    const { app, alex } = household(true);
    const newPassword = 'private-reset-8642';
    const logged: unknown[][] = [];
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    const warn = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    const error = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    let rawToken = '';
    try {
      const reset = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
        method: 'POST',
        body: { secret: newPassword },
      });
      expect(reset.status).toBe(200);
      const minted = await adminCall(app, alex, '/tokens', {
        method: 'POST',
        body: { name: 'plaintext sweep fixture', scopes: ['core:read'] },
      });
      expect(minted.status).toBe(200);
      rawToken = (await json<{ token: string }>(minted)).token;
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }

    const audits = app.db
      .query<Record<string, unknown>, []>('SELECT * FROM audit_log ORDER BY id')
      .all();
    const exported = collectExport(app.db);
    expect(audits.length).toBeGreaterThan(0);
    expect(exported.length).toBeGreaterThan(0);
    expect(rawToken.length).toBeGreaterThan(0);
    const corpus = JSON.stringify({ audits, exported, logged });
    expect(corpus).not.toContain(newPassword);
    expect(corpus).not.toContain(rawToken);
  });
});
