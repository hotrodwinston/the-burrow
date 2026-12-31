/**
 * The openHAB doctor, on the Keeper's Desk.
 *
 * The wall never says when an item name is wrong: the light simply does nothing.
 * This page says what the house will ask for, what openHAB answered, and hands
 * the keeper a ready-made `BURROW_OPENHAB_ITEMS` JSON so the fix is a paste and
 * a paste on the Integrations page rather than a hunt through item names.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  api,
  call,
  openHabRuleHealth,
  type OpenHabActionTargets,
} from '../api.ts';
import {
  HOUSE_ACTIONS_CHANGED_EVENT,
  announceHouseActionsChanged,
} from './MapArea.tsx';
import './house-doctor.css';

type DoctorEntity = {
  entity_id: string;
  item: string;
  mapping: 'explicit' | 'derived' | 'convention';
  source: 'device' | 'spell' | 'weather' | 'speaker';
  label: string;
  exists: boolean | null;
  state: string | null;
  type: string | null;
};

type DoctorAction = {
  item: string;
  label: string;
  entity_id: string;
  domain: 'scene' | 'script' | 'automation';
  in_automations: boolean;
  enabled?: boolean | null;
  status?: string | null;
  status_detail?: string | null;
  conflict?: string | null;
};

type Doctor = {
  transport: 'openhab' | 'home-assistant' | 'demo';
  base_url: string | null;
  item_overrides: number;
  reachable: boolean | null;
  problem: string | null;
  counts: { requested: number; found: number; missing: number };
  entities: DoctorEntity[];
  actions: DoctorAction[];
  checked_at: string;
};

const TRANSPORT: Record<Doctor['transport'], string> = {
  openhab: 'openHAB',
  'home-assistant': 'Home Assistant (openHAB is not configured)',
  demo: 'Demo house (no smart-home endpoint configured)',
};

const SOURCE: Record<DoctorEntity['source'], string> = {
  device: 'Rooms',
  spell: 'Scene',
  weather: 'Weather',
  speaker: 'Speaker',
};

const MAPPING: Record<DoctorEntity['mapping'], string> = {
  explicit: 'mapped by hand',
  derived: 'from its type',
  convention: 'by its name',
};

function found(entity: DoctorEntity): string {
  if (entity.exists === true) return 'found';
  if (entity.exists === false) return 'missing';
  return 'not asked';
}

export function HouseDoctorArea() {
  const [data, setData] = useState<Doctor | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [targets, setTargets] = useState<OpenHabActionTargets | null>(null);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [addingAction, setAddingAction] = useState<string | null>(null);
  const [repairing, setRepairing] = useState<string | null>(null);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (keepMessage = false) => {
    setBusy(true);
    try {
      const answer = await call<Doctor>('/api/admin/house/openhab');
      setData(answer);
      if (!keepMessage) setMessage('');
      if (answer.transport === 'openhab') {
        try {
          setTargets(await api.adminOpenHabActions());
          setTargetsError(null);
        } catch (error) {
          setTargets(null);
          setTargetsError(
            error instanceof Error ? error.message : 'The openHAB rules and items could not be read.',
          );
        }
      } else {
        setTargets(null);
        setTargetsError(null);
      }
    } catch {
      setMessage('The doctor could not read the house just now.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => void load(true);
    window.addEventListener(HOUSE_ACTIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(HOUSE_ACTIONS_CHANGED_EVENT, refresh);
  }, [load]);

  const addAction = async (action: DoctorAction) => {
    if (addingAction !== null) return;
    setAddingAction(action.entity_id);
    setMessage('');
    try {
      const spell = await api.addMapSpell({ entity_id: action.entity_id });
      setMessage(`${spell.display_name} is now an Automation.`);
      announceHouseActionsChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The doctor could not add that action.');
    } finally {
      setAddingAction(null);
    }
  };

  const repairTarget = async (entityId: string, target: string) => {
    if (repairing !== null) return;
    setRepairing(entityId);
    setMessage('');
    try {
      await api.adminBindHouseAction(entityId, target === 'clear' ? null : target);
      setMessage(
        target === 'clear'
          ? 'The action uses its own openHAB item again.'
          : `The action now runs ${target.replace(/^rule:/, '')}.`,
      );
      announceHouseActionsChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The doctor could not change that target.');
    } finally {
      setRepairing(null);
    }
  };

  const entities = data?.entities ?? [];
  const shown = onlyMissing ? entities.filter((entity) => entity.exists === false) : entities;
  const mapping = JSON.stringify(
    Object.fromEntries(entities.filter((entity) => entity.exists === false).map((entity) => [entity.entity_id, entity.item])),
    null,
    2,
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(mapping);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setMessage('Could not copy: select the JSON and copy it by hand.');
    }
  };

  return (
    <section className="hd">
      <h2>The house · openHAB</h2>
      <p className="hd-intro">
        Every light, scene, speaker and weather reading the wall asks this house for, the openHAB item it
        looks for, and whether openHAB has it. A wrong name here is a control that does nothing.
        Scene, script, and automation items and openHAB rules openHAB has are listed below so you can add them here or in Automations.
      </p>

      <div className="hd-bar">
        <button type="button" className="cta quiet" onClick={() => void load()} disabled={busy}>
          {busy ? 'Checking…' : 'Check again'}
        </button>
        <label className="hd-toggle">
          <input
            type="checkbox"
            checked={onlyMissing}
            onChange={() => setOnlyMissing((on) => !on)}
          />
          Only the missing
        </label>
      </div>
      <p role="status" className="hd-status">{message}</p>

      {data ? (
        <>
          <dl className="hd-facts">
            <div><dt>Talks to</dt><dd>{TRANSPORT[data.transport]}</dd></div>
            <div><dt>Endpoint</dt><dd><code>{data.base_url ?? 'not set'}</code></dd></div>
            <div><dt>Mapped by hand</dt><dd>{data.item_overrides}</dd></div>
            <div><dt>Requested</dt><dd>{data.counts.requested}</dd></div>
            <div><dt>Missing</dt><dd data-missing={data.counts.missing > 0}>{data.counts.missing}</dd></div>
          </dl>

          {data.problem ? <p className="hd-problem">{data.problem}</p> : null}

          {data.transport !== 'openhab' ? (
            <p className="hd-note">
              No openHAB endpoint is configured, so nothing was checked against openHAB. This is the list the
              wall will look for once `BURROW_OPENHAB_URL` and `BURROW_OPENHAB_TOKEN` are set.
            </p>
          ) : null}

          {shown.length === 0 ? (
            <p className="hd-note">
              {onlyMissing ? 'Nothing is missing: every name the wall asks for exists in openHAB.' : 'The house has no devices, scenes, speakers or weather entity yet.'}
            </p>
          ) : (
            <ul className="hd-list">
              {shown.map((entity) => (
                <li key={entity.entity_id} className="hd-row" data-found={found(entity)}>
                  <div className="hd-row-main">
                    <b>{entity.label}</b>
                    <code>{entity.item}</code>
                    <span className="hd-entity">{entity.entity_id}</span>
                  </div>
                  <div className="hd-row-side">
                    <span className="hd-chip">{found(entity)}</span>
                    <span className="hd-meta">{SOURCE[entity.source]} · {MAPPING[entity.mapping]}</span>
                    {entity.exists === true ? (
                      <span className="hd-meta">{entity.type || 'item'}{entity.state ? ` · ${entity.state}` : ''}</span>
                    ) : null}
                    {entity.source === 'spell' && entity.exists === false ? (
                      <>
                        <span className="hd-meta">
                          {entity.item.startsWith('rule:')
                            ? 'Check this openHAB rule exists, or choose a new target below.'
                            : 'Create this item and let a rule react to ON, or bind a rule in Automations.'}
                        </span>
                        {entity.item.startsWith('rule:') ? (
                          <label className="hd-repair">
                            <span>Choose a new target</span>
                            <select
                              aria-label={`New openHAB target for ${entity.label}`}
                              value=""
                              disabled={repairing === entity.entity_id || targets === null}
                              onChange={(event) => {
                                const value = event.currentTarget.value;
                                if (value !== '') void repairTarget(entity.entity_id, value);
                              }}
                            >
                              <option value="">
                                {targets
                                  ? 'Choose a rule or item'
                                  : targetsError
                                    ? 'Could not read openHAB rules'
                                    : 'Reading openHAB…'}
                              </option>
                              <option value="clear">Use its own item name</option>
                              {targets && targets.rules.length > 0 ? (
                                <optgroup label="Rules">
                                  {targets.rules.map((rule) => (
                                    <option key={rule.uid} value={`rule:${rule.uid}`}>{rule.name}</option>
                                  ))}
                                </optgroup>
                              ) : null}
                              {targets && targets.items.length > 0 ? (
                                <optgroup label="Items">
                                  {targets.items.map((item) => (
                                    <option key={item.name} value={item.name}>{item.label} ({item.type})</option>
                                  ))}
                                </optgroup>
                              ) : null}
                            </select>
                            {targets?.problem ? <span>{targets.problem}</span> : null}
                            {targetsError ? <span>{targetsError}</span> : null}
                          </label>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <section className="hd-actions" aria-labelledby="hd-actions-heading">
            <h3 id="hd-actions-heading">OpenHAB actions and rules found</h3>
            {data.actions.length > 0 ? (
              <ul className="hd-list">
                {data.actions.map((action) => {
                  const isRule = action.item.startsWith('rule:');
                  const health = isRule ? openHabRuleHealth(action) : null;
                  return (
                    <li key={`${action.item}:${action.entity_id}`} className="hd-row">
                      <div className="hd-row-main">
                        <b>{action.label}</b>
                        <code>{action.item}</code>
                        <span className="hd-entity">{action.entity_id}</span>
                      </div>
                      <div className="hd-row-side">
                        <span className="hd-chip">{action.domain}</span>
                        {health ? (
                          <span className="hd-meta">
                            Rule health: {health.label}{health.detail ? ` (${health.detail})` : ''}
                          </span>
                        ) : null}
                        {action.conflict ? (
                          <span className="hd-meta">
                            Automation id also used by item {action.conflict}. Rename one before adding.
                          </span>
                        ) : null}
                        {action.in_automations ? (
                          <>
                            <span className="hd-chip">in Automations</span>
                            <a href="/admin#automations">Open in Automations</a>
                          </>
                        ) : isRule && action.conflict ? (
                          <span className="hd-chip">blocked</span>
                        ) : isRule ? (
                          <button
                            type="button"
                            className="cta quiet"
                            disabled={addingAction !== null}
                            onClick={() => void addAction(action)}
                          >
                            {addingAction === action.entity_id ? 'Adding…' : 'Add'}
                          </button>
                        ) : (
                          <a href="/admin#automations">Add in Automations</a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="hd-note">
                {data.transport === 'openhab'
                  ? 'No scene, script, or automation items found. Name an item MovieTime_Scene, Bedtime_Script, or Porch_Automation, or bind an openHAB rule directly in Automations.'
                  : 'Connect openHAB to see its action items here.'}
              </p>
            )}
          </section>

          {data.counts.missing > 0 ? (
            <div className="hd-fix">
              <h3>A mapping to start from</h3>
              <p>
                Paste this into <code>BURROW_OPENHAB_ITEMS</code> on the <b>Integrations</b> page and
                correct the item names to the ones your openHAB actually has. It takes effect at once.
              </p>
              <textarea readOnly value={mapping} rows={Math.min(12, Math.max(3, data.counts.missing + 1))} aria-label="Suggested BURROW_OPENHAB_ITEMS JSON" />
              <button type="button" className="cta quiet" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy JSON'}</button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
