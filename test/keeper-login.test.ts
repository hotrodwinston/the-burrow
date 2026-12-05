import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, setSecret } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  SHIPPED_KEEPER_PASSWORD,
  applyKeeperPassword,
  issueSecrets,
  keeperAccount,
  keeperLoginState,
  seed,
  userId,
} from '../server/seed.ts';

let dir: string;
let db: DB;
let savedUser: string | undefined;
let savedPassword: string | undefined;
let savedForce: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-keeper-login-'));
  db = openDb(join(dir, 'house.sqlite'), allMigrations());
  seed(db);
  savedUser = process.env.BURROW_KEEPER_USERNAME;
  savedPassword = process.env.BURROW_KEEPER_PASSWORD;
  savedForce = process.env.BURROW_KEEPER_PASSWORD_FORCE;
  delete process.env.BURROW_KEEPER_USERNAME;
  delete process.env.BURROW_KEEPER_PASSWORD;
  delete process.env.BURROW_KEEPER_PASSWORD_FORCE;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (savedUser === undefined) delete process.env.BURROW_KEEPER_USERNAME;
  else process.env.BURROW_KEEPER_USERNAME = savedUser;
  if (savedPassword === undefined) delete process.env.BURROW_KEEPER_PASSWORD;
  else process.env.BURROW_KEEPER_PASSWORD = savedPassword;
  if (savedForce === undefined) delete process.env.BURROW_KEEPER_PASSWORD_FORCE;
  else process.env.BURROW_KEEPER_PASSWORD_FORCE = savedForce;
});

function hashOf(username: string): string | null {
  return (
    db
      .query<{ secret_hash: string | null }, [string]>('SELECT secret_hash FROM users WHERE username = ?')
      .get(username)?.secret_hash ?? null
  );
}

function cookieFor(app: ReturnType<typeof createApp>, name: string): string {
  const raw = `keeper-login-${crypto.randomUUID()}`;
  app.db
    .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'keeper-login-test');
  return `${COOKIE}=${raw}`;
}

describe('the compose stack default Keeper sign-in', () => {
  test('a password from the environment arms the first grown-up', async () => {
    expect(keeperAccount(db)?.username).toBe('alex');
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(db)).toBe('alex');
    expect(await Bun.password.verify('burrow-keeper', hashOf('alex')!)).toBe(true);
  });

  test('BURROW_KEEPER_USERNAME picks a different account', async () => {
    process.env.BURROW_KEEPER_USERNAME = 'Sam';
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(db)).toBe('sam');
    expect(await Bun.password.verify('burrow-keeper', hashOf('sam')!)).toBe(true);
    expect(hashOf('alex')).toBeNull();
  });

  test('a short password and an unknown name are refused without stopping the house', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'short';
    expect(await applyKeeperPassword(db)).toBeNull();
    expect(hashOf('alex')).toBeNull();

    process.env.BURROW_KEEPER_USERNAME = 'nobody';
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(db)).toBeNull();
  });

  test('the generated credentials file never repeats the environment password', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    const lines = await issueSecrets(db);
    expect(lines).toHaveLength(6);
    const keeperLine = lines.find((line) => line.startsWith('alex'))!;
    expect(keeperLine).toContain('BURROW_KEEPER_PASSWORD');
    expect(keeperLine).not.toContain('burrow-keeper');
    expect(await Bun.password.verify('burrow-keeper', hashOf('alex')!)).toBe(true);
    // Everyone else still gets their own generated passphrase.
    expect(lines.filter((line) => line.includes('BURROW_KEEPER_PASSWORD'))).toHaveLength(1);
  });

  test('with no environment password, seeding behaves as before', async () => {
    const lines = await issueSecrets(db);
    expect(lines).toHaveLength(6);
    expect(lines.some((line) => line.includes('BURROW_KEEPER_PASSWORD'))).toBe(false);
    expect(hashOf('alex')).not.toBeNull();
  });
});

describe('the in-app warning state', () => {
  test('a random seeded secret is neither the shipped value nor an env override', async () => {
    await issueSecrets(db);
    expect(await keeperLoginState(db)).toEqual({
      username: 'alex',
      env_override: false,
      shipped_default: false,
    });
  });

  test('the shipped value is reported until a real password replaces it', async () => {
    await setSecret(db, userId('Alex'), SHIPPED_KEEPER_PASSWORD);
    expect(await keeperLoginState(db)).toEqual({
      username: 'alex',
      env_override: false,
      shipped_default: true,
    });
    await setSecret(db, userId('Alex'), 'a-real-passphrase-9');
    expect(await keeperLoginState(db)).toEqual({
      username: 'alex',
      env_override: false,
      shipped_default: false,
    });
  });

  test('the environment override is reported on its own too', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'family-secret-9';
    await applyKeeperPassword(db);
    expect(await keeperLoginState(db)).toEqual({
      username: 'alex',
      env_override: true,
      shipped_default: false,
    });
  });
});

