/**
 * ISC-13 (run ISA burrow-wall-command-center): every block the wall shows today
 * is on the home board or one tap from it. The places live in the lanes'
 * contract (`WALL_BLOCK_PLACES`); the blocks come from the server's registry
 * (every module with a `panel`) and from the real GET /api/panel answer. A
 * future module that puts a block on the wall fails here until it is placed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { BurrowModule } from '../server/module.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers } from '../server/seed.ts';
import { WALL_BLOCK_PLACES, WALL_DOCK, type WallView } from '../client/src/wall/contract.ts';

const VIEWS: readonly WallView[] = ['home', 'day', 'family', 'house'];
const DOOR_IDS = WALL_DOCK.map((d) => d.id as string).filter((id) => id !== 'pat');

/** Modules that put a block on the wall and have no place on it. */
function unplaced(mods: readonly Pick<BurrowModule, 'id' | 'panel'>[], places: Record<string, readonly WallView[]>): string[] {
  return mods.filter((m) => typeof m.panel === 'function').map((m) => m.id).filter((id) => !(places[id]?.length));
}

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-blocks-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('ISC-13 every wall block is on the home board or one tap away', () => {
  test('reachable: each registered module with a wall block has a place', () => {
    const withBlocks = MODULES.filter((m) => typeof m.panel === 'function').map((m) => m.id);
    expect(withBlocks.length, 'the registry corpus is not empty').toBeGreaterThan(5);
    expect(unplaced(MODULES, WALL_BLOCK_PLACES)).toEqual([]);
  });

  test('reachable: a new module with a wall block and no place is caught', () => {
    const future = { id: 'future-module', panel: () => ({}) } as Pick<BurrowModule, 'id' | 'panel'>;
    expect(unplaced([...MODULES, future], WALL_BLOCK_PLACES)).toEqual(['future-module']);
    // A module that stays off the wall needs no place.
    const offWall = { id: 'quiet-module' } as Pick<BurrowModule, 'id' | 'panel'>;
    expect(unplaced([...MODULES, offWall], WALL_BLOCK_PLACES)).toEqual([]);
  });

  test('reachable: every place is the home board or a door the dock opens, and none is stale', () => {
    const registered = new Set(MODULES.filter((m) => typeof m.panel === 'function').map((m) => m.id));
    for (const [id, places] of Object.entries(WALL_BLOCK_PLACES)) {
      expect(registered.has(id), `${id} is placed but has no wall block in the registry`).toBe(true);
      expect(places.length, `${id} has no place`).toBeGreaterThan(0);
      for (const place of places) {
        expect(VIEWS, `${id}: ${place} is not a wall view`).toContain(place);
        if (place !== 'home') expect(DOOR_IDS, `${id}: ${place} is not a dock door`).toContain(place);
      }
    }
  });

  test('reachable: every block in the real GET /api/panel answer is placed', async () => {
    const app = createApp(join(tmp, 'blocks.sqlite'));
    try {
      seedUsers(app.db);
      const res = await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { blocks: Record<string, unknown> };
      const shown = Object.keys(body.blocks);
      expect(shown.length, 'the wall answer corpus is not empty').toBeGreaterThan(5);
      expect(shown.filter((id) => !(WALL_BLOCK_PLACES[id]?.length))).toEqual([]);
    } finally {
      app.db.close();
    }
  });
});
