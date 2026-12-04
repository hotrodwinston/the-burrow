import { describe, expect, test } from 'bun:test';
import {
  announce,
  announceStatus,
  announceTarget,
  cleanAnnouncement,
  MAX_ANNOUNCE_CHARS,
} from '../server/announce.ts';
import { HttpError } from '../server/lib/http.ts';

const ENV = { BURROW_ANNOUNCE_ENTITY: 'text.kitchen_speaker' };

const fakeHouse = (calls: { target: string; text: string }[], failure?: Error) => ({
  announce: async (target: string, text: string) => {
    if (failure) throw failure;
    calls.push({ target, text });
  },
});

describe('the house announcement is set up only by naming a text entity', () => {
  test('nothing configured: off', () => {
    expect(announceStatus({})).toEqual({ configured: false });
    expect(announceTarget({})).toBeNull();
  });

  test('a text entity turns it on', () => {
    expect(announceStatus(ENV)).toEqual({ configured: true });
    expect(announceTarget(ENV)).toBe('text.kitchen_speaker');
  });

  test('anything but a text entity is refused as configuration', () => {
    expect(announceTarget({ BURROW_ANNOUNCE_ENTITY: 'light.kitchen' })).toBeNull();
    expect(announceTarget({ BURROW_ANNOUNCE_ENTITY: 'kitchen speaker' })).toBeNull();
    expect(announceTarget({ BURROW_ANNOUNCE_ENTITY: '   ' })).toBeNull();
  });
});

describe('what the house says', () => {
  test('is cleaned of control characters and runs of space, and nothing else', () => {
    expect(cleanAnnouncement('  Dinner\u0000 is   ready \n')).toBe('Dinner is ready');
    expect(cleanAnnouncement('Dinner’s ready')).toBe('Dinner’s ready');
  });

  test('an empty sentence, a non-string, or one over the cap is a clean 400', () => {
    for (const bad of ['', '   ', 42, null, undefined, 'x'.repeat(MAX_ANNOUNCE_CHARS + 1)]) {
      expect(() => cleanAnnouncement(bad)).toThrow(HttpError);
      try {
        cleanAnnouncement(bad);
      } catch (error) {
        expect((error as HttpError).status).toBe(400);
      }
    }
  });

  test('says the clean sentence to the configured target', async () => {
    const calls: { target: string; text: string }[] = [];
    await expect(announce(' Dinner  is ready ', ENV, fakeHouse(calls))).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ target: 'text.kitchen_speaker', text: 'Dinner is ready' }]);
  });

  test('unconfigured says nothing at all', async () => {
    const calls: { target: string; text: string }[] = [];
    await expect(announce('hello', {}, fakeHouse(calls))).rejects.toMatchObject({ status: 503 });
    expect(calls).toEqual([]);
  });

  test('a house that cannot answer is a 502, never the upstream text', async () => {
    const failure = new Error('openHAB 500: trace of the item name');
    const error = await announce('hello', ENV, fakeHouse([], failure)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(502);
    expect(String((error as HttpError).message)).not.toContain('trace');
    expect(String((error as HttpError).message)).not.toContain('kitchen_speaker');
  });

  test('the sentence is never logged', async () => {
    const seen: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;
    console.log = (...args: unknown[]) => { seen.push(args.join(' ')); };
    console.error = (...args: unknown[]) => { seen.push(args.join(' ')); };
    console.warn = (...args: unknown[]) => { seen.push(args.join(' ')); };
    try {
      await announce('the surprise is a bicycle', ENV, fakeHouse([]));
      await announce('the surprise is a bicycle', {}, fakeHouse([])).catch(() => {});
    } finally {
      console.log = originalLog;
      console.error = originalError;
      console.warn = originalWarn;
    }
    expect(seen.join('\n')).not.toContain('bicycle');
  });
});
