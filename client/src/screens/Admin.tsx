import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  api,
  isRefusal,
  type ActivityLogPage,
  type ActivityOverview,
  type AdminPerson,
  type AdminPersonDraft,
  type Person,
  type AdminSession,
  type AgentToken,
  type AuditRow,
  type ScopeOption,
} from '../api.ts';
import { afterSave, edited, editedField, readSince, saveLanded, shown, shownFields, type Edit, type FieldEdits } from '../draft.ts';
import { kept } from '../kept.ts';
import { Masthead, plural } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { MapRoomsArea } from './MapRooms.tsx';
import { MapDevicesArea } from './MapDevices.tsx';
import { MapAutomationsArea } from './MapAutomations.tsx';
import { TasksKeeperArea } from './TasksKeeper.tsx';
import { HouseDoctorArea } from './HouseDoctor.tsx';
import { HouseModelArea } from './HouseModel.tsx';
import { IntegrationsArea } from './Integrations.tsx';

type AdminView = 'people' | 'map' | 'devices' | 'automations' | 'house' | 'integrations' | 'tasks' | 'stats' | 'history' | 'keys';
type PersonForm = {
  name: string;
  username: string;
  glyph: string;
  role: AdminPerson['role'];
  birthday: string;
  blurb: string;
  sort: string;
  pronoun: 'her' | 'him';
  called: string;
  secret: string;
};
type SecretFlow = {
  step: 'type' | 'confirm' | 'revealed';
  id: string;
  name: string;
  secret: string;
};
export type GuestModuleOption = { id: string; label: string };

const AREAS: { id: AdminView; label: string; note: string }[] = [
  { id: 'people', label: 'People & secrets', note: 'who lives here' },
  { id: 'map', label: 'Rooms & floors', note: 'edit rooms & floors' },
  { id: 'devices', label: 'Device settings', note: 'names, visibility & remotes' },
  { id: 'automations', label: 'Automations', note: 'family quick actions' },
  { id: 'house', label: 'The house', note: 'openHAB wiring' },
  { id: 'integrations', label: 'Integrations', note: 'endpoints & tokens' },
  { id: 'tasks', label: 'Tasks', note: 'family lists and habits' },
  { id: 'stats', label: 'Family activity', note: 'counts & recent work' },
  { id: 'history', label: 'Sessions & the log', note: 'devices & changes' },
  { id: 'keys', label: 'Agent keys', note: 'careful access' },
];
/**
 * `/admin#bread` opens on the bread pane. Only an area that exists is honoured;
 * anything else lands where the desk has always opened.
 */
