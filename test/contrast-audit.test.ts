import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { audit, contrast, readThemes } from '../tools/contrast-audit.ts';

const TOKENS = resolve(import.meta.dir, '..', 'design', 'tokens.css');

describe('WCAG contrast maths', () => {
  test('black on white is 21:1 and a colour against itself is 1:1', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#2f6fed', '#2f6fed')).toBeCloseTo(1, 3);
  });

  test('mid grey on white lands just under the 4.5 body target', () => {
    const ratio = contrast('#777777', '#ffffff');
    expect(ratio).not.toBeNull();
    expect(ratio!).toBeLessThan(4.5);
    expect(ratio!).toBeGreaterThan(4);
  });

  test('a malformed colour is not silently treated as passing', () => {
    expect(contrast('not-a-colour', '#ffffff')).toBeNull();
  });
});

describe('the token file, audited', () => {
  test('every theme is found and the shipped palette clears AA', () => {
    expect(readThemes(TOKENS).map((theme) => theme.name)).toEqual([
      'base',
      'halloween',
      'christmas',
      'christmas-evergreen',
      'christmas-gingerbread',
    ]);
    expect(audit(TOKENS).failures).toEqual([]);
  });

  test('a token that falls below its target is reported with the pair and ratio', () => {
    const faded = readFileSync(TOKENS, 'utf8').replace(/--ink:\s*#171c24;/, '--ink:        #cccccc;');
    const path = join(mkdtempSync(join(tmpdir(), 'contrast-')), 'tokens.css');
    writeFileSync(path, faded);
    const { failures } = audit(path);
    const body = failures.find((failure) => failure.pair.fg === '--ink' && failure.pair.bg === '--surface');
    expect(body?.theme).toBe('base');
    expect(body?.ratio).toBeLessThan(4.5);
  });
});
