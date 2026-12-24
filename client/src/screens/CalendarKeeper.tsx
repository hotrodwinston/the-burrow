import { useEffect, useRef, useState } from 'react';
import {
  api,
  isRefusal,
  type CalendarFeed,
  type CalendarFeedId,
  type CalendarHolidaySettings,
  type CalendarState,
  type IntegrationFieldStatus,
  type IntegrationsStatus,
  type Person,
} from '../api.ts';
import { kept } from '../kept.ts';
import { Masthead } from '../ui.tsx';
import { agoLabel, clockLabel } from './Calendar.tsx';
import { sourceWord } from './Integrations.tsx';

/**
 * THE CALENDAR — the Keeper's desk.
 *
 * Two feeds, their state, and the three things a Keeper can do about it.
 * The page never prints a credential: the only fields it renders are the
 * feed's label, the person it is bound to, the account address, the sync
 * times and the last error the server reported. The credentials themselves
 * live in the compose file environment variables (or an env drop-in on the VM)
 * and are never sent to the browser.
 *
 * Reading a Google calendar no longer needs that drop-in: the Keeper can paste
 * the calendar's Secret address in iCal format below. The link is stored like
 * a token — hidden on every read, never sent back to this page, and never
 * written to an audit row. OAuth stays optional and is still what the wall's
 * own adds use.
 */

/** The env drop-in that holds the Google credentials. Named, never read. */
export const CALENDAR_DROP_IN = 'burrow.service.d/calendar.conf';

const ROWS: CalendarFeedId[] = ['family', 'work'];

/** The integration settings key that holds each feed's iCal link. */
export const ICAL_KEYS: Record<CalendarFeedId, string> = {
  family: 'BURROW_CAL_FAMILY_ICAL_URL',
  work: 'BURROW_CAL_WORK_ICAL_URL',
};

export type IcalLinkStatus = Pick<IntegrationFieldStatus, 'set' | 'source'>;
export type IcalAction = 'save' | 'test' | 'clear';

/** Pick the two iCal field states out of the integrations payload. */
export function icalStatuses(status: IntegrationsStatus): Partial<Record<CalendarFeedId, IcalLinkStatus>> {
  const fields = status.groups.flatMap((group) => group.fields);
  const out: Partial<Record<CalendarFeedId, IcalLinkStatus>> = {};
  for (const id of ROWS) {
    const field = fields.find((entry) => entry.key === ICAL_KEYS[id]);
    if (field) out[id] = { set: field.set, source: field.source };
  }
  return out;
}

export function canOpenCalendarKeeper(role: Person['role']): boolean {
  return role === 'admin';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The calendar desk did not answer.';
}

export function feedStateWord(feed: CalendarFeed): string {
  if (feed.state === 'connected') return feed.stale ? 'connected · may be out of date' : 'connected';
  if (feed.state === 'paused') return 'paused';
  if (feed.state === 'disconnected') return 'disconnected';
  return 'not connected';
}

export function lastSyncedWord(feed: CalendarFeed, now: Date, tz?: string | null): string {
  if (!feed.last_synced_at) return 'never synced';
  return `${clockLabel(feed.last_synced_at, tz)} · ${agoLabel(feed.last_synced_at, now)}`;
}

export function applyFeed(state: CalendarState, feed: CalendarFeed): CalendarState {
  return {
    ...state,
    feeds: state.feeds.map((row) => (row.id === feed.id ? feed : row)),
  };
}

export function nothingConfigured(state: CalendarState): boolean {
  return state.feeds.every((feed) => feed.state === 'not_connected');
}

export type CalendarFeedAction = 'sync' | 'pause' | 'resume';

export function actionsFor(feed: CalendarFeed): CalendarFeedAction[] {
  if (feed.state === 'not_connected') return [];
  if (feed.state === 'paused') return ['resume'];
  return ['sync', 'pause'];
}

const ACTION_LABEL: Record<CalendarFeedAction, string> = {
  sync: 'Sync now',
  pause: 'Pause',
  resume: 'Resume',
};

