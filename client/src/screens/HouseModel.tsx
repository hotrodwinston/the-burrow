/**
 * The openHAB model, on the Keeper's Desk.
 *
 * The doctor above answers "does the wall's own guess exist in openHAB?". This
 * page answers the other half, in the Keeper's words: "here is every item my
 * house has, this is the room openHAB puts it in, and this is where I want it on
 * my map". A save writes both halves at once — the mark's room and name, and the
 * item that mark commands — so nobody edits `BURROW_OPENHAB_ITEMS` by hand.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  api,
  openHabRuleHealth,
  type HouseModel,
  type HouseModelItem,
  type HouseModelRoom,
  type HouseModelSaved,
} from '../api.ts';
import {
  HOUSE_ACTIONS_CHANGED_EVENT,
  announceHouseActionsChanged,
} from './MapArea.tsx';
import './house-model.css';

const TRANSPORT: Record<HouseModel['transport'], string> = {
  openhab: 'openHAB',
  'home-assistant': 'Home Assistant (openHAB is not configured)',
  demo: 'Demo house (no smart-home endpoint configured)',
};

const KIND: Record<NonNullable<HouseModelItem['kind']>, string> = {
  light: 'light',
  switch: 'switch',
  media: 'player',
  camera: 'camera',
  door: 'door',
  motion: 'motion',
  temp: 'temperature',
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The house could not read openHAB just now.';
}

function groupByLocation(items: HouseModelItem[]): { location: string; items: HouseModelItem[] }[] {
  const groups: { location: string; items: HouseModelItem[] }[] = [];
  for (const item of items) {
    const location = item.location ?? 'No location in openHAB';
    const last = groups[groups.length - 1];
    if (last && last.location === location) last.items.push(item);
    else groups.push({ location, items: [item] });
  }
  return groups;
}

type RowProps = {
  row: HouseModelItem;
  rooms: HouseModelRoom[];
  onSaved: (saved: HouseModelSaved) => void;
  onProblem: (text: string) => void;
};

function ModelRow({ row, rooms, onSaved, onProblem }: RowProps) {
  const [entityId, setEntityId] = useState(row.entity_id ?? '');
  const [name, setName] = useState(row.display_name ?? row.label);
  const [room, setRoom] = useState(row.room ?? '');
  const [busy, setBusy] = useState(false);

  const editable = row.entity_id !== null && row.kind !== null && row.action === null;

  const save = async () => {
    if (busy || !editable) return;
    setBusy(true);
    try {
      const saved = await api.adminPlaceHouseModel({
        item: row.item,
        entity_id: entityId.trim(),
        display_name: name.trim(),
        room: room || null,
      });
      onSaved(saved);
      onProblem('');
    } catch (error) {
      onProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className="hm-row" data-placed={row.room !== null} data-drawable={editable}>
      <th scope="row">
        <b>{row.label}</b>
        <code>{row.item}</code>
        <span className="hm-type">
          {row.action ? `openHAB ${row.action}` : row.kind ? KIND[row.kind] : row.type}
          {row.location_from === 'group' ? ' · room from its groups' : ''}
        </span>
        {row.mapped ? <span className="hm-chip">mapped</span> : null}
      </th>
      <td>
        {editable ? (
          <input
            className="hm-input hm-id"
            value={entityId}
            aria-label={`Burrow id for ${row.label}`}
            spellCheck={false}
            onChange={(event) => setEntityId(event.target.value)}
          />
        ) : (
          <span className="hm-hint">
            {row.action
              ? <>An openHAB {row.action}. Add it in <a href="/admin#automations">Automations</a>.</>
              : row.semantics_class === 'Location'
                ? 'An openHAB room, not a device.'
                : 'The wall does not draw this type.'}
          </span>
        )}
      </td>
      <td>
        {editable ? (
          <input
            className="hm-input"
            value={name}
            aria-label={`Name for ${row.label}`}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        ) : null}
      </td>
      <td>
        {editable ? (
          <select
            className="hm-input hm-room"
            value={room}
            aria-label={`Room for ${row.label}`}
            onChange={(event) => setRoom(event.target.value)}
          >
            <option value="">Unsorted</option>
            {rooms.map((entry) => (
              <option value={entry.id} key={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        ) : null}
      </td>
      <td className="hm-save">
        {editable ? (
          <button type="button" className="cta quiet" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        ) : null}
      </td>
    </tr>
  );
}

export function HouseModelArea() {
  const [data, setData] = useState<HouseModel | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [addingRule, setAddingRule] = useState<string | null>(null);
  const [onlyUnplaced, setOnlyUnplaced] = useState(false);

  const load = useCallback(async (keepNotice = false) => {
    setBusy(true);
    try {
      setData(await api.adminHouseModel());
      if (!keepNotice) setNotice('');
    } catch (error) {
      setNotice(message(error));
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

  const addRule = async (rule: HouseModel['rules'][number]) => {
    if (addingRule !== null) return;
    setAddingRule(rule.uid);
    setNotice('');
    try {
      const spell = await api.addMapSpell({ entity_id: rule.entity_id });
      setNotice(`${spell.display_name} is now an Automation.`);
      announceHouseActionsChanged();
    } catch (error) {
      setNotice(message(error));
    } finally {
      setAddingRule(null);
    }
  };

  const onSaved = (saved: HouseModelSaved) => {
    setData((current) => current === null ? current : {
      ...current,
      items: current.items.map((item) => item.entity_id === saved.entity_id
        ? { ...item, display_name: saved.display_name, room: saved.room }
        : item),
      counts: {
        ...current.counts,
        placed: current.items.filter((item) => item.entity_id === saved.entity_id
          ? saved.room !== null
          : item.room !== null).length,
      },
    });
  };

  const shown = onlyUnplaced
    ? (data?.items ?? []).filter((item) => item.room === null)
    : data?.items ?? [];
  const groups = groupByLocation(shown);

  return (
    <section className="hm">
      <h2>The house · every openHAB item</h2>
      <p className="hm-intro">
        Every item your openHAB has, with the room its own model puts it in. Give a device a Burrow id, a
        name and a room, and the wall draws it there and commands that item. A save also records the
        mapping, so you never edit the JSON by hand. Scene, script, and automation items and openHAB
        rules show as actions: add them here or in Automations and bind any rule or item they need.
      </p>

      <div className="hm-bar">
        <button type="button" className="cta quiet" onClick={() => void load()} disabled={busy}>
          {busy ? 'Reading…' : 'Read again'}
        </button>
        <label className="hm-toggle">
          <input
            type="checkbox"
            checked={onlyUnplaced}
            onChange={() => setOnlyUnplaced((on) => !on)}
          />
          Only the unplaced
        </label>
        {data ? (
          <span className="hm-count">
            {data.counts.items} items · {data.counts.drawable} the wall can draw ·{' '}
            {data.counts.actions} {data.counts.actions === 1 ? 'action' : 'actions'}
            {data.transport === 'openhab' ? <> · {data.rules.length} {data.rules.length === 1 ? 'rule' : 'rules'}</> : null}
            {' '}· {data.counts.placed} placed
          </span>
        ) : null}
      </div>
      <p role="status" className="hm-status">{notice}</p>

      {data ? (
        <>
          <p className="hm-facts">
            Talks to <b>{TRANSPORT[data.transport]}</b>
            {data.base_url ? <> at <code>{data.base_url}</code></> : null}
          </p>
          {data.problem ? <p className="hm-problem">{data.problem}</p> : null}
          {data.transport !== 'openhab' ? (
            <p className="hm-note">
              No openHAB endpoint is set. Fill in <code>BURROW_OPENHAB_URL</code> and{' '}
              <code>BURROW_OPENHAB_TOKEN</code> on the Integrations page, then read again.
            </p>
          ) : null}

          {data.items.length === 0 && data.reachable !== false ? (
            <p className="hm-note">openHAB answered, but it has no items.</p>
          ) : null}

          {data.counts.actions === 0 && data.transport === 'openhab' && data.reachable !== false ? (
            <p className="hm-note">
              No openHAB action items yet. Name an item like <code>MovieTime_Scene</code>,{' '}
              <code>Bedtime_Script</code>, or <code>Porch_Automation</code>, or add an openHAB rule
              directly as an Automation or bind one in Automations.
            </p>
          ) : null}

          {shown.length > 0 ? (
            <div className="hm-table-wrap">
              <table className="hm-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Burrow id</th>
                    <th scope="col">Name on the wall</th>
                    <th scope="col">Burrow room</th>
                    <th scope="col"><span className="hm-sr">Save</span></th>
                  </tr>
                </thead>
                {groups.map((group) => (
                  <tbody key={group.location}>
                    <tr className="hm-group">
                      <th scope="colgroup" colSpan={5}>{group.location}</th>
                    </tr>
                    {group.items.map((row) => (
                      <ModelRow
                        key={row.item}
                        row={row}
                        rooms={data.rooms}
                        onSaved={onSaved}
                        onProblem={setNotice}
                      />
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          ) : data.items.length > 0 ? (
            <p className="hm-note">Every item is placed.</p>
          ) : null}

          {data.rules.length > 0 ? (
            <section className="hm-rules" aria-labelledby="hm-rules-heading">
              <h3 id="hm-rules-heading">openHAB rules</h3>
              <p className="hm-note">
                Add any openHAB rule directly as an Automation. The wall runs it with openHAB&apos;s Run Now action.
              </p>
              <ul className="hm-rule-list">
                {data.rules.map((rule) => {
                  const health = openHabRuleHealth(rule);
                  return (
                    <li className="hm-rule-row" key={rule.uid}>
                      <div className="hm-rule-main">
                        <b>{rule.name}</b>
                        <code>{rule.entity_id}</code>
                        <span className="hm-hint">
                          rule {rule.uid}{rule.tags.length > 0 ? ` · ${rule.tags.join(', ')}` : ''}
                          {' '}· Health: {health.label}{health.detail ? ` (${health.detail})` : ''}
                        </span>
                        {rule.conflict ? (
                          <span className="hm-hint">
                            Automation id also used by item {rule.conflict}. Rename one before adding.
                          </span>
                        ) : null}
                      </div>
                      <div className="hm-rule-actions">
                        {rule.in_automations ? (
                          <>
                            <span className="hm-chip">in Automations</span>
                            <a href="/admin#automations">Open in Automations</a>
                          </>
                        ) : rule.conflict ? (
                          <span className="hm-chip">blocked</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="cta quiet"
                              disabled={addingRule !== null}
                              onClick={() => void addRule(rule)}
                            >
                              {addingRule === rule.uid ? 'Adding…' : 'Add'}
                            </button>
                            <a href="/admin#automations">Open Automations</a>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : data.transport === 'openhab' && data.reachable !== false ? (
            <p className="hm-note">openHAB has no rules yet.</p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