export function adminViewFromHash(hash: string): AdminView {
  const id = hash.replace(/^#/, '');
  return AREAS.some((area) => area.id === id) ? (id as AdminView) : 'people';
}

export function visibleScopeOptions(options: readonly ScopeOption[]): ScopeOption[] {
  return options.filter((option) => option.scope !== '*' && option.scope !== 'admin');
}

export function labelsForScopes(
  scopes: readonly string[],
  options: readonly ScopeOption[],
): string[] {
  const labels = new Map(options.map((option) => [option.scope, option.label]));
  return scopes.map((scope) => labels.get(scope) ?? 'retired scope');
}

export function guestModuleOptions(options: readonly ScopeOption[]): GuestModuleOption[] {
  const scopes = new Set(options.map((option) => option.scope));
  return options.flatMap((option) => {
    const match = /^([^:]+):read$/.exec(option.scope);
    if (!match || match[1] === 'core' || option.family_only || !scopes.has(`${match[1]}:write`)) return [];
    return [{ id: match[1], label: option.label.replace(/\s+—\s+read$/, '') }];
  });
}

export function GuestAccessFields({
  person,
  modules,
  pending,
  onGrantChange,
  onStandingChange,
}: {
  person: AdminPerson;
  modules: readonly GuestModuleOption[];
  pending: boolean;
  onGrantChange: (moduleId: string, granted: boolean) => void;
  onStandingChange: (disabled: boolean) => void;
}) {
  const disabled = person.disabled_at !== null;
  return (
    <>
      <fieldset className="ad-scopes ad-guest-grants">
        <legend>Rooms this guest can enter</legend>
        {modules.map((module) => (
          <label key={module.id}>
            <input
              type="checkbox"
              value={module.id}
              checked={person.grants.includes(module.id)}
              disabled={pending}
              onChange={(event) => {
                const granted = event.currentTarget.checked;
                onGrantChange(module.id, granted);
              }}
            />
            <span>
              {module.label}
              <small>view &amp; control</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="ad-guest-standing">
        <div>
          <strong>{disabled ? 'This guest is disabled' : 'This guest can sign in'}</strong>
          <small>
            {disabled
              ? 'Their saved access stays here for whenever you enable them again.'
              : 'Disabling ends every open session immediately.'}
          </small>
        </div>
        <button
          className="ad-button btn btn-quiet"
          type="button"
          disabled={pending}
          onClick={() => onStandingChange(!disabled)}
        >
          {disabled ? 'Enable this guest' : 'Disable this guest'}
        </button>
      </div>
    </>
  );
}

export function ageSince(value: string, at = Date.now()): string {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return 'unknown age';
  const seconds = Math.max(0, Math.floor((at - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

/** "5 minutes ago", but "just now" stays "just now" (never "just now ago"). */
const ageAgo = (value: string): string => { const age = ageSince(value); return age === 'just now' ? age : `${age} ago`; };

export function createDraftAfterNameChange<T extends { name: string; username: string }>(
  current: T,
  name: string,
): T {
  const previousSuggestion = suggestedUsername(current.name);
  const username =
    current.username === '' || current.username === previousSuggestion
      ? suggestedUsername(name)
      : current.username;
  return { ...current, name, username };
}

function formatCopyworkMoment(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function Admin() {
  const [view, setView] = useState<AdminView>(() =>
    adminViewFromHash(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const areasRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const followHash = () => setView(adminViewFromHash(window.location.hash));
    window.addEventListener('hashchange', followHash);
    return () => window.removeEventListener('hashchange', followHash);
  }, []);

  useEffect(() => {
    const strip = areasRef.current;
    const tile = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !tile || strip.scrollWidth <= strip.clientWidth) return;
    const rail = strip.getBoundingClientRect();
    const selected = tile.getBoundingClientRect();
    const left = rail.left + strip.clientLeft;
    const right = left + strip.clientWidth;
    if (selected.left < left) strip.scrollLeft += selected.left - left;
    else if (selected.right > right) strip.scrollLeft += selected.right - right;
  }, [view]);

  return (
    <main className="touch wide ad-page">
      <Masthead title="The Keeper's Desk" sub="run the family without opening a shell" />
      <p style={{ margin: '0 0 var(--sp-3)' }}>
        <a className="cta quiet" href="/wall-settings">The kitchen wall</a>
      </p>
      <nav ref={areasRef} className="ad-areas" aria-label="Keeper's Desk areas">
        {AREAS.map((area) => (
          <button
            className="ad-area"
            type="button"
            key={area.id}
            data-area={area.id}
            aria-pressed={view === area.id}
            onClick={() => setView(area.id)}
          >
            <span>{area.label}</span>
            <small>{area.note}</small>
          </button>
        ))}
      </nav>

      <div className="ad-work">
        <div hidden={view !== 'people'}><PeopleArea /></div>
        <div hidden={view !== 'map'}><MapRoomsArea /></div>
        <div hidden={view !== 'devices'}><MapDevicesArea /></div>
        <div hidden={view !== 'automations'}><MapAutomationsArea /></div>
        <div hidden={view !== 'house'}><HouseDoctorArea /><HouseModelArea /></div>
        <div hidden={view !== 'integrations'}><IntegrationsArea /></div>
        <div hidden={view !== 'tasks'}><TasksKeeperArea /></div>
        <div hidden={view !== 'stats'}><ActivityStatsArea /></div>
        <div hidden={view !== 'history'}><SessionsLogArea /></div>
        <div hidden={view !== 'keys'}><AgentKeysArea /></div>
      </div>
    </main>
  );
}

function activityWeekLabel(start: string): string {
  const date = new Date(`${start}T12:00:00.000Z`);
  return Number.isNaN(date.getTime())
    ? start
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function activityWeekFill(
  weeks: ActivityOverview['people'][number]['weeks'],
  selected: ActivityOverview['people'][number]['weeks'][number],
): number {
  const count = selected.letters + selected.copywork + selected.map + selected.other;
  const busiest = Math.max(
    1,
    ...weeks.map((week) => week.letters + week.copywork + week.map + week.other),
  );
  return (count / busiest) * 100;
}

function ActivityStatsArea() {
  const [overview, setOverview] = useState<ActivityOverview | null>(() => kept(() => api.adminActivityOverview()) ?? null);
  const [page, setPage] = useState(1);
  // Each page is its own address, so the rows carry the page they were read for and show only under that page: from
  // the frame the number changes, another page's rows are never drawn under it, and a failed read leaves none up.
  const [pageLog, setPageLog] = useState<{ page: number; rows: ActivityLogPage } | null>(() => {
    const rows = kept(() => api.adminActivityLog(page, 25));
    return rows ? { page, rows } : null;
  });
  const log = pageLog?.page === page ? pageLog.rows : null;
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.adminActivityOverview()
      .then((result) => { if (current) setOverview(result); })
      .catch((error: unknown) => {
        if (!current) return;
        if (isRefusal(error)) setOverview(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
        setNotice(message(error));
      });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    api.adminActivityLog(page, 25)
      .then((result) => { if (current) setPageLog({ page, rows: result }); })
      .catch((error: unknown) => {
        if (!current) return;
        if (isRefusal(error)) setPageLog(null);
        setNotice(message(error));
      });
    return () => { current = false; };
  }, [page]);

  return (
    <section className="ad-section ad-activity" aria-labelledby="ad-activity-heading">
      <div className="ad-section-head">
        <div>
          <p className="label">Family activity</p>
          <h1 id="ad-activity-heading">What the house has been doing</h1>
        </div>
      </div>
      <p className="ad-activity-note">
        Eight weeks of dated work, with each person’s bars scaled only to their own busiest week.
      </p>
      {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}

      <div className="ad-activity-people">
        {overview === null ? <p className="meta">Counting the family’s work…</p> : null}
        {overview?.people.map((person) => (
          <article className="card ad-card ad-activity-person" key={person.user_id}>
            <header>
              <span aria-hidden="true">{person.glyph}</span>
              <h2>{person.name}</h2>
            </header>
            <div
              className="ad-activity-weeks"
              aria-label={`${person.name}'s last eight weeks`}
              role="list"
            >
              {person.weeks.map((week) => {
                const count = week.letters + week.copywork + week.map + week.other;
                return (
                  <div
                    className="ad-activity-week"
                    key={week.start}
                    role="listitem"
                    aria-label={`Week of ${activityWeekLabel(week.start)}: ${count} ${count === 1 ? 'activity' : 'activities'}`}
                  >
                    <span>{activityWeekLabel(week.start)}</span>
                    <div className="ad-activity-track" aria-hidden="true">
                      <i
                        style={{ '--ad-activity-fill': `${activityWeekFill(person.weeks, week)}%` } as CSSProperties}
                      />
                    </div>
                    <strong>{count}</strong>
                  </div>
                );
              })}
            </div>
            <ul className="ad-activity-mix">
              <li><strong>{person.totals.letters}</strong> letters</li>
              <li><strong>{person.totals.map}</strong> Map changes</li>
              <li><strong>{person.totals.other}</strong> other changes</li>
            </ul>
          </article>
        ))}
      </div>

      <section className="card ad-card ad-activity-log" aria-labelledby="ad-activity-log-heading">
        <div className="ad-card-title">
          <div>
            <p className="label">Recent work</p>
            <h2 id="ad-activity-log-heading">Who did what</h2>
          </div>
        </div>
        {log === null ? <p className="meta">Opening the recent work…</p> : null}
        {log?.items.length === 0 ? <p className="meta">Nothing has been recorded yet.</p> : null}
        {log && log.items.length > 0 ? (
          <ol className="ad-activity-feed">
            {log.items.map((item) => (
              <li key={item.id}>
                <span aria-hidden="true">{item.glyph}</span>
                <p><strong>{item.name}</strong> {item.what}</p>
                <time dateTime={item.when}>{formatCopyworkMoment(item.when)}</time>
              </li>
            ))}
          </ol>
        ) : null}
        <div className="ad-actions">
          <button
            className="ad-button btn btn-quiet"
            type="button"
            disabled={page === 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Newer
          </button>
          <span className="meta">Page {page}</span>
          <button
            className="ad-button btn btn-quiet"
            type="button"
            disabled={!log?.has_more}
            onClick={() => setPage((current) => current + 1)}
          >
            Older
          </button>
        </div>
      </section>
    </section>
  );
}

function PeopleRoster({
  people,
  pending,
  editingId,
  empty,
  onOpen,
}: {
  people: AdminPerson[] | null;
  pending: boolean;
  editingId: string | null;
  empty: string;
  onOpen: (person: AdminPerson) => void;
}) {
  if (people === null) return <p className="meta">Opening the people list…</p>;
  if (people.length === 0) return <p className="meta ad-roster-empty">{empty}</p>;
  return people.map((person) => {
    const disabled = person.disabled_at !== null;
    const state = disabled ? 'disabled' : person.locked ? 'locked' : 'ready';
    const detail = person.role === 'guest'
      ? `${person.grants.length} ${person.grants.length === 1 ? 'room' : 'rooms'}`
      : person.role === 'admin' ? 'keeper' : 'member';
    return (
      <button
        className="ad-person"
        type="button"
        key={person.id}
        disabled={pending}
        aria-pressed={editingId === person.id}
        onClick={() => onOpen(person)}
      >
        <span className="ad-person-glyph" aria-hidden="true">{person.glyph}</span>
        <span className="ad-person-copy">
          <strong>{person.name}</strong>
          <small>
            {detail}
            {' · a password'}
            {!person.has_secret ? ' · sign-in not set' : ''}
          </small>
        </span>
        <span className={`ad-state ${state === 'ready' ? '' : 'ad-state-warn'}`}>
          {state}
        </span>
      </button>
    );
  });
}

function PeopleArea() {
  const [people, setPeople] = useState<AdminPerson[] | null>(() => kept(() => api.adminPeople()) ?? null);
  const [scopeOptions, setScopeOptions] = useState<ScopeOption[]>(() => kept(() => api.adminScopes()) ?? []);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Only the fields the grown-up changed are held, laid over the person's current row (draft.ts): a card opened on
  // the kept roster follows the fresh one in every field nobody touched, and no answer replaces a typed field.
  const [editFields, setEditFields] = useState<FieldEdits<PersonForm>>(null);
  const [adding, setAdding] = useState<PersonForm | null>(null);
  const [addConfirm, setAddConfirm] = useState(false);
  const [secretFlow, setSecretFlow] = useState<SecretFlow | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // An answer to a roster read sent before the last successful write here never lands: it is read again (draft.ts).
  const saves = useRef(0);
  const editGeneration = useRef(0);
  const pendingRef = useRef(false);

  function load() {
    readSince(saves, () => Promise.all([api.adminPeople(), api.adminScopes()]))
      .then(([rows, options]) => {
        setPeople(rows);
        setScopeOptions(options);
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) {
          setPeople(null);
          setScopeOptions([]);
        }
        setNotice(message(error));
      });
  }

  useEffect(load, []);

  function openEdit(person: AdminPerson) {
    if (pendingRef.current) return;
    editGeneration.current += 1;
    setEditingId(person.id);
    setEditFields(null);
    setAdding(null);
    setAddConfirm(false);
    setSecretFlow(null);
    setNotice(null);
  }

  function changeEdit<K extends keyof PersonForm>(key: K, value: PersonForm[K]) {
    setEditFields((current) => editedField(current, key, value));
  }

  function changeAdd<K extends keyof PersonForm>(key: K, value: PersonForm[K]) {
    if (key === 'name') {
      setAdding((current) =>
        current ? createDraftAfterNameChange(current, value as PersonForm['name']) : current,
      );
      return;
    }
    setAdding((current) => current ? { ...current, [key]: value } : current);
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingId || !edit || pendingRef.current) return;
    const requestGeneration = ++editGeneration.current;
    const sent = editFields;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = await api.adminUpdatePerson(editingId, personDraft(edit));
      saveLanded(saves);
      setPeople((current) => current?.map((person) => person.id === saved.id ? saved : person) ?? null);
      if (editGeneration.current === requestGeneration) setEditFields((current) => afterSave(current, sent));
      setNotice(`${saved.name}'s card is saved.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function unlock(person: AdminPerson) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminUnlock(person.id);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === person.id ? { ...row, locked: false } : row) ?? null,
      );
      setNotice(`${person.name} can try again. This device's tries were cleared too.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function resetSecret() {
    if (!secretFlow || secretFlow.step !== 'confirm' || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminResetSecret(secretFlow.id, secretFlow.secret);
      saveLanded(saves);
      setSecretFlow({ ...secretFlow, step: 'revealed' });
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function createPerson() {
    if (!adding || !addConfirm || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const created = await api.adminCreatePerson({
        ...personDraft(adding),
        auth_kind: 'password',
        secret: adding.secret,
      });
      saveLanded(saves);
      setPeople((current) => current ? [...current, created].sort(personOrder) : [created]);
      setAdding(null);
      setAddConfirm(false);
      setSecretFlow({
        step: 'revealed',
        id: created.id,
        name: created.name,
        secret: adding.secret,
      });
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function changeGuestGrant(
    person: AdminPerson,
    moduleId: string,
    granted: boolean,
  ) {
    if (pendingRef.current) return;
    const selected = new Set(person.grants);
    if (granted) selected.add(moduleId);
    else selected.delete(moduleId);
    const grants = guestModuleOptions(scopeOptions)
      .filter((module) => selected.has(module.id))
      .map((module) => module.id);
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = await api.adminSetGrants(person.id, grants);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === saved.id ? saved : row) ?? null,
      );
      setNotice(`${saved.name} can now enter ${saved.grants.length || 'no'} ${saved.grants.length === 1 ? 'room' : 'rooms'}.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function seeBurrowAs(person: AdminPerson) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.impersonate(person.id);
      window.location.assign('/');
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function changeGuestStanding(person: AdminPerson, disabled: boolean) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = disabled
        ? await api.adminDisablePerson(person.id)
        : await api.adminEnablePerson(person.id);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === saved.id ? saved : row) ?? null,
      );
      setNotice(`${saved.name} is ${disabled ? 'disabled' : 'enabled'}.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  const editingPerson = people?.find((person) => person.id === editingId) ?? null;
  const edit = editingPerson ? shownFields(editFields, formFrom(editingPerson)) : null;
  const familyPeople = people?.filter((person) => person.role !== 'guest') ?? null;
  const guests = people?.filter((person) => person.role === 'guest') ?? null;
  const modules = guestModuleOptions(scopeOptions);

  if (secretFlow?.step === 'revealed') {
    return (
      <section className="ad-section" aria-labelledby="ad-people-heading">
        <div className="ad-section-head">
          <div>
            <p className="label">People & secrets</p>
            <h1 id="ad-people-heading">Everybody who lives here</h1>
          </div>
        </div>
        {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}
        <SecretPanel
          flow={secretFlow}
          pending={pending}
          onChange={(secret) => setSecretFlow((current) => current ? { ...current, secret } : current)}
          onContinue={() => undefined}
          onConfirm={() => undefined}
          onBack={() => undefined}
          onDismiss={() => setSecretFlow(null)}
        />
      </section>
    );
  }

  return (
    <section className="ad-section" aria-labelledby="ad-people-heading">
      <div className="ad-section-head">
        <div>
          <p className="label">People & secrets</p>
          <h1 id="ad-people-heading">Everybody who lives here</h1>
        </div>
        <button
          className="ad-button ad-button-primary btn"
          type="button"
          disabled={pending}
          onClick={() => {
            if (pendingRef.current) return;
            editGeneration.current += 1;
            const lastSort = Math.max(0, ...(people ?? []).map((person) => person.sort));
            setAdding(blankPerson(lastSort + 10));
            setEditingId(null);
            setEditFields(null);
            setSecretFlow(null);
            setAddConfirm(false);
          }}
        >
          Add a person
        </button>
      </div>

      {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}

      <div className="card ad-card ad-roster">
        <PeopleRoster
          people={familyPeople}
          pending={pending}
          editingId={editingId}
          empty="Nobody lives here yet."
          onOpen={openEdit}
        />
      </div>

      <section className="card ad-card ad-guest-section" aria-labelledby="ad-guests-heading">
        <div className="ad-guest-head">
          <div>
            <p className="label">A key for the door</p>
            <h2 id="ad-guests-heading">Guests</h2>
            <p>Guests see Home and only the rooms you choose here.</p>
          </div>
          <button
            className="ad-button ad-button-primary btn"
            type="button"
            disabled={pending}
            onClick={() => {
              if (pendingRef.current) return;
              editGeneration.current += 1;
              const lastSort = Math.max(0, ...(people ?? []).map((person) => person.sort));
              setAdding(blankGuest(lastSort + 10));
              setEditingId(null);
              setEditFields(null);
              setSecretFlow(null);
              setAddConfirm(false);
            }}
          >
            Add a guest
          </button>
        </div>
        <div className="ad-roster">
          <PeopleRoster
            people={guests}
            pending={pending}
            editingId={editingId}
            empty="No guest keys have been made."
            onOpen={openEdit}
          />
        </div>
      </section>

      {editingPerson && edit ? (
        <form className="card ad-card ad-form" onSubmit={saveEdit}>
          <div className="ad-card-title">
            <div>
              <p className="label">Edit a person</p>
              <h2>{editingPerson.name}</h2>
            </div>
            <button
              className="ad-close"
              type="button"
              aria-label="Close person editor"
              disabled={pending}
              onClick={() => {
                if (pendingRef.current) return;
                editGeneration.current += 1;
                setEditingId(null);
                setEditFields(null);
                setSecretFlow(null);
              }}
            >
              <Icon name="close" />
            </button>
          </div>
          <PersonFields
            value={edit}
            onChange={changeEdit}
            includeSecret={false}
            guest={editingPerson.role === 'guest'}
          />
          {editingPerson.role === 'guest' ? (
            <GuestAccessFields
              person={editingPerson}
              modules={modules}
              pending={pending}
              onGrantChange={(moduleId, granted) =>
                void changeGuestGrant(editingPerson, moduleId, granted)}
              onStandingChange={(disabled) =>
                void changeGuestStanding(editingPerson, disabled)}
            />
          ) : null}
          <div className="ad-actions">
            <button className="ad-button ad-button-primary btn" type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save this person'}
            </button>
            <button
              className="ad-button btn btn-quiet"
              type="button"
              onClick={() =>
                setSecretFlow({
                  step: 'type',
                  id: editingPerson.id,
                  name: editingPerson.name,
                  secret: '',
                })
              }
            >
              Reset password
            </button>
            {editingPerson.role !== 'admin' && !editingPerson.disabled_at ? (
              <button
                className="ad-button btn btn-quiet"
                type="button"
                style={{ minHeight: 44 }}
                disabled={pending}
                onClick={() => void seeBurrowAs(editingPerson)}
              >
                See the Burrow as {editingPerson.name}
              </button>
            ) : null}
            {editingPerson.locked ? (
              <button className="ad-button btn btn-quiet" type="button" onClick={() => unlock(editingPerson)}>
                Unlock · clears this device's tries too
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {adding ? (
        <form
          className="card ad-card ad-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (adding.secret.length < 8) {
              setNotice('A password needs at least 8 characters.');
              return;
            }
            setAddConfirm(true);
          }}
        >
          <div className="ad-card-title">
            <div>
              <p className="label">{adding.role === 'guest' ? 'Add a guest' : 'Add a person'}</p>
              <h2>
                {addConfirm
                  ? `Bring ${adding.name || 'this person'} into The Burrow?`
                  : adding.role === 'guest' ? 'A key for a guest' : 'A new family card'}
              </h2>
            </div>
            <button
              className="ad-close"
              type="button"
              aria-label="Close new person form"
              onClick={() => { setAdding(null); setAddConfirm(false); }}
            >
              <Icon name="close" />
            </button>
          </div>
          {addConfirm ? (
            <>
              <p className="ad-confirm-copy">
                Create {adding.name} as a {adding.role} who signs in with a password.
                The password will be shown one time after the card is made.
              </p>
              <div className="ad-actions">
                <button
                  className="ad-button ad-button-primary btn"
                  type="button"
                  disabled={pending}
                  onClick={createPerson}
                >
                  {pending ? 'Making the card…' : `Yes, add ${adding.name}`}
                </button>
                <button className="ad-button btn btn-quiet" type="button" onClick={() => setAddConfirm(false)}>
                  Go back
                </button>
              </div>
            </>
          ) : (
            <>
              <PersonFields
                value={adding}
                onChange={changeAdd}
                includeSecret
                guest={adding.role === 'guest'}
              />
              <button className="ad-button ad-button-primary btn" type="submit">
                Review this person
              </button>
            </>
          )}
        </form>
      ) : null}

      {secretFlow ? (
        <SecretPanel
          flow={secretFlow}
          pending={pending}
          onChange={(secret) => setSecretFlow((current) => current ? { ...current, secret } : current)}
          onContinue={() => {
            if (secretFlow.secret.length < 8) {
              setNotice('A password needs at least 8 characters.');
              return;
            }
            setSecretFlow({ ...secretFlow, step: 'confirm' });
          }}
          onConfirm={resetSecret}
          onBack={() => setSecretFlow({ ...secretFlow, step: 'type' })}
          onDismiss={() => setSecretFlow(null)}
        />
      ) : null}
    </section>
  );
}

export function PersonFields({
  value,
  onChange,
  includeSecret,
  guest,
}: {
  value: PersonForm;
  onChange: <K extends keyof PersonForm>(key: K, value: PersonForm[K]) => void;
  includeSecret: boolean;
  guest: boolean;
}) {
  return (
    <div className="ad-fields">
      <Field label="Name">
        <input value={value.name} required onChange={(event) => onChange('name', event.currentTarget.value)} />
      </Field>
      <Field label="Username">
        <input
          value={value.username}
          required
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChange('username', event.currentTarget.value)}
        />
      </Field>
      <Field label="Glyph">
        <input value={value.glyph} required onChange={(event) => onChange('glyph', event.currentTarget.value)} />
      </Field>
      {guest ? null : (
        <>
          <Field label="Birthday">
            <input type="date" value={value.birthday} onChange={(event) => onChange('birthday', event.currentTarget.value)} />
          </Field>
          <Field label="Order">
            <input type="number" value={value.sort} required onChange={(event) => onChange('sort', event.currentTarget.value)} />
          </Field>
          <Field label="Role">
            <select value={value.role} onChange={(event) => onChange('role', event.currentTarget.value as PersonForm['role'])}>
              <option value="member">Member</option>
              <option value="admin">Keeper</option>
            </select>
          </Field>
          <Field label="Prayed for as">
            <select value={value.pronoun} onChange={(event) => onChange('pronoun', event.currentTarget.value as PersonForm['pronoun'])}>
              <option value="her">her (she)</option>
              <option value="him">him (he)</option>
            </select>
          </Field>
          <Field label="The kids call them">
            <input
              value={value.called}
              maxLength={24}
              placeholder="Daddy, Mommy"
              onChange={(event) => onChange('called', event.currentTarget.value)}
            />
          </Field>
          <Field label="A few words" wide>
            <textarea value={value.blurb} rows={3} onChange={(event) => onChange('blurb', event.currentTarget.value)} />
          </Field>
        </>
      )}
      {includeSecret ? (
        <Field label="First password · at least 8 characters" wide>
          <input
            type="password"
            minLength={8}
            required
            autoComplete="new-password"
            value={value.secret}
            onChange={(event) => onChange('secret', event.currentTarget.value)}
          />
        </Field>
      ) : null}
    </div>
  );
}

function SecretPanel({
  flow,
  pending,
  onChange,
  onContinue,
  onConfirm,
  onBack,
  onDismiss,
}: {
  flow: SecretFlow;
  pending: boolean;
  onChange: (secret: string) => void;
  onContinue: () => void;
  onConfirm: () => void;
  onBack: () => void;
  onDismiss: () => void;
}) {
  if (flow.step === 'revealed') {
    return (
      <aside className="card ad-card ad-reveal" role="status">
        <p className="label">Shown this once</p>
        <h2>{flow.name}'s new password — shown this once</h2>
        <output className="ad-secret">{flow.secret}</output>
        <p className="meta">Once this panel closes, The Burrow cannot show it again.</p>
        <button className="ad-button ad-button-primary btn" type="button" onClick={onDismiss}>
          I have it · dismiss
        </button>
      </aside>
    );
  }
  return (
    <aside className="card ad-card ad-confirm">
      <p className="label">Reset password</p>
      <h2>{flow.step === 'type' ? `A new password for ${flow.name}` : `Change ${flow.name}'s password?`}</h2>
      {flow.step === 'type' ? (
        <>
          <label className="ad-field">
            <span>New password · at least 8 characters</span>
            <input
              type="password"
              minLength={8}
              required
              autoComplete="new-password"
              value={flow.secret}
              onChange={(event) => onChange(event.currentTarget.value)}
            />
          </label>
          <button className="ad-button ad-button-primary btn" type="button" onClick={onContinue}>
            Continue
          </button>
        </>
      ) : (
        <>
          <p className="ad-confirm-copy">
            The old password stops working immediately. The new one appears once, on this screen.
          </p>
          <div className="ad-actions">
            <button className="ad-button ad-button-primary btn" type="button" disabled={pending} onClick={onConfirm}>
              {pending ? 'Changing…' : 'Yes, change the password'}
            </button>
            <button className="ad-button btn btn-quiet" type="button" onClick={onBack}>Go back</button>
          </div>
        </>
      )}
    </aside>
  );
}

function SessionsLogArea() {
  const [sessions, setSessions] = useState<AdminSession[] | null>(() => kept(() => api.adminSessions()) ?? null);
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [limit, setLimit] = useState('100');
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef(false);

  function loadSessions() {
    api.adminSessions().then(setSessions).catch((error: unknown) => {
      if (isRefusal(error)) setSessions(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
      setNotice(message(error));
    });
  }

  function loadAudit(event?: FormEvent) {
    event?.preventDefault();
    const parsed = Number(limit);
    api.adminAudit({ limit: Number.isFinite(parsed) ? parsed : 100, action, actor })
      .then(setRows)
      .catch((error: unknown) => setNotice(message(error)));
  }

  useEffect(() => {
    loadSessions();
    loadAudit();
  }, []);

  async function endSession(row: AdminSession) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(row.id);
    setNotice(null);
    try {
      await api.adminEndSession(row.id);
      setSessions((current) => current?.filter((session) => session.id !== row.id) ?? null);
      setNotice(`${row.name}'s device is signed out.`);
      loadAudit();
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  }

  return (
    <section className="ad-section" aria-labelledby="ad-history-heading">
      <div className="ad-section-head">
        <div>
          <p className="label">Sessions & the log</p>
          <h1 id="ad-history-heading">Open doors and changed things</h1>
        </div>
      </div>
      {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}

      <div className="card ad-card">
        <p className="label">Live sessions</p>
        <div className="ad-session-list">
          {sessions?.map((session) => (
            <article className="ad-session" key={session.id}>
              <div className="ad-session-copy">
                <h2>{session.name}</h2>
                <p>{deviceName(session.user_agent)}</p>
                <small>opened {ageAgo(session.created_at)} · expires {formatDate(session.expires_at)}</small>
              </div>
              <button
                className="ad-button btn btn-quiet btn-danger"
                type="button"
                disabled={pending === session.id}
                onClick={() => endSession(session)}
              >
                {pending === session.id ? 'Signing out…' : 'Sign this device out'}
              </button>
            </article>
          ))}
          {sessions?.length === 0 ? <p className="meta ad-empty">No live sessions.</p> : null}
          {sessions === null ? <p className="meta">Opening the session list…</p> : null}
        </div>
      </div>

      <div className="card ad-card">
        <p className="label">Audit log</p>
        <form className="ad-filters" onSubmit={loadAudit}>
          <Field label="Action starts with">
            <input value={action} placeholder="tasks." onChange={(event) => setAction(event.currentTarget.value)} />
          </Field>
          <Field label="Actor">
            <input value={actor} placeholder="user:…" onChange={(event) => setActor(event.currentTarget.value)} />
          </Field>
          <Field label="Limit">
            <input type="number" min={1} max={500} value={limit} onChange={(event) => setLimit(event.currentTarget.value)} />
          </Field>
          <button className="ad-button btn btn-quiet" type="submit">Read the log</button>
        </form>
        <div className="ad-log">
          {rows?.map((row) => (
            <article className="ad-log-row" key={row.id}>
              <div>
                <strong>{row.action}</strong>
                <small>{row.actor} · {formatDate(row.at)}</small>
              </div>
              <p>{row.target ?? '—'}</p>
              {row.meta ? <code>{row.meta}</code> : null}
            </article>
          ))}
          {rows?.length === 0 ? <p className="meta">Nothing matches those filters.</p> : null}
          {rows === null ? <p className="meta">Opening the log…</p> : null}
        </div>
      </div>
    </section>
  );
}

type AgentTokenPerson = Pick<
  AdminPerson,
  'id' | 'name' | 'role' | 'disabled_at'
>;

export function AgentTokenPersonPicker({
  people,
  value,
  disabled,
  onChange,
}: {
  people: readonly AgentTokenPerson[];
  value: string;
  disabled: boolean;
  onChange: (userId: string) => void;
}) {
  const available = people.filter(
    ({ role, disabled_at }) => role !== 'guest' && disabled_at === null,
  );
  return (
    <label className="ad-field ad-field-wide">
      Bind this key to a person
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <option value="">Not bound to a person</option>
        {available.map((person) => (
          <option value={person.id} key={person.id}>{person.name}</option>
        ))}
      </select>
      <small>A bound key acts on behalf of that person.</small>
    </label>
  );
}

export function AgentTokenBindingDisplay({ token }: { token: AgentToken }) {
  return (
    <p className="ad-token-binding">
      {token.user_id && token.user_name
        ? `Bound to ${token.user_name}`
        : 'Unbound — house key'}
    </p>
  );
}

function AgentKeysArea() {
  const [tokens, setTokens] = useState<AgentToken[] | null>(() => kept(() => api.adminTokens()) ?? null);
  const [scopes, setScopes] = useState<ScopeOption[]>(() => visibleScopeOptions(kept(() => api.adminScopes()) ?? []));
  const [people, setPeople] = useState<AdminPerson[]>(() => kept(() => api.adminPeople()) ?? []);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [boundUserId, setBoundUserId] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<AgentToken | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef(false);

  // Named apart from PeopleArea's `load`: the sweep resolves a called name file-wide, so two `load`s in one file
  // pool their reads under whichever component's effect names them first.
  function loadKeys() {
    Promise.all([api.adminTokens(), api.adminScopes(), api.adminPeople()])
      .then(([tokenRows, scopeRows, personRows]) => {
        setTokens(tokenRows);
        setScopes(visibleScopeOptions(scopeRows));
        setPeople(personRows);
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) {
          setTokens(null);
          setScopes([]);
          setPeople([]);
        }
        setNotice(message(error));
      });
  }

  useEffect(loadKeys, []);

  function toggleScope(scope: string, checked: boolean) {
    setChosen((current) =>
      checked ? [...new Set([...current, scope])] : current.filter((item) => item !== scope),
    );
  }

  async function mint(event: FormEvent) {
    event.preventDefault();
    if (pendingRef.current) return;
    if (!chosen.length) {
      setNotice('Choose at least one named permission.');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const result = await api.adminMintToken(name, chosen, boundUserId || undefined);
      setRevealed(result.token);
      setName('');
      setChosen([]);
      setBoundUserId('');
      setTokens(await api.adminTokens());
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function revokeToken() {
    if (!revoke || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminRevokeToken(revoke.id);
      setRevoke(null);
      setTokens(await api.adminTokens());
      setNotice('That key no longer opens The Burrow.');
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function copyToken() {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed);
      setNotice('Copied. Keep it somewhere made for secrets.');
    } catch {
      setNotice('Copy did not work here. The key is still visible above.');
    }
  }

  if (revealed) {
    return (
      <section className="ad-section" aria-labelledby="ad-keys-heading">
        <div className="ad-section-head">
          <div>
            <p className="label">Agent keys</p>
            <h1 id="ad-keys-heading">Small doors with names on them</h1>
          </div>
        </div>
        {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}
        <aside className="card ad-card ad-reveal" role="status">
          <p className="label">Shown this once</p>
          <h2>Copy it now — The Burrow keeps only its fingerprint</h2>
          <output className="ad-secret ad-token">{revealed}</output>
          <div className="ad-actions">
            <button className="ad-button ad-button-primary btn" type="button" onClick={copyToken}>Copy the key</button>
            <button className="ad-button btn btn-quiet" type="button" onClick={() => setRevealed(null)}>Dismiss forever</button>
          </div>
        </aside>
      </section>
    );
  }

  return (
    <section className="ad-section" aria-labelledby="ad-keys-heading">
      <div className="ad-section-head">
        <div>
          <p className="label">Agent keys</p>
          <h1 id="ad-keys-heading">Small doors with names on them</h1>
        </div>
      </div>
      {notice ? <p className="ad-notice" aria-live="polite">{notice}</p> : null}

      <form className="card ad-card ad-form" onSubmit={mint}>
        <p className="label">Mint a key</p>
        <Field label="Key name" wide>
          <input value={name} required placeholder="Kitchen display" onChange={(event) => setName(event.currentTarget.value)} />
        </Field>
        <AgentTokenPersonPicker
          people={people}
          value={boundUserId}
          disabled={pending}
          onChange={setBoundUserId}
        />
        <fieldset className="ad-scopes">
          <legend>What this key may do</legend>
          {scopes.map((option) => (
            <label key={option.scope}>
              <input
                type="checkbox"
                checked={chosen.includes(option.scope)}
                onChange={(event) => toggleScope(option.scope, event.currentTarget.checked)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </fieldset>
        <button className="ad-button ad-button-primary btn" type="submit" disabled={pending}>
          {pending ? 'Minting…' : 'Mint this key'}
        </button>
      </form>

      <div className="card ad-card">
        <p className="label">Existing keys</p>
        <div className="ad-token-list">
          {tokens?.map((token) => (
            <article className="ad-token-row" key={token.id}>
              <div>
                <h2>{token.name}</h2>
                <ul>
                  {labelsForScopes(token.scopes, scopes).map((label) => <li key={label}>{label}</li>)}
                </ul>
                <AgentTokenBindingDisplay token={token} />
                <p>
                  created {formatDate(token.created_at)}
                  {' · '}
                  {token.last_used_at ? `last used ${ageAgo(token.last_used_at)}` : 'never used'}
                </p>
              </div>
              {token.revoked_at ? (
                <span className="ad-state">revoked</span>
              ) : (
                <button className="ad-button btn btn-quiet btn-danger" type="button" onClick={() => setRevoke(token)}>Revoke</button>
              )}
            </article>
          ))}
          {tokens?.length === 0 ? <p className="meta ad-empty">No agent keys yet.</p> : null}
          {tokens === null ? <p className="meta">Opening the key list…</p> : null}
        </div>
      </div>

      {revoke ? (
        <aside className="card ad-card ad-confirm">
          <p className="label">Confirm revoke</p>
          <h2>Close {revoke.name}'s door?</h2>
          <p className="ad-confirm-copy">Anything using this key is refused immediately.</p>
          <div className="ad-actions">
            <button className="ad-button btn btn-quiet btn-danger" type="button" disabled={pending} onClick={revokeToken}>
              {pending ? 'Revoking…' : 'Yes, revoke it'}
            </button>
            <button className="ad-button btn btn-quiet" type="button" onClick={() => setRevoke(null)}>Keep it</button>
          </div>
        </aside>
      ) : null}
    </section>
  );
}

function Field({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`ad-field ${wide ? 'ad-field-wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function formFrom(person: AdminPerson): PersonForm {
  return {
    name: person.name,
    username: person.username,
    glyph: person.glyph,
    role: person.role,
    birthday: person.birthday ?? '',
    blurb: person.blurb ?? '',
    sort: String(person.sort),
    pronoun: person.pronoun ?? 'her',
    called: person.called ?? '',
    secret: '',
  };
}

function blankPerson(sort: number): PersonForm {
  return {
    name: '',
    username: '',
    glyph: '✦',
    role: 'member',
    birthday: '',
    blurb: '',
    sort: String(sort),
    pronoun: 'her',
    called: '',
    secret: '',
  };
}

function blankGuest(sort: number): PersonForm {
  return {
    name: '',
    username: '',
    glyph: '🕯',
    role: 'guest',
    birthday: '',
    blurb: '',
    sort: String(sort),
    pronoun: 'her',
    called: '',
    secret: '',
  };
}

export function personDraft(form: PersonForm): AdminPersonDraft {
  return {
    name: form.name,
    username: form.username,
    glyph: form.glyph,
    role: form.role,
    birthday: form.birthday || null,
    blurb: form.blurb || null,
    sort: Number(form.sort),
    pronoun: form.pronoun,
    called: form.called.trim() || null,
  };
}

function personOrder(a: AdminPerson, b: AdminPerson): number {
  return a.sort - b.sort || a.name.localeCompare(b.name);
}

function suggestedUsername(name: string): string {
  const firstWord = name.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return firstWord;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown date';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function deviceName(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const device =
    /iPad/i.test(userAgent) ? 'iPad' :
      /iPhone/i.test(userAgent) ? 'iPhone' :
        /Macintosh/i.test(userAgent) ? 'Mac' :
          /Android/i.test(userAgent) ? 'Android device' : 'device';
  const browser =
    /Edg\//i.test(userAgent) ? 'Edge' :
      /Chrome\//i.test(userAgent) ? 'Chrome' :
        /Safari\//i.test(userAgent) ? 'Safari' :
          /Firefox\//i.test(userAgent) ? 'Firefox' : 'browser';
  return `${browser} on ${device}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The Keeper\'s Desk did not answer.';
}