function IcalLinkForm({
  feed,
  status,
  busy,
  onIcal,
}: {
  feed: CalendarFeedId;
  status: IcalLinkStatus;
  busy: string | null;
  onIcal: (feed: CalendarFeedId, action: IcalAction, url?: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const working = busy !== null && busy.startsWith(`${feed}:`);
  const anyBusy = busy !== null;
  const source = sourceWord(status.source);
  return (
    <div className="cal-keeper-ical" data-cal-ical={`${feed}:form`}>
      <label className="cal-keeper-ical-label" htmlFor={`cal-ical-${feed}`}>
        Google iCal link
        <span className="cal-keeper-ical-source">
          {status.set ? `set · ${source}` : 'not set'}
        </span>
      </label>
      <input
        id={`cal-ical-${feed}`}
        className="cal-keeper-ical-input"
        type="password"
        value={draft}
        placeholder={
          status.set
            ? 'saved — paste a new link to replace'
            : 'Paste the Secret address in iCal format'
        }
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <p className="cal-keeper-ical-note">
        If a link is set, this feed reads from it. OAuth and other feed settings
        are set only in the compose file environment variables. The link is
        stored like a token and is never shown again.
      </p>
      <div className="cal-keeper-actions">
        <button
          type="button"
          className="cal-keeper-action"
          data-cal-ical={`${feed}:test`}
          disabled={anyBusy}
          onClick={() => {
            const text = draft.trim();
            onIcal(feed, 'test', text === '' ? undefined : text);
          }}
        >
          {working && busy === `${feed}:test` ? 'Testing…' : 'Test link'}
        </button>
        <button
          type="button"
          className="cal-keeper-action"
          data-cal-ical={`${feed}:save`}
          disabled={anyBusy || draft.trim() === ''}
          onClick={() => onIcal(feed, 'save', draft.trim())}
        >
          {working && busy === `${feed}:save` ? 'Saving…' : status.set ? 'Replace link' : 'Save link'}
        </button>
        {status.source === 'ui' ? (
          <button
            type="button"
            className="cal-keeper-action"
            data-cal-ical={`${feed}:clear`}
            disabled={anyBusy}
            onClick={() => onIcal(feed, 'clear')}
          >
            {working && busy === `${feed}:clear` ? 'Removing…' : 'Remove saved link'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function FeedRow({
  id,
  feed,
  now,
  tz,
  pending,
  onAction,
  ical,
  icalBusy,
  icalReset,
  onIcal,
}: {
  id: CalendarFeedId;
  feed: CalendarFeed | null;
  now: Date;
  tz: string | null;
  pending: string | null;
  onAction: (feed: CalendarFeed, action: CalendarFeedAction) => void;
  ical?: IcalLinkStatus;
  icalBusy?: string | null;
  icalReset?: number;
  onIcal?: (feed: CalendarFeedId, action: IcalAction, url?: string) => void;
}) {
  const fallback = id === 'family' ? 'Family' : 'Work';
  return (
    <li className="card cal-keeper-feed" data-feed={id}>
      <div className="cal-keeper-feed-head">
        <h3>{feed?.label ?? fallback}</h3>
        <span className="cal-keeper-state" data-state={feed?.state ?? 'not_connected'}>
          {feed ? feedStateWord(feed) : 'not connected'}
        </span>
      </div>
      <dl className="cal-keeper-facts">
        <div>
          <dt>Bound to</dt>
          <dd>{feed?.person?.name ?? 'the house'}</dd>
        </div>
        <div>
          <dt>Account</dt>
          <dd>{feed?.account_email ?? 'none on file'}</dd>
        </div>
        <div>
          <dt>Last sync</dt>
          <dd>{feed ? lastSyncedWord(feed, now, tz) : 'never synced'}</dd>
        </div>
      </dl>
      {feed?.last_error ? (
        <p className="cal-keeper-error" role="status">Last error: {feed.last_error}</p>
      ) : null}
      {feed && actionsFor(feed).length > 0 ? (
        <div className="cal-keeper-actions">
          {actionsFor(feed).map((action) => (
            <button
              className="cal-keeper-action"
              type="button"
              key={action}
              data-cal-action={`${feed.id}:${action}`}
              disabled={pending !== null}
              onClick={() => onAction(feed, action)}
            >
              {pending === `${feed.id}:${action}` ? 'Working…' : ACTION_LABEL[action]}
            </button>
          ))}
        </div>
      ) : null}
      {ical && onIcal ? (
        <IcalLinkForm
          key={icalReset ?? 0}
          feed={id}
          status={ical}
          busy={icalBusy ?? null}
          onIcal={onIcal}
        />
      ) : null}
    </li>
  );
}

export function HolidaysSection({
  settings,
  busy,
  notice,
  onSave,
}: {
  settings: CalendarHolidaySettings;
  busy: boolean;
  notice: string | null;
  onSave: (enabled: string[]) => void;
}) {
  const slugs = settings.holidays.map((holiday) => holiday.slug);
  const enabled = settings.holidays.filter((holiday) => holiday.enabled).map((holiday) => holiday.slug);
  const anyOn = enabled.length > 0;
  const allOn = enabled.length === slugs.length;
  const masterRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (masterRef.current) masterRef.current.indeterminate = anyOn && !allOn;
  }, [anyOn, allOn]);
  return (
    <section className="card cal-keeper-holidays" data-cal-holidays="true" aria-label="Holidays">
      <h3>Holidays</h3>
      <p className="cal-keeper-holidays-note">
        US federal holidays shown on the calendar. Turn off any you do not want to see.
      </p>
      <label className="cal-keeper-holiday-master">
        <input
          ref={masterRef}
          type="checkbox"
          data-cal-holiday="all"
          checked={allOn}
          disabled={busy}
          onChange={(event) => onSave(event.currentTarget.checked ? slugs : [])}
        />
        <span>Show holidays</span>
      </label>
      <ul className="cal-keeper-holiday-list">
        {settings.holidays.map((holiday) => (
          <li key={holiday.slug}>
            <label className="cal-keeper-holiday-item">
              <input
                type="checkbox"
                data-cal-holiday={holiday.slug}
                checked={holiday.enabled}
                disabled={busy || !anyOn}
                onChange={(event) =>
                  onSave(
                    event.currentTarget.checked
                      ? [...enabled, holiday.slug]
                      : enabled.filter((slug) => slug !== holiday.slug),
                  )
                }
              />
              <span>{holiday.title}</span>
            </label>
          </li>
        ))}
      </ul>
      {notice ? (
        <p className="cal-keeper-notice" role="status" data-cal-holidays-notice="true">{notice}</p>
      ) : null}
    </section>
  );
}

export function CalendarKeeperView({
  state,
  now,
  pending,
  notice,
  onAction,
  ical,
  icalBusy,
  icalNotice,
  icalReset,
  onIcal,
  holidays,
  holidaysBusy = false,
  holidaysNotice = null,
  onHolidays,
}: {
  state: CalendarState;
  now: Date;
  pending: string | null;
  notice: string | null;
  onAction: (feed: CalendarFeed, action: CalendarFeedAction) => void;
  ical?: Partial<Record<CalendarFeedId, IcalLinkStatus>>;
  icalBusy?: string | null;
  icalNotice?: string | null;
  icalReset?: number;
  onIcal?: (feed: CalendarFeedId, action: IcalAction, url?: string) => void;
  holidays?: CalendarHolidaySettings | null;
  holidaysBusy?: boolean;
  holidaysNotice?: string | null;
  onHolidays?: (enabled: string[]) => void;
}) {
  const empty = nothingConfigured(state);
  return (
    <main className="cal-keeper">
      <Masthead title="The Calendar" sub="the Keeper's desk — two feeds, read only" />
      <div className="cal-keeper-stack">
        {notice ? <p className="cal-keeper-notice" role="status">{notice}</p> : null}
        {icalNotice ? (
          <p className="cal-keeper-notice" role="status" data-cal-ical-notice="true">{icalNotice}</p>
        ) : null}
        {empty ? (
          <p className="cal-keeper-empty" data-cal-state="unconfigured">
            Neither feed is connected yet. Paste a Google iCal link below, or set the
            OAuth credentials in the compose file environment variables (or the env
            drop-in <code>{CALENDAR_DROP_IN}</code> on the Burrow&apos;s own box); until
            then there is nothing here to sync, and nothing is wrong.
          </p>
        ) : null}
        <ul className="cal-keeper-feeds">
          {ROWS.map((id) => (
            <FeedRow
              id={id}
              feed={state.feeds.find((feed) => feed.id === id) ?? null}
              now={now}
              tz={state.tz}
              pending={pending}
              onAction={onAction}
              ical={ical?.[id]}
              icalBusy={icalBusy ?? null}
              icalReset={icalReset ?? 0}
              onIcal={onIcal}
              key={id}
            />
          ))}
        </ul>
        {holidays && onHolidays ? (
          <HolidaysSection
            settings={holidays}
            busy={holidaysBusy}
            notice={holidaysNotice}
            onSave={onHolidays}
          />
        ) : holidaysNotice ? (
          <p className="cal-keeper-notice" role="status">{holidaysNotice}</p>
        ) : null}
        <p className="cal-keeper-foot">
          The Burrow only ever reads these calendars. Nothing here writes back to Google.
        </p>
      </div>
    </main>
  );
}

export function CalendarKeeperUnavailable({
  loaded,
  notice,
  onRetry,
}: {
  loaded: boolean;
  notice: string | null;
  onRetry: () => void;
}) {
  return (
    <main className="cal-keeper">
      <Masthead title="The Calendar" sub="the Keeper's desk — two feeds, read only" />
      <div className="cal-keeper-stack">
        {loaded ? (
          <>
            <p className="cal-keeper-empty" data-cal-state="unconfigured">
              The Calendar isn&apos;t connected yet. Set its Google credentials in the
              compose file environment variables (or the env drop-in{' '}
              <code>{CALENDAR_DROP_IN}</code> on the Burrow&apos;s own box); until they
              are in place there is nothing here to sync.
            </p>
            {notice ? <p className="cal-keeper-notice" role="status">{notice}</p> : null}
            <button className="cal-keeper-action" type="button" onClick={onRetry}>
              Try again
            </button>
          </>
        ) : (
          <p className="cal-keeper-notice" role="status">Opening the calendar desk…</p>
        )}
      </div>
    </main>
  );
}

export function CalendarKeeper() {
  const [state, setState] = useState<CalendarState | null>(() => kept(() => api.calendarKeeper()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ical, setIcal] = useState<Partial<Record<CalendarFeedId, IcalLinkStatus>>>({});
  const [icalBusy, setIcalBusy] = useState<string | null>(null);
  const icalBusyRef = useRef<string | null>(null);
  const [icalNotice, setIcalNotice] = useState<string | null>(null);
  const [icalReset, setIcalReset] = useState(0);
  const [holidays, setHolidays] = useState<CalendarHolidaySettings | null>(null);
  const [holidaysBusy, setHolidaysBusy] = useState(false);
  const holidaysBusyRef = useRef(false);
  const [holidaysNotice, setHolidaysNotice] = useState<string | null>(null);

  function load(): void {
    api.calendarKeeper()
      .then((next) => {
        setState(next);
        setNotice(null);
      })
      .catch((error: unknown) => {
        // The routes may not exist yet, or the desk may be refusing. Either
        // way the Keeper sees an honest "not connected", never a crash. A desk
        // already showing from an earlier copy stays up on any failure but a
        // refusal (smooth pass ruling iv, ISC-94, ISC-36); with none showing
        // it is null already.
        setState((current) => (isRefusal(error) ? null : current));
        setNotice(message(error));
      })
      .finally(() => setLoaded(true));
  }

  function loadIcal(): void {
    api.adminIntegrations()
      .then((status) => setIcal(icalStatuses(status)))
      .catch(() => undefined);
  }

  function loadHolidays(): void {
    api.calendarHolidays()
      .then((next) => {
        setHolidays(next);
        setHolidaysNotice(null);
      })
      .catch((error: unknown) => setHolidaysNotice(message(error)));
  }

  useEffect(load, []);
  useEffect(() => {
    loadIcal();
    loadHolidays();
  }, []);

  function run(feed: CalendarFeed, action: CalendarFeedAction): void {
    const key = `${feed.id}:${action}`;
    if (pendingRef.current !== null) return;
    pendingRef.current = key;
    setPending(key);
    setNotice(null);
    api.calendarFeedAction(feed.id, action)
      .then((updated) => {
        setState((current) => (current ? applyFeed(current, updated) : current));
        setNotice(`${updated.label} is ${feedStateWord(updated)}.`);
      })
      .catch((error: unknown) => setNotice(message(error)))
      .finally(() => {
        pendingRef.current = null;
        setPending(null);
      });
  }

  function runIcal(feed: CalendarFeedId, action: IcalAction, url?: string): void {
    if (icalBusyRef.current !== null) return;
    const key = `${feed}:${action}`;
    icalBusyRef.current = key;
    setIcalBusy(key);
    setIcalNotice(null);
    const done = () => {
      icalBusyRef.current = null;
      setIcalBusy(null);
    };

    if (action === 'test') {
      api.calendarIcalTest(feed, url)
        .then((result) => setIcalNotice(result.message))
        .catch((error: unknown) => setIcalNotice(message(error)))
        .finally(done);
      return;
    }

    const saved = action === 'save'
      ? api.adminSaveIntegrations({ set: { [ICAL_KEYS[feed]]: url ?? '' } })
      : api.adminSaveIntegrations({ clear: [ICAL_KEYS[feed]] });
    saved
      .then((status) => {
        setIcal(icalStatuses(status));
        setIcalReset((value) => value + 1);
        if (action === 'clear') {
          setIcalNotice('The saved iCal link is removed.');
          return;
        }
        return api.calendarFeedAction(feed, 'sync').then((updated) => {
          setState((current) => (current ? applyFeed(current, updated) : current));
          setIcalNotice(
            updated.last_error
              ? `${feedStateWord(updated)} — ${updated.last_error}`
              : `${updated.label}: ${feedStateWord(updated)}.`,
          );
        });
      })
      .catch((error: unknown) => setIcalNotice(message(error)))
      .finally(done);
  }

  function runHolidays(enabled: string[]): void {
    if (holidaysBusyRef.current) return;
    holidaysBusyRef.current = true;
    setHolidaysBusy(true);
    setHolidaysNotice(null);
    api.calendarSaveHolidays(enabled)
      .then((next) => {
        setHolidays(next);
        setHolidaysNotice('Holiday choices saved.');
      })
      .catch((error: unknown) => setHolidaysNotice(message(error)))
      .finally(() => {
        holidaysBusyRef.current = false;
        setHolidaysBusy(false);
      });
  }

  if (!state) {
    return (
      <CalendarKeeperUnavailable
        loaded={loaded}
        notice={notice}
        onRetry={() => { setLoaded(false); load(); }}
      />
    );
  }

  return (
    <CalendarKeeperView
      state={state}
      now={new Date()}
      pending={pending}
      notice={notice}
      onAction={run}
      ical={ical}
      icalBusy={icalBusy}
      icalNotice={icalNotice}
      icalReset={icalReset}
      onIcal={runIcal}
      holidays={holidays}
      holidaysBusy={holidaysBusy}
      holidaysNotice={holidaysNotice}
      onHolidays={runHolidays}
    />
  );
}
