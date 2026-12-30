import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUser, setGrants } from '../../server/auth.ts';
import type { DB } from '../../server/db.ts';
import { classifyMedia, MEDIA_DIR } from '../../server/media.ts';
import { claimOwl, sendLetter } from '../../server/modules/owlery/index.ts';
import { seedUsers, userId } from '../../server/seed.ts';

/**
 * A house with something in every starter module that exports: the seeded family,
 * one guest, and at least one row in every durable table, plus media the export carries.
 */
export function populateEveryModule(db: DB, exportDir: string): void {
  seedUsers(db);
  populatePeople(db);
  const voiceId = populateMedia(db, exportDir);
  populateOwlery(db, voiceId);
  populateGrocery(db);
  populatePensieve(db);
  populateTasks(db);
  populateMap(db);
  populateCalendarWall(db);
}

const AT = '2026-09-01T10:00:00.000Z';
const writtenMedia: string[] = [];
/** Remove the fixture media files written to the live media folder. */
export function cleanupEveryModuleMedia(): void {
  for (const path of writtenMedia.splice(0)) rmSync(path, { force: true });
}

const alex = () => userId('Alex');
const sam = () => userId('Sam');
const leo = () => userId('Leo');
const nora = () => userId('Nora');

function populateCalendarWall(db: DB): void {
  db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved')")
    .run(`b0${'7'.repeat(32)}`, nora());
}

function populatePensieve(db: DB): void {
  db.query('INSERT INTO pensieve_people (person_id, user_id, immich_name) VALUES (?, ?, ?)')
    .run('0e4d5f8a-1b2c-4d3e-8f90-a1b2c3d4e5f6', nora(), 'Zz Fixture | Nora');
}

function populatePeople(db: DB): void {
  const guest = createUser(db, {
    name: 'Zz Fixture Guest', username: 'zz.fixture.guest', role: 'guest', auth_kind: 'password',
    glyph: '🌻', blurb: 'A fixture guest.', sort: 50,
  });
  setGrants(db, guest.id, ['grocery', 'owlery']);
}

function addMedia(db: DB, exportDir: string, bytes: Uint8Array, uploadedBy: string): string {
  const type = classifyMedia(bytes);
  if (!type) throw new Error('fixture media must be a recognised picture or sound');
  const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  db.query(
    `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, type.kind, type.mime, type.ext, bytes.byteLength, `fixture.${type.ext}`, uploadedBy, AT);
  // The Owlery export reads a voice clip from the live media folder as well as the export folder.
  mkdirSync(join(exportDir, 'media'), { recursive: true });
  writeFileSync(join(exportDir, 'media', `${id}.${type.ext}`), bytes);
  mkdirSync(MEDIA_DIR, { recursive: true });
  const live = join(MEDIA_DIR, `${id}.${type.ext}`);
  writeFileSync(live, bytes);
  writtenMedia.push(live);
  return id;
}

function populateMedia(db: DB, exportDir: string): string {
  // An audio clip, referenced by an Owlery letter: media stays alive through a restore.
  const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, ...Buffer.from('fmt Zz fixture voice')]);
  return addMedia(db, exportDir, wav, alex());
}

function populateOwlery(db: DB, voiceId: string): void {
  const sent = new Date('2026-09-01T10:00:00.000Z');
  claimOwl(db, leo(), 2, 'Zz Fixture Owl A', sent);
  claimOwl(db, nora(), 3, 'Zz Fixture Owl B', sent);
  sendLetter(db, leo(), { audience: nora(), body_text: 'Zz fixture letter.' }, sent);
  sendLetter(db, nora(), {
    audience: 'everyone',
    ink_json: JSON.stringify({ strokes: [{ p: [[10, 10], [40, 60], [80, 20]] }] }),
  }, new Date('2026-09-01T11:00:00.000Z'));
  sendLetter(db, nora(), { audience: leo(), voice_media_id: voiceId, voice_seconds: 3 }, new Date('2026-09-01T12:00:00.000Z'));
}

function populateGrocery(db: DB): void {
  const item = db.query(
    `INSERT INTO grocery_items (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  item.run('item_zz_fixture_a', 'Zz fixture item A', 'zz fixture item a', '2 zz fixture units', 'active', alex(), AT, null);
  item.run('item_zz_fixture_b', 'Zz fixture item B', 'zz fixture item b', null, 'done', sam(), AT, '2026-09-01T12:00:00.000Z');
  db.query('INSERT INTO grocery_item_requests (item_id, user_id, created_at) VALUES (?, ?, ?)')
    .run('item_zz_fixture_a', nora(), '2026-09-01T10:01:00.000Z');
}

function populateTasks(db: DB): void {
  const task = 'task_seed_bed';
  const event = db.query(`INSERT INTO tasks_events(task_id,user_id,day,part,kind,step_id,done,note,by_person,actor,at,version_seq)
    VALUES (?,?,?,'morning',?,NULL,?,?,?, ?,?,(SELECT seq FROM tasks_versions WHERE task_id='task_seed_bed' ORDER BY seq DESC LIMIT 1))`);
  event.run(task, nora(), '2026-10-24', 'mark', 1, null, nora(), `user:${nora()}`, '2026-10-24T12:00:00.000Z');
  event.run(task, nora(), '2026-10-24', 'send_back', 0, 'The blanket', alex(), `user:${alex()}`, '2026-10-24T12:01:00.000Z');
  event.run(task, nora(), '2026-10-24', 'mark', 1, null, nora(), `user:${nora()}`, '2026-10-24T12:02:00.000Z');
  db.query('INSERT INTO tasks_pardons(task_id,user_id,day,by_person,at) VALUES (?,?,?,?,?)').run(task, nora(), '2026-10-23', sam(), '2026-10-24T12:03:00.000Z');
  db.query('UPDATE tasks_tasks SET worth=7 WHERE id=?').run(task);
}

function populateMap(db: DB): void {
  db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, hero, room_x, room_y)
     VALUES ('light.zz_fixture_light', 'kitchen', 1, 18.25, 24.75, 'light', 'Zz Fixture Light', 0, ?, ?, 1, 73.5, 21.25)`,
  ).run(alex(), AT);
  db.query(
    `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by) VALUES (?, ?, ?, ?, ?)`,
  ).run('scene.zz_fixture_spell', 'Zz Fixture Spell', '✦', 0, 'all');
  db.query('INSERT INTO map_dog_sightings (room, at) VALUES (?, ?)').run('kitchen', '2026-08-03T18:30:00.000Z');
}
