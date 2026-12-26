/**
 * Integration settings, on the Keeper's Desk.
 *
 * A household should not need a shell to point the wall at its house. The form
 * is generated from the server's own list, so a field the server would reject
 * never appears here; secrets come back only as "set" and where they came from.
 * A value saved here wins over `.env`, and removing it hands the key back.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, type IntegrationFieldStatus, type IntegrationsStatus } from '../api.ts';
import './integrations.css';

const SOURCE: Record<IntegrationFieldStatus['source'], string> = {
  ui: 'saved here',
  env: 'from environment',
  unset: 'not set',
};

export function sourceWord(source: IntegrationFieldStatus['source']): string {
  return SOURCE[source];
}

function placeholder(field: IntegrationFieldStatus, clearing: boolean): string {
  if (field.secret && field.set && !clearing) return 'saved — type to replace, or remove it below';
  if (field.kind !== 'url') return '';
  return field.key.endsWith('_ICAL_URL')
    ? 'https://calendar.google.com/calendar/ical/…'
    : 'http://…';
}

function Field({
  field,
  draft,
  clearing,
  onDraft,
  onClear,
}: {
  field: IntegrationFieldStatus;
  draft: string | undefined;
  clearing: boolean;
  onDraft: (key: string, value: string) => void;
  onClear: (key: string) => void;
}) {
  const settled = field.secret ? '' : field.value ?? '';
  const value = draft ?? (clearing ? '' : settled);
  const label = (
    <span className="ig-label">
      {field.label}
      <span className="ig-source" data-source={clearing ? 'unset' : field.source}>
        {clearing ? 'will be removed' : sourceWord(field.source)}
      </span>
      {field.restart && !clearing ? <span className="ig-restart">restart to apply</span> : null}
    </span>
  );
  const help = field.help ? <small className="ig-help">{field.help}</small> : null;
  const clear = field.source === 'ui' ? (
    <button
      type="button"
      className="ig-clear"
      onClick={() => onClear(field.key)}
    >
      {clearing ? 'Keep the saved value' : 'Remove saved value'}
    </button>
  ) : null;

  if (field.kind === 'toggle') {
    const on = value === 'on';
    return (
      <div className="ig-field">
        <div className="ig-toggle-row">
          {label}
          <button
            type="button"
            className="ig-switch"
            role="switch"
            aria-checked={on}
            aria-label={field.label}
            onClick={() => onDraft(field.key, on ? 'off' : 'on')}
          >
            <span className="ig-switch-word" aria-hidden="true">{on ? 'On' : 'Off'}</span>
            <span className="ig-switch-track" aria-hidden="true">
              <span className="ig-switch-knob" />
            </span>
          </button>
        </div>
        {help}
        {clear}
      </div>
    );
  }

  return (
    <label className="ig-field">
      {label}
      <input
        type={field.secret ? 'password' : 'text'}
        value={value}
        placeholder={placeholder(field, clearing)}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onDraft(field.key, next);
        }}
      />
      {help}
      {clear}
    </label>
  );
}

export function IntegrationsArea() {
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [clearing, setClearing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await api.adminIntegrations());
      setDrafts({});
      setClearing([]);
      setMessage('');
    } catch {
      setMessage('The integrations could not be read just now.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const draftKeys = Object.entries(drafts).filter(([, value]) => value.trim() !== '');
  const dirty = draftKeys.length > 0 || clearing.length > 0;

  const save = async () => {
    const set = Object.fromEntries(draftKeys);
    setBusy(true);
    try {
      const next = await api.adminSaveIntegrations({
        ...(draftKeys.length ? { set } : {}),
        ...(clearing.length ? { clear: clearing } : {}),
      });
      setStatus(next);
      setDrafts({});
      setClearing([]);
      setMessage('Saved. Settings marked “restart to apply” take effect after the next container restart; the rest apply on the next request.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Those settings could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const draft = (key: string, value: string) =>
    setDrafts((prev) => ({ ...prev, [key]: value }));

  const toggleClear = (key: string) =>
    setClearing((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  return (
    <section className="ig">
      <h2>Integrations</h2>
      <p className="ig-intro">
        Every setting a household can change lives here: the house, the assistant and its voice, the
        fridge (photos), rooms, AI keys, announcements, branding and the network gates. A value saved
        here wins; leave a field blank and whatever <code>.env</code> or the compose file holds still
        applies, so an existing install keeps working. Secrets are stored in this house's own database
        and are never shown again. A field marked <em>restart to apply</em> is read as the server
        starts; everything else applies on the next request. Google Calendar shows only its iCal links
        here: its OAuth, feed and poll settings belong in the compose file environment variables. The
        process's own keys — listening port, bind address, database path — also belong to the container.
      </p>

      <p role="status" className="ig-status">{message}</p>

      {status ? (
        <>
          <nav className="ig-jump" aria-label="Jump to an integration group">
            {status.groups.map((group) => (
              <button
                key={group.id}
                type="button"
                className="ig-jump-link"
                onClick={() => document.getElementById(`ig-${group.id}`)?.scrollIntoView({ block: 'start' })}
              >
                {group.title}
              </button>
            ))}
          </nav>
          {status.groups.map((group) => (
            <fieldset key={group.id} id={`ig-${group.id}`} className="ig-group">
              <legend>{group.title}</legend>
              <p className="ig-note">{group.note}</p>
              {group.envOnly ? (
                <details className="ig-env-only" data-ig-env-only={group.id}>
                  <summary>{group.envOnly.title}</summary>
                  <p>{group.envOnly.note}</p>
                  <ul>
                    {group.envOnly.fields.map((field) => (
                      <li key={field.key}>
                        <code>{field.key}</code>
                        <span>{field.help}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {group.fields.map((field) => (
                <Field
                  key={field.key}
                  field={field}
                  draft={drafts[field.key]}
                  clearing={clearing.includes(field.key)}
                  onDraft={draft}
                  onClear={toggleClear}
                />
              ))}
            </fieldset>
          ))}

          <div className="ig-actions">
            <button type="button" className="cta" onClick={() => void save()} disabled={busy || !dirty}>
              {busy ? 'Saving…' : 'Save integrations'}
            </button>
            <button
              type="button"
              className="cta quiet"
              onClick={() => {
                setDrafts({});
                setClearing([]);
                setMessage('');
              }}
              disabled={busy || !dirty}
            >
              Discard changes
            </button>
            <button type="button" className="cta quiet" onClick={() => void load()} disabled={busy}>
              Reload
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