describe('the shipped compose defaults cannot drift', () => {
  const root = join(import.meta.dir, '..');
  // `Bun.YAML` is newer than the pinned @types/bun, so name its shape here.
  const yaml = (Bun as unknown as { YAML: { parse(text: string): unknown } }).YAML;

  test.each(['docker-compose.yml', 'docker-compose.portainer.yml'])('%s ships SHIPPED_KEEPER_PASSWORD', (file) => {
    const doc = yaml.parse(readFileSync(join(root, file), 'utf8')) as {
      services: { burrow: { environment: Record<string, string> } };
    };
    const value = doc.services.burrow.environment.BURROW_KEEPER_PASSWORD;
    // The whole point: a compose default that differs from the constant the
    // warning checks would make the notice lie in one direction or the other.
    expect(value).toBe(`\${BURROW_KEEPER_PASSWORD:-${SHIPPED_KEEPER_PASSWORD}}`);
    expect(SHIPPED_KEEPER_PASSWORD.length).toBeGreaterThanOrEqual(8);
  });
});

describe('the admin endpoint that feeds the warning', () => {
  test('an admin reads the flags and a member is refused', async () => {
    const app = createApp(':memory:');
    seed(app.db);
    process.env.BURROW_KEEPER_PASSWORD = SHIPPED_KEEPER_PASSWORD;
    await applyKeeperPassword(app.db);

    const ask = (name: string) =>
      app.fetch(
        new Request('http://burrow.local/api/admin/keeper-login', {
          headers: { host: 'burrow.local', cookie: cookieFor(app, name) },
        }),
        '127.0.0.1',
        false,
      );

    const admin = await ask('Alex');
    expect(admin.status).toBe(200);
    expect(await admin.json()).toEqual({ username: 'alex', env_override: true, shipped_default: true });

    const member = await ask('Maya');
    expect(member.status).toBe(403);
  });
});

describe('a password set in the app outranks the stack', () => {
  test('the environment leaves an in-app password alone at the next start', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(db)).toBe('alex');

    await setSecret(db, userId('Alex'), 'our-own-passphrase-9');

    expect(await applyKeeperPassword(db)).toBeNull();
    expect(await Bun.password.verify('our-own-passphrase-9', hashOf('alex')!)).toBe(true);
    expect(await Bun.password.verify('burrow-keeper', hashOf('alex')!)).toBe(false);
    expect(await keeperLoginState(db)).toEqual({
      username: 'alex',
      env_override: false,
      shipped_default: false,
    });
  });

  test('a password the environment already set is not rewritten', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(db)).toBe('alex');
    const first = hashOf('alex');
    expect(await applyKeeperPassword(db)).toBe('alex');
    expect(hashOf('alex')).toBe(first);
  });

  test('BURROW_KEEPER_PASSWORD_FORCE resets an in-app password', async () => {
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    await applyKeeperPassword(db);
    await setSecret(db, userId('Alex'), 'our-own-passphrase-9');

    process.env.BURROW_KEEPER_PASSWORD = 'recovery-passphrase-9';
    process.env.BURROW_KEEPER_PASSWORD_FORCE = '1';
    expect(await applyKeeperPassword(db)).toBe('alex');
    expect(await Bun.password.verify('recovery-passphrase-9', hashOf('alex')!)).toBe(true);

    delete process.env.BURROW_KEEPER_PASSWORD_FORCE;
    expect(await applyKeeperPassword(db)).toBe('alex');
    expect(await Bun.password.verify('recovery-passphrase-9', hashOf('alex')!)).toBe(true);
  });

  test('the People & secrets route hands control to the app', async () => {
    const app = createApp(':memory:');
    seed(app.db);
    process.env.BURROW_KEEPER_PASSWORD = 'burrow-keeper';
    expect(await applyKeeperPassword(app.db)).toBe('alex');

    const response = await app.fetch(
      new Request(`http://burrow.local/api/admin/people/${userId('Alex')}/secret`, {
        method: 'POST',
        headers: {
          host: 'burrow.local',
          origin: 'http://burrow.local',
          'content-type': 'application/json',
          cookie: cookieFor(app, 'Alex'),
        },
        body: JSON.stringify({ secret: 'our-own-passphrase-9' }),
      }),
      '127.0.0.1',
      false,
    );
    expect(response.status).toBe(200);
    expect(await applyKeeperPassword(app.db)).toBeNull();
    expect(await keeperLoginState(app.db)).toEqual({
      username: 'alex',
      env_override: false,
      shipped_default: false,
    });
  });
});
