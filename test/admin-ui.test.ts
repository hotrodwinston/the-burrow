import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ageSince,
  createDraftAfterNameChange,
  GuestAccessFields,
  guestModuleOptions,
  labelsForScopes,
  visibleScopeOptions,
} from '../client/src/screens/Admin.tsx';
import type {
  AdminPerson,
  ScopeOption,
} from '../client/src/api.ts';

const adminSource = readFileSync(
  new URL('../client/src/screens/Admin.tsx', import.meta.url),
  'utf8',
);
const apiSource = readFileSync(new URL('../client/src/api.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../client/src/App.tsx', import.meta.url), 'utf8');
const homeSource = readFileSync(new URL('../client/src/screens/Home.tsx', import.meta.url), 'utf8');
const cssSource = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');

describe('keeper desk client policy', () => {
  test('only named registry permissions can become checkboxes', () => {
    const options: ScopeOption[] = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'grocery:write', label: 'Groceries — write' },
      { scope: '*', label: 'Everything' },
      { scope: 'admin', label: 'Administrator' },
    ];

    expect(visibleScopeOptions(options)).toEqual(options.slice(0, 2));
    expect(labelsForScopes(['grocery:write', 'gone:read'], options)).toEqual([
      'Groceries — write',
      'retired scope',
    ]);
  });

  test('registry scopes become one grant checkbox per module', () => {
    const options: ScopeOption[] = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'core:write', label: 'The Burrow (core) — write' },
      { scope: 'grocery:read', label: 'Groceries — read' },
      { scope: 'grocery:write', label: 'Groceries — write' },
      { scope: 'map:read', label: "House map — read" },
      { scope: 'map:write', label: "House map — write" },
      { scope: 'retired:read', label: 'Retired — read' },
    ];

    expect(guestModuleOptions(options)).toEqual([
      { id: 'grocery', label: 'Groceries' },
      { id: 'map', label: "House map" },
    ]);
  });

  test('the Guests editor renders grants and standing from the server payload', () => {
    const guest: AdminPerson = {
      id: 'nana',
      name: 'Nana',
      username: 'nana.guest',
      glyph: '🕯',
      role: 'guest',
      auth_kind: 'password',
      slug: 'nana',
      birthday: null,
      blurb: null,
      sort: 90,
      has_secret: true,
      locked: false,
      disabled_at: null,
      pronoun: 'her',
      called: null,
      grants: ['map'],
    };
    const html = renderToStaticMarkup(GuestAccessFields({
      person: guest,
      modules: [
        { id: 'grocery', label: 'Groceries' },
        { id: 'map', label: "House map" },
      ],
      pending: false,
      onGrantChange: () => undefined,
      onStandingChange: () => undefined,
    }));

    expect(html).toContain('Rooms this guest can enter');
    expect(html).toContain('Groceries');
    expect(html).toContain('House map');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toMatch(/<input(?=[^>]*value="map")(?=[^>]*checked="")[^>]*>/);
    expect(html).toContain('Disable this guest');
  });

  test('guest creation, one-time reveal, and family separation stay explicit', () => {
    expect(adminSource).toContain('Guests');
    expect(adminSource).toContain('Add a guest');
    expect(adminSource).toContain("role: 'guest'");
    expect(adminSource).toContain("glyph: '🕯'");
    expect(adminSource).toContain('guestModuleOptions(scopeOptions)');
    expect(adminSource).toContain("person.role !== 'guest'");
    expect(adminSource).toContain("person.role === 'guest'");
    expect(adminSource).toMatch(
      /api\.adminCreatePerson\(\{[\s\S]*personDraft\(adding\)[\s\S]*setSecretFlow\(\{[\s\S]*step: 'revealed'/,
    );
    expect(adminSource).toContain("step: 'revealed'");
    expect(adminSource).toContain("Once this panel closes, The Burrow cannot show it again.");
  });

  test('guest types, mutations, Home tolerance, and the admin render gate are wired', () => {
    expect(apiSource).toContain("role: 'admin' | 'member' | 'guest'");
    expect(apiSource).toContain('disabled_at: string | null;');
    expect(apiSource).toContain('grants: string[];');
    expect(apiSource).toContain('/grants`');
    expect(apiSource).toContain('/disable`');
    expect(apiSource).toContain('/enable`');

    // Home tolerance since the 2026-09-26 redesign: every widget is optional to
    // the day plan (a guest's empty payload is proven in home-plan.test.ts), and
    // Home no longer fetches the family's per-person progress at all.
    expect(homeSource).toContain('planDay({ role: me.role, userId: me.id, widgets');
    expect(homeSource).not.toContain('api.progress(');
    expect(appSource).toContain("path === '/admin' && me.role === 'admin'");
    expect(appSource).toContain("path !== '/admin' || !me || me.role === 'admin'");
  });

  test('session ages stay readable at the minute, hour and day scales', () => {
    const at = Date.parse('2026-07-27T12:00:00.000Z');
    expect(ageSince('2026-07-27T11:59:40.000Z', at)).toBe('just now');
    expect(ageSince('2026-07-27T11:55:00.000Z', at)).toBe('5 minutes');
    expect(ageSince('2026-07-27T09:00:00.000Z', at)).toBe('3 hours');
    expect(ageSince('2026-07-24T12:00:00.000Z', at)).toBe('3 days');
  });

  test('a new person gets an editable lowercase first-word username suggestion', () => {
    const blank = { name: '', username: '' };
    const suggested = createDraftAfterNameChange(blank, 'Luna Lovegood');
    expect(suggested).toEqual({ name: 'Luna Lovegood', username: 'luna' });

    const tracked = createDraftAfterNameChange(suggested, 'Maya Weasley');
    expect(tracked).toEqual({ name: 'Maya Weasley', username: 'maya' });

    const edited = { ...tracked, username: 'rose.weasley' };
    expect(createDraftAfterNameChange(edited, 'Rosalind Weasley')).toEqual({
      name: 'Rosalind Weasley',
      username: 'rose.weasley',
    });
  });

  test('create and edit expose usernames while every sign-in control is password-only', () => {
    expect(adminSource.length).toBeGreaterThan(1_000);
    expect(apiSource.length).toBeGreaterThan(1_000);
    expect(adminSource).toContain('<Field label="Username">');
    expect(adminSource).toContain("onChange('username', event.currentTarget.value)");
    expect(adminSource).toContain('username: person.username');
    expect(adminSource).toContain('username: form.username');
    expect(adminSource).toContain('createDraftAfterNameChange(current,');
    expect(adminSource).toContain('api.adminUpdatePerson(editingId, personDraft(edit))');

    const sharedDraft = apiSource.match(/export type AdminPersonDraft = \{[\s\S]*?\n\};/)?.[0] ?? '';
    const editDraft = adminSource.match(
      /function personDraft\(form: PersonForm\): AdminPersonDraft \{[\s\S]*?\n\}/,
    )?.[0] ?? '';
    expect(sharedDraft.length).toBeGreaterThan(100);
    expect(editDraft.length).toBeGreaterThan(100);
    expect(sharedDraft).not.toContain('auth_kind');
    expect(editDraft).not.toContain('auth_kind');
    expect(apiSource).toContain(
      "adminCreatePerson: (person: AdminPersonDraft & { auth_kind: 'password'; secret: string })",
    );
    expect(adminSource).toMatch(
      /api\.adminCreatePerson\(\{\s*\.\.\.personDraft\(adding\),\s*auth_kind: 'password',\s*secret: adding\.secret,\s*\}\)/,
    );

    expect(adminSource.match(/minLength=\{8\}/g)).toHaveLength(2);
    expect(adminSource.match(/\.secret\.length < 8/g)).toHaveLength(2);
    expect(adminSource.match(/at least 8 characters/g)?.length).toBeGreaterThanOrEqual(4);
    expect(adminSource).toContain('<Field label="First password · at least 8 characters" wide>');
    expect(adminSource).toContain('<span>New password · at least 8 characters</span>');

    expect(adminSource).not.toContain('Signs in with');
    expect(adminSource).not.toContain('auth_kind ===');
    expect(adminSource).not.toContain('<option value="pin">');
    expect(adminSource).not.toContain('secret number');
    expect(adminSource).not.toContain('PIN');
  });

  test('stale cross-person responses and one-time reveals are structurally guarded', () => {
    expect(adminSource.length).toBeGreaterThan(1_000);
    expect(adminSource).toContain('editGeneration.current === requestGeneration');
    expect(adminSource).toContain("secretFlow?.step === 'revealed'");
    expect(adminSource).toContain('if (revealed)');
    expect(adminSource).not.toContain('scriptorium');
  });

  test('the route has both the admin render gate and the member redirect', () => {
    expect(appSource.length).toBeGreaterThan(1_000);
    expect(appSource).toContain("path === '/admin' && me.role === 'admin'");
    expect(appSource).toContain("path !== '/admin' || !me || me.role === 'admin'");
  });
});
