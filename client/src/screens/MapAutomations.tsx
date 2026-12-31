import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  isRefusal,
  type MapMapping,
  type MapSpell,
  type MapSpellCandidate,
  type MapSpellPatch,
  type MapSpellZone,
} from '../api.ts';
import { kept } from '../kept.ts';
import { MapAreaLoading, mapAreaMessage } from './MapArea.tsx';

/**
 * THE AUTOMATIONS DESK — curate the quick actions the family can run.
 *
 * The saved actions still use the map spell API and `map_spells` table. The
 * Keeper sees them as Automations: scenes, scripts, and automations from the
 * house, with a name, glyph, audience, zone, order, and remove control.
 */

export function MapAutomationsView({
  spells,
  zones,
  candidates,
  query,
  busySpell,
  notice,
  onQueryChange,
  onAdd,
  onEdit,
  onRemove,
}: {
  spells: readonly MapSpell[];
  zones: readonly MapSpellZone[];
  candidates: readonly MapSpellCandidate[];
  query: string;
  busySpell: number | string | null;
  notice?: string | null;
  onQueryChange: (value: string) => void;
  onAdd: (candidate: MapSpellCandidate) => void;
  onEdit: (spell: MapSpell, patch: MapSpellPatch) => void;
  onRemove: (spell: MapSpell) => void;
}) {
  const registered = new Set(spells.map((spell) => spell.entity_id));
  const needle = query.trim().toLowerCase();
  const available = candidates.filter((candidate) => (
    !registered.has(candidate.entity_id)
    && (
      !needle
      || candidate.display_name.toLowerCase().includes(needle)
      || candidate.entity_id.toLowerCase().includes(needle)
    )
  ));
  const busy = busySpell !== null;

  function submitEdit(event: FormEvent<HTMLFormElement>, spell: MapSpell) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const zone = String(data.get('zone') ?? '');
    onEdit(spell, {
      display_name: String(data.get('display_name') ?? ''),
      glyph: String(data.get('glyph') ?? ''),
      cast_by: data.get('cast_by') === 'all' ? 'all' : 'adults',
      zone: zone === '' ? null : zone,
    });
  }

  return (
    <section className="card ad-card ad-map-spells" aria-labelledby="ad-automations-heading">
      <div className="ad-card-title">
        <div>
          <p className="label">Automations</p>
          <h2 id="ad-automations-heading">Curate the house automations</h2>
        </div>
        <span className="ad-state">
          {spells.length} {spells.length === 1 ? 'automation' : 'automations'}
        </span>
      </div>
      <p className="ad-map-spells-help">
        Choose from the house&apos;s scenes, scripts, and automations. The family
        will only see the automations kept here.
      </p>
      {notice ? <p className="ad-notice" role="status">{notice}</p> : null}

      <div className="ad-map-spells-grid">
        <div className="ad-map-spellbook" role="group" aria-label="Curated automations">
          <h3>Curated automations</h3>
          {spells.map((spell, index) => (
            <form
              className="ad-map-spell-row"
              key={`${spell.id}:${spell.display_name}:${spell.glyph}:${spell.cast_by}:${spell.zone ?? ''}`}
              onSubmit={(event) => submitEdit(event, spell)}
            >
              <label className="ad-field ad-map-spell-glyph">
                <span>Glyph</span>
                <input
                  name="glyph"
                  defaultValue={spell.glyph}
                  maxLength={8}
                  aria-label={`Glyph for ${spell.display_name}`}
                  disabled={busy}
                />
              </label>
              <label className="ad-field ad-map-spell-name">
                <span>Name</span>
                <input
                  name="display_name"
                  defaultValue={spell.display_name}
                  maxLength={80}
                  aria-label={`Name for ${spell.display_name}`}
                  disabled={busy}
                />
                <small>{spell.entity_id}</small>
              </label>
              <label className="ad-field ad-map-spell-audience">
                <span>Who may use it</span>
                <select name="cast_by" defaultValue={spell.cast_by} disabled={busy}>
                  <option value="adults">Adults only</option>
                  <option value="all">Everyone</option>
                </select>
              </label>
              <label className="ad-field ad-map-spell-zone">
                <span>Where it applies</span>
                <select name="zone" defaultValue={spell.zone ?? ''} disabled={busy}>
                  <option value="">The whole house</option>
                  <optgroup label="Areas">
                    {zones.filter((zone) => zone.kind === 'area').map((zone) => (
                      <option key={zone.id} value={zone.id}>{zone.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Rooms">
                    {zones.filter((zone) => zone.kind === 'room').map((zone) => (
                      <option key={zone.id} value={zone.id}>{zone.label}</option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <div className="ad-map-spell-actions">
                <button
                  className="ad-button btn btn-quiet"
                  type="button"
                  aria-label={`Move ${spell.display_name} up`}
                  disabled={busy || index === 0}
                  onClick={() => onEdit(spell, { sort: index - 1 })}
                >
                  ↑
                </button>
                <button
                  className="ad-button btn btn-quiet"
                  type="button"
                  aria-label={`Move ${spell.display_name} down`}
                  disabled={busy || index === spells.length - 1}
                  onClick={() => onEdit(spell, { sort: index + 1 })}
                >
                  ↓
                </button>
                <button className="ad-button ad-button-primary btn" type="submit" disabled={busy}>
                  Save
                </button>
                <button
                  className="ad-button btn btn-quiet btn-danger"
                  type="button"
                  aria-label={`Remove ${spell.display_name}`}
                  disabled={busy}
                  onClick={() => onRemove(spell)}
                >
                  Remove
                </button>
              </div>
            </form>
          ))}
          {spells.length === 0 ? (
            <p className="meta">No automations yet.</p>
          ) : null}
        </div>

        <div className="ad-map-spell-browser">
          <h3>Browse the house</h3>
          <label className="ad-field">
            <span>Find a scene, script, or automation</span>
            <input
              type="search"
              value={query}
              placeholder="Search the house…"
              onChange={(event) => onQueryChange(event.currentTarget.value)}
            />
          </label>
          <div className="ad-map-spell-candidates">
            {available.map((candidate) => (
              <article className="ad-map-spell-candidate" key={candidate.entity_id}>
                <span>
                  <strong>{candidate.display_name}</strong>
                  <small>{candidate.domain} · {candidate.entity_id}</small>
                </span>
                <button
                  className="ad-button ad-button-primary btn"
                  type="button"
                  aria-label={`Add ${candidate.display_name}`}
                  disabled={busy}
                  onClick={() => onAdd(candidate)}
                >
                  Add
                </button>
              </article>
            ))}
            {available.length === 0 ? (
              <p className="meta">
                {candidates.length === 0
                  ? 'Ask the house to reveal its available actions.'
                  : 'No uncurated house actions match this search.'}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

export function MapAutomationsArea() {
  const [mapping, setMapping] = useState<MapMapping | null>(() => kept(() => api.mapMapping()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [busySpell, setBusySpell] = useState<number | string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busyRef = useRef(false);

  function load(): void {
    api.mapMapping()
      .then((next) => setMapping(next))
      .catch((error: unknown) => {
        setMapping((current) => (isRefusal(error) ? null : current));
        setNotice(mapAreaMessage(error, 'The automations desk did not answer.'));
      })
      .finally(() => setLoaded(true));
  }

  useEffect(load, []);

  function replaceSpell(updated: MapSpell): void {
    setMapping((current) => current ? {
      ...current,
      spells: current.spells
        .map((spell) => spell.id === updated.id ? updated : spell)
        .toSorted((left, right) => left.sort - right.sort || left.id - right.id),
    } : current);
  }

  async function addSpell(candidate: MapSpellCandidate): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(candidate.entity_id);
    setNotice(null);
    try {
      const spell = await api.addMapSpell({ entity_id: candidate.entity_id });
      setMapping((current) => current ? {
        ...current,
        spells: [...current.spells, spell]
          .toSorted((left, right) => left.sort - right.sort || left.id - right.id),
      } : current);
      setNotice(`${spell.display_name} is now an automation.`);
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The automations desk did not answer.'));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  async function editSpell(spell: MapSpell, patch: MapSpellPatch): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(spell.id);
    setNotice(null);
    try {
      const updated = await api.updateMapSpell(spell.id, patch);
      if ('sort' in patch) {
        setMapping(await api.mapMapping());
        setNotice(`${updated.display_name} was updated.`);
      } else {
        replaceSpell(updated);
        setNotice(`${updated.display_name} has been updated.`);
      }
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The automations desk did not answer.'));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  async function removeSpell(spell: MapSpell): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(spell.id);
    setNotice(null);
    try {
      await api.removeMapSpell(spell.id);
      setMapping((current) => current ? {
        ...current,
        spells: current.spells
          .filter((candidate) => candidate.id !== spell.id)
          .map((candidate, sort) => ({ ...candidate, sort })),
      } : current);
      setNotice(`${spell.display_name} was removed from the automations.`);
    } catch (error) {
      setNotice(mapAreaMessage(error, 'The automations desk did not answer.'));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  if (!mapping) {
    return (
      <MapAreaLoading
        title="Automations"
        sub="curate the house quick actions"
        notice={notice}
        loaded={loaded}
        onRetry={() => {
          setLoaded(false);
          setNotice(null);
          load();
        }}
      />
    );
  }

  return (
    <section className="ad-section ad-map-rooms" aria-labelledby="ad-automations-area-heading">
      <header className="ad-section-head">
        <div>
          <p className="label">Automations</p>
          <h1 id="ad-automations-area-heading">Quick actions for the family</h1>
          <p className="ad-map-rooms-note">
            Pick the scenes, scripts, and automations the family sees on the house screens.
          </p>
        </div>
      </header>
      <MapAutomationsView
        spells={mapping.spells}
        zones={mapping.spellZones}
        candidates={mapping.spellEntities}
        query={query}
        busySpell={busySpell}
        notice={notice}
        onQueryChange={setQuery}
        onAdd={(candidate) => void addSpell(candidate)}
        onEdit={(spell, patch) => void editSpell(spell, patch)}
        onRemove={(spell) => void removeSpell(spell)}
      />
    </section>
  );
}
