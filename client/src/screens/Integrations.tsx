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
  env: 'from .env',
  unset: 'not set',
};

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
  return (
    <label className="ig-field">
      <span className="ig-label">
        {field.label}
        <span className="ig-source" data-source={clearing ? 'unset' : field.source}>
          {clearing ? 'will be removed' : SOURCE[field.source]}
        </span>
      </span>
      <input
        type={field.secret ? 'password' : 'text'}
        value={value}
        placeholder={
          field.secret && field.set && !clearing
            ? 'saved — type to replace, or remove it below'
            : field.kind === 'url'
              ? 'http://…'
              : ''
        }
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onDraft(field.key, next);
        }}
      />
      {field.help ? <small className="ig-help">{field.help}</small> : null}
      {field.source === 'ui' ? (
        <button
          type="button"
          className="ig-clear"
          onClick={() => onClear(field.key)}
        >
          {clearing ? 'Keep the saved value' : 'Remove saved value'}
        </button>
      ) : null}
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
    const set: Record<string, string> = {};
    for (const [key, value] of draftKeys) set[key] = value;
    setBusy(true);
    try {
      const next = await api.adminSaveIntegrations({
        ...(Object.keys(set).length ? { set } : {}),
        ...(clearing.length ? { clear: clearing } : {}),
      });
      setStatus(next);
      setDrafts({});
      setClearing([]);
      setMessage('Saved. The house uses this from its next request.');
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
        Point the house at your things without editing an env file. A value saved here wins; leave a
        field blank and whatever <code>.env</code> holds still applies, so nothing has to move.
        Secrets are stored in this house's own database and are never shown again.
      </p>

      <p role="status" className="ig-status">{message}</p>

      {status ? (
        <>
          {status.groups.map((group) => (
            <fieldset key={group.id} className="ig-group">
              <legend>{group.title}</legend>
              <p className="ig-note">{group.note}</p>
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
