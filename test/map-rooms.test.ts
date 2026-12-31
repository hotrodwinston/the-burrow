import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';
import { writeExport } from '../server/export.ts';
import { restore } from '../server/restore-drill.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { MapRoomsView } from '../client/src/screens/MapRooms.tsx';
import { MapDevicesView } from '../client/src/screens/MapDevices.tsx';
import { MapDemoBanner } from '../client/src/screens/MapArea.tsx';
import { adminViewFromHash } from '../client/src/screens/Admin.tsx';
import type { MapMapping, MapMappingDevice } from '../client/src/api.ts';

type App = ReturnType<typeof createApp>;

function cookieFor(app: App, name: string): string {
  const raw = `map_rooms_${name.toLowerCase()}_${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query(
    `INSERT INTO sessions
       (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    sha256(raw),
    userId(name),
    at.toISOString(),
    new Date(at.getTime() + 60_000).toISOString(),
    'map-rooms-test',
  );
  return `${COOKIE}=${raw}`;
}

function appWithUsers(): App {
  const app = createApp(':memory:');
  seedUsers(app.db);
  return app;
}

async function mapCall(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return app.fetch(new Request(`http://burrow.local/api/m/map${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }));
}

async function mappingOf(app: App, cookie: string): Promise<MapMapping> {
  const response = await mapCall(app, '/mapping', { cookie });
  expect(response.status).toBe(200);
  return await response.json() as MapMapping;
}

function lastAudit(app: App, action: string): { target: string; meta: unknown } | undefined {
  const row = app.db.query<{ target: string; meta: string }, [string]>(
    `SELECT target, meta FROM audit_log
      WHERE action = ?
      ORDER BY id DESC
      LIMIT 1`,
  ).get(action);
  return row ? { target: row.target, meta: JSON.parse(row.meta) } : undefined;
}

describe('Keeper floors and rooms', () => {
  test('only an admin may add, edit, or remove floors and rooms', async () => {
    const app = appWithUsers();
    const member = cookieFor(app, 'Nora');
    const body = { name: 'Attic' };
    expect((await mapCall(app, '/floors', { method: 'POST', cookie: member, body })).status).toBe(403);
    expect((await mapCall(app, '/floors', { method: 'POST', body })).status).toBe(401);
    expect((await mapCall(app, '/rooms', { method: 'POST', cookie: member, body: { label: 'Attic', floor: 1 } })).status).toBe(403);
    app.db.close();
  });

  test('floors add, rename, reorder, refresh state, and audit', async () => {
    const app = appWithUsers();
    const admin = cookieFor(app, 'Alex');
    const added = await mapCall(app, '/floors', {
      method: 'POST',
      cookie: admin,
      body: { name: 'Attic' },
    });
    expect(added.status).toBe(200);
    const addedBody = await added.json() as { floor: { floor: number; name: string; sort: number } };
    expect(addedBody.floor).toEqual({ floor: 3, name: 'Attic', sort: 2 });
    expect(lastAudit(app, 'map.floor.add')).toEqual({
      target: '3',
      meta: { name: 'Attic' },
    });

    const state = await (await mapCall(app, '/state', { cookie: admin })).json() as {
      floors: { floor: number; name: string }[];
    };
    expect(state.floors.map((floor) => [floor.floor, floor.name])).toEqual([
      [1, 'Ground floor'],
      [2, 'Upstairs'],
      [3, 'Attic'],
    ]);

    const renamed = await mapCall(app, '/floors/3', {
      method: 'PATCH',
      cookie: admin,
      body: { name: 'Loft' },
    });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).floor.name).toBe('Loft');
    expect(lastAudit(app, 'map.floor.edit')?.target).toBe('3');

    const moved = await mapCall(app, '/floors/3', {
      method: 'PATCH',
      cookie: admin,
      body: { direction: 'up' },
    });
    expect(moved.status).toBe(200);
    const afterMove = await mappingOf(app, admin);
    expect(afterMove.floors.map((floor) => floor.floor)).toEqual([1, 3, 2]);

    expect((await mapCall(app, '/floors/1', { method: 'DELETE', cookie: admin })).status).toBe(400);
    expect((await mapCall(app, '/floors/3', { method: 'DELETE', cookie: admin })).status).toBe(200);
    expect(lastAudit(app, 'map.floor.remove')).toEqual({
      target: '3',
      meta: { name: 'Loft' },
    });
    expect((await mappingOf(app, admin)).floors.map((floor) => floor.floor)).toEqual([1, 2]);
    app.db.close();
  });

  test('rooms add with unique slugs, rename, reorder, and move between floors', async () => {
    const app = appWithUsers();
    const admin = cookieFor(app, 'Alex');
    const at = '2026-12-31T10:00:00.000Z';
    const added = await mapCall(app, '/rooms', {
      method: 'POST',
      cookie: admin,
      body: { label: 'Attic Study', floor: 1 },
    });
    expect(added.status).toBe(200);
    const room = (await added.json()).room as { id: string; label: string; floor: number; sort: number };
    expect(room).toMatchObject({ id: 'attic-study', label: 'Attic Study', floor: 1 });
    expect(lastAudit(app, 'map.room.add')).toEqual({
      target: 'attic-study',
      meta: { label: 'Attic Study', floor: 1 },
    });

    const duplicate = await mapCall(app, '/rooms', {
      method: 'POST',
      cookie: admin,
      body: { label: 'Attic Study', floor: 2 },
    });
    expect((await duplicate.json()).room.id).toBe('attic-study-2');
    const reserved = await mapCall(app, '/rooms', {
      method: 'POST',
      cookie: admin,
      body: { label: 'Outside', floor: 1 },
    });
    expect((await reserved.json()).room.id).toBe('outside-2');

    app.db.query(
      `INSERT INTO map_entities
         (entity_id, room, floor, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('light.attic_lamp', 'attic-study', 1, 'light', 'Attic lamp', at);

    const renamed = await mapCall(app, '/rooms/attic-study', {
      method: 'PATCH',
      cookie: admin,
      body: { label: 'Loft Study' },
    });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).room.label).toBe('Loft Study');

    const moved = await mapCall(app, '/rooms/attic-study', {
      method: 'PATCH',
      cookie: admin,
      body: { floor: 2 },
    });
    expect(moved.status).toBe(200);
    expect((await moved.json()).room.floor).toBe(2);
    const mapping = await mappingOf(app, admin);
    expect(mapping.devices.find((device) => device.entity_id === 'light.attic_lamp')?.floor).toBe(2);
    expect(mapping.floors.find((floor) => floor.floor === 2)?.rooms.some((entry) => entry.id === 'attic-study')).toBe(true);

    expect((await mapCall(app, '/rooms/kitchen', {
      method: 'PATCH',
      cookie: admin,
      body: { direction: 'down' },
    })).status).toBe(200);
    const reordered = await mappingOf(app, admin);
    expect(reordered.floors[0]?.rooms.slice(0, 2).map((entry) => entry.id)).toEqual(['living', 'kitchen']);
    expect(lastAudit(app, 'map.room.edit')?.target).toBe('kitchen');

    expect((await mapCall(app, '/rooms/kitchen', {
      method: 'PATCH',
      cookie: admin,
      body: { floor: 2, direction: 'up' },
    })).status).toBe(400);
    app.db.close();
  });

  test('removing a room clears its items, spells, and dog sightings; floor guards hold', async () => {
    const app = appWithUsers();
    const admin = cookieFor(app, 'Alex');
    const at = '2026-12-31T10:00:00.000Z';
    app.db.query(
      `INSERT INTO map_entities
         (entity_id, room, floor, x, y, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('light.kitchen_lamp', 'kitchen', 1, 18, 25, 'light', 'Kitchen lamp', at);
    app.db.query(
      `INSERT INTO map_spells
         (entity_id, display_name, glyph, sort, cast_by, zone)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('scene.kitchen_bright', 'Kitchen Bright', '✦', 0, 'all', 'kitchen');
    app.db.query('INSERT INTO map_dog_sightings (room, at) VALUES (?, ?)')
      .run('kitchen', at);

    expect((await mapCall(app, '/floors/1', { method: 'DELETE', cookie: admin })).status).toBe(400);
    const removed = await mapCall(app, '/rooms/kitchen', { method: 'DELETE', cookie: admin });
    expect(removed.status).toBe(200);
    expect(lastAudit(app, 'map.room.remove')).toEqual({
      target: 'kitchen',
      meta: { label: 'Kitchen', floor: 1 },
    });
    expect(
      app.db.query<Record<string, unknown>, []>(
        "SELECT room, floor, x, y, placed_by FROM map_entities WHERE entity_id = 'light.kitchen_lamp'",
      ).get(),
    ).toEqual({ room: null, floor: null, x: null, y: null, placed_by: null });
    expect(
      app.db.query<{ zone: string | null }, []>(
        "SELECT zone FROM map_spells WHERE entity_id = 'scene.kitchen_bright'",
      ).get()?.zone,
    ).toBeNull();
    expect(
      app.db.query<{ n: number }, []>(
        "SELECT COUNT(*) AS n FROM map_dog_sightings WHERE room = 'kitchen'",
      ).get()?.n,
    ).toBe(0);
    expect((await mapCall(app, '/rooms/no-such-room', { method: 'DELETE', cookie: admin })).status).toBe(404);
    expect((await mapCall(app, '/rooms/kitchen', { method: 'PATCH', cookie: admin, body: { label: '' } })).status).toBe(404);
    expect((await mapCall(app, '/rooms', { method: 'POST', cookie: admin, body: { label: 'Attic', floor: 9 } })).status).toBe(400);
    app.db.close();
  });

  test('custom floors and rooms export and restore, and malformed room files fail closed', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-map-rooms-export-'));
    const app = appWithUsers();
    try {
      app.db.query("INSERT INTO map_floors (floor, name, sort) VALUES (3, 'Attic', 2)").run();
      app.db.query("INSERT INTO map_rooms (id, label, floor, sort) VALUES ('attic', 'Attic Room', 3, 19)").run();
      const exportDir = join(tmp, 'export');
      writeExport(app.db, exportDir);
      expect(JSON.parse(readFileSync(join(exportDir, 'map', 'floors.json'), 'utf8'))).toEqual([
        { floor: 1, name: 'Ground floor', sort: 0 },
        { floor: 2, name: 'Upstairs', sort: 1 },
        { floor: 3, name: 'Attic', sort: 2 },
      ]);
      expect(
        (JSON.parse(readFileSync(join(exportDir, 'map', 'rooms.json'), 'utf8')) as { id: string }[])
          .some((room) => room.id === 'attic'),
      ).toBe(true);

      const restoredPath = join(tmp, 'restored.sqlite');
      restore(exportDir, restoredPath);
      const restored = openDb(restoredPath, allMigrations());
      expect(restored.query('SELECT floor, name, sort FROM map_floors ORDER BY sort').all()).toEqual([
        { floor: 1, name: 'Ground floor', sort: 0 },
        { floor: 2, name: 'Upstairs', sort: 1 },
        { floor: 3, name: 'Attic', sort: 2 },
      ]);
      expect(restored.query("SELECT label, floor FROM map_rooms WHERE id = 'attic'").get()).toEqual({
        label: 'Attic Room',
        floor: 3,
      });
      restored.close();

      const badDir = join(tmp, 'bad');
      writeExport(app.db, badDir);
      const roomsPath = join(badDir, 'map', 'rooms.json');
      const rooms = JSON.parse(readFileSync(roomsPath, 'utf8')) as Record<string, unknown>[];
      rooms[0]!.label = '';
      writeFileSync(roomsPath, JSON.stringify(rooms, null, 2) + '\n');
      expect(() => restore(badDir, join(tmp, 'bad-restored.sqlite'))).toThrow(
        /map\/rooms\.json row 0 is malformed/,
      );
    } finally {
      app.db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('the Rooms & floors menu renders every floor and room with edit controls', () => {
    const mapping: MapMapping = {
      floors: [
        {
          floor: 1,
          name: 'Ground floor',
          rooms: [{ id: 'kitchen', label: 'Kitchen', floor: 1 }],
        },
        {
          floor: 2,
          name: 'Loft',
          rooms: [{ id: 'attic', label: 'Attic Room', floor: 2 }],
        },
      ],
      devices: [],
      spells: [],
      spellZones: [],
      spellEntities: [],
    };
    const actions = {
      onAddFloor: () => undefined,
      onRenameFloor: () => undefined,
      onMoveFloor: () => undefined,
      onRemoveFloor: () => undefined,
      onAddRoom: () => undefined,
      onRenameRoom: () => undefined,
      onMoveRoomFloor: () => undefined,
      onMoveRoom: () => undefined,
      onRemoveRoom: () => undefined,
    };
    const html = renderToStaticMarkup(createElement(MapRoomsView, {
      mapping,
      notice: 'Added Attic Room to Loft.',
      actions,
    }));
    expect(html).toContain('Rooms &amp; floors');
    expect(html).toContain('Loft');
    expect(html).toContain('Attic Room');
    expect(html).toContain('aria-label="Name for Loft"');
    expect(html).toContain('aria-label="Name for Attic Room"');
    expect(html).toContain('aria-label="Move Loft up"');
    expect(html).toContain('aria-label="Remove Loft"');
    expect(html).toContain('aria-label="Floor for Attic Room"');
    expect(html).toContain('aria-label="Remove Attic Room"');
    expect(html).toContain('aria-label="New floor name"');
    expect(html).toContain('aria-label="New room on Loft"');
    expect(html).toContain('Added Attic Room to Loft.');
    expect(html).toContain('href="/map/keeper"');
    expect(html).not.toContain('undefined');
  });

  test('Device settings renders name, visibility, hero, and remote access controls', () => {
    const media: MapMappingDevice = {
      entity_id: 'media_player.living_tv',
      kind: 'media',
      room: 'living',
      floor: 1,
      x: null,
      y: null,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Living TV',
      hidden: false,
      remote_capable: true,
      drive_by: 'adults',
      placed_by: null,
      named_by: null,
      updated_at: '2026-12-31T10:00:00.000Z',
    };
    const hiddenLight: MapMappingDevice = {
      ...media,
      entity_id: 'light.living_lamp',
      kind: 'light',
      display_name: 'Living lamp',
      hidden: true,
      hero: 1,
      remote_capable: false,
    };
    const unplaced: MapMappingDevice = {
      ...media,
      entity_id: 'switch.drawer_lamp',
      kind: 'switch',
      room: null,
      floor: null,
      display_name: 'Drawer lamp',
      remote_capable: false,
    };
    const porchTv: MapMappingDevice = {
      ...media,
      entity_id: 'media_player.porch_tv',
      kind: 'media',
      display_name: 'Porch TV',
      remote_capable: false,
    };
    const mapping: MapMapping = {
      floors: [{
        floor: 1,
        name: 'Ground floor',
        rooms: [{ id: 'living', label: 'Living Room', floor: 1 }],
      }],
      devices: [media, hiddenLight, unplaced, porchTv],
      spells: [],
      spellZones: [],
      spellEntities: [],
      openhab: { bound: {} },
    };
    const actions = {
      onRename: () => undefined,
      onToggleHidden: () => undefined,
      onToggleHero: () => undefined,
      onDriveByChange: () => undefined,
    };
    const html = renderToStaticMarkup(createElement(MapDevicesView, {
      mapping,
      busyEntity: null,
      notice: 'Living TV has its new map name.',
      actions,
    }));
    expect(html).toContain('Device settings');
    expect(html).toContain('Living TV');
    expect(html).toContain('Living lamp');
    expect(html).toContain('Drawer lamp');
    expect(html).toContain('aria-label="Map name for Living TV"');
    expect(html).toContain('aria-label="Save name for Living TV"');
    expect(html).toContain('aria-label="Hide Living TV from the family map"');
    expect(html).toContain('aria-label="Show Living lamp on the family map"');
    expect(html).toContain('aria-label="Make hero: Living TV"');
    expect(html).toContain('aria-label="Remove hero: Living lamp"');
    expect(html).toContain('aria-label="Assign a room first to make Drawer lamp a hero"');
    expect(html).toMatch(/aria-label="Assign a room first to make Drawer lamp a hero"[^>]*disabled=""/);
    expect(html.match(/<span>Who may drive<\/span>/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Who may drive Living TV"');
    expect(html).toContain('<option value="adults" selected="">Adults only</option>');
    expect(html).toContain('<option value="all">Everyone</option>');
    expect(html).toContain('No room yet');
    expect(html).toContain('Living TV has its new map name.');
    expect(html).not.toContain('Who may drive Living lamp');
    expect(html).toContain('Remote control is not available with openHAB.');
    expect(html).not.toContain('Who may drive Porch TV');
    expect(html).toContain('aria-label="Assign a room for Drawer lamp"');
    expect(html).toContain('href="/map/keeper"');
    expect(html).toContain('placeholder="name, id, or room…"');
    expect(html).toContain('All kinds');
    expect(html).toContain('4 of 4 items');
  });

  test('demo mode banner explains the sample house and offers a restore', () => {
    const html = renderToStaticMarkup(createElement(MapDemoBanner, { onReset: async () => undefined }));
    expect(html).toContain('Sample house is active.');
    expect(html).toContain('Restore sample data');
    expect(html).toContain('Sample actions');
  });

  test('the Keeper Desk opens Rooms & floors, Device settings, and Automations', () => {
    expect(adminViewFromHash('#map')).toBe('map');
    expect(adminViewFromHash('#devices')).toBe('devices');
    expect(adminViewFromHash('#automations')).toBe('automations');
    const admin = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'screens', 'Admin.tsx'), 'utf8');
    expect(admin).toContain("label: 'Device settings'");
    expect(admin).toContain("label: 'Automations'");
    expect(admin).toContain('<MapDevicesArea />');
    expect(admin).toContain('<MapAutomationsArea />');
    expect(admin).toContain("window.addEventListener('hashchange', followHash)");
    const devices = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'screens', 'MapDevices.tsx'), 'utf8');
    expect(devices).toContain('api.updateMapMapping');
    expect(devices).toContain('display_name: name');
    expect(devices).toContain('hidden: !device.hidden');
    expect(devices).toContain('hero: device.hero === 1 ? 0 : 1');
    expect(devices).toContain('drive_by: driveBy');
    expect(devices).not.toContain('api.mapState');
  });

  test('the old placement editor CSS is gone while the Automations styles remain', () => {
    const appCss = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'app.css'), 'utf8');
    const batchCss = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'map-batch.css'), 'utf8');
    const stale = [...`${appCss}\n${batchCss}`.matchAll(/\.ad-map(?!-spell)[a-z0-9-]*/g)]
      .map((match) => match[0]);
    expect([...new Set(stale)]).toEqual([]);
    for (const selector of [
      '.ad-map-plan-canvas',
      '.ad-map-floor-picker',
      '.ad-map-board',
      '.ad-map-drawer-row',
      '.ad-map-marker-name',
      '.ad-map-names-switch',
      '.ad-map-placed-row',
    ]) {
      expect(appCss).not.toContain(selector);
      expect(batchCss).not.toContain(selector);
    }
    expect(batchCss).toContain('.ad-map-spells');
    expect(batchCss).toContain('.ad-map-spell-row');
    expect(appCss).toContain('.ad-page .ad-map-spell-row');
  });
});
