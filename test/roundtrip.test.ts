import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers } from '../server/seed.ts';

// The seam is the `bun run roundtrip` command itself: an export folder in,
// the differing paths and an exit code out (#115).
const REPO = join(import.meta.dir, '..');
const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'burrow-roundtrip-'));
  roots.push(root);
  return root;
}

function seededExport(setup: (db: DB, dir: string) => void = () => {}): { db: DB; dir: string } {
  const root = temp();
  const db = openDb(join(root, 'seeded.sqlite'), allMigrations());
  dbs.push(db);
  seedUsers(db);
  const dir = join(root, 'export');
  setup(db, dir);
  writeExport(db, dir);
  return { db, dir };
}

function roundtrip(dir: string): { exitCode: number; out: string } {
  const run = Bun.spawnSync([process.execPath, join(REPO, 'server', 'roundtrip.ts'), dir], {
    cwd: REPO,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 120_000,
  });
  return { exitCode: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

/** The lines naming a differing path. */
function differing(out: string): string[] {
  return out.split('\n').filter((line) => line.startsWith('✗'));
}

test('a file the restore cannot bring back is named, and the round trip fails', () => {
  const { dir } = seededExport();
  writeFileSync(join(dir, 'zzz-left-behind.txt'), 'no module owns this\n');

  const { exitCode, out } = roundtrip(dir);

  expect(exitCode).not.toBe(0);
  expect(out).toContain('zzz-left-behind.txt');
});

test('a seeded export comes back byte-identical, the manifest timestamp aside', () => {
  const { dir } = seededExport();

  const { exitCode, out } = roundtrip(dir);

  expect(differing(out)).toEqual([]);
  expect(out).toContain('ROUND TRIP PASSED');
  expect(exitCode).toBe(0);
});
