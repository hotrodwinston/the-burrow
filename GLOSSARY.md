# The Burrow

A locally hosted family operating system. Its words for the family's durable record and how it survives the app.

## Language

### Features (The 7 Starter Modules)

**Module**:
One family feature (`owlery`, `grocery`, `calendar`, `pensieve`, `tasks`, `map`, `verse`), owning its own shared content and each person's interaction with it.
_Avoid_: app, plugin, section

**Today's Verse** (`verse`):
The panel-only module behind the kitchen wall's "Today's verse" card. Each house day it caches one verse read from bible.com's verse of the day at 5:00 AM local time (`daily_verses`); the card changes at 5:00 AM and keeps the last cached verse if bible.com cannot be read.
_Avoid_: Memory, verse deck

**Mail** (`owlery`):
The family mail module (`owlery_letters`). Delivery is known; reading is private.

**Groceries & Dinner** (`grocery`):
The shared household shopping list (`grocery_items`) and daily dinner line (`grocery_dinners`).

**The Calendar** (`calendar`):
The shared household schedule (`calendar_events`) and countdowns (`calendar_countdowns`, `calendar_countdown_hidden`).

**Memories & The Daily Burrow** (`pensieve`):
On-This-Day family photo memories, face rings (`pensieve_faces`), and the moving-photo broadsheet front page on the kitchen wall.

**House map** (`map`):
The family room dashboard (`map_floors`, `map_rooms`, `map_entities`, `map_spells`, `map_meta`), with one card per room grouped by floor, room candles, timers, and header weather. The Keeper's Desk has **Rooms & floors** for floors and rooms, **Device settings** for names, visibility, hero marks, and remote drive access, and **Automations** for family quick actions. `map_meta` marks demo tables claimed by a Keeper, and `map/meta.json` exports those markers. In openHAB, **Automations** can add a rule directly as a new automation (an `automation.rule_*` id, such as `automation.rule_bedtime_rule`, maps to `rule:<uid>`) and can bind a quick action to an item (sends ON) or a rule (`rule:<uid>` runs it); the house model and doctor list openHAB rules with health and id-conflict warnings too, and a map export keeps rule links in `map/openhab.json`. openHAB media items have no remote drive control, and the row says so.

### Tasks & Burrow Koin (`tasks`)

**Task**:
A shared piece of family work (`tasks_tasks`), assigned to one or more people with a schedule and optional steps.
_Avoid_: chore, job

**Occurrence**:
One person's task on one due day and one part of that day. Several parts share one day's habit result.

**Mark**:
A dated decision (`tasks_events`) that an occurrence or one of its steps is done or undone. A correction preserves the earlier decision.
_Avoid_: score

**Burrow Koin**:
The household's configurable append-only reward currency ledger (`tasks_koin`). Every earn, hold, spend, give, or take is an immutable row; a child's balance is `SUM(amount)` over their rows.

**Pardon**:
A parent's dated forgiveness (`tasks_pardons`) of a missed due day so that the person's habit streak continues.

**Send-back**:
A parent's dated request to redo an occurrence or a named step, optionally with a short note.

**Part of day**:
Morning, afternoon, or evening. A task without a part is available any time that day.

**Take turns**:
One person does each due day's task, following the parent's chosen roster order.
_Avoid_: shared check

**Each does it**:
Every assigned person does the task independently and keeps their own marks and habit streak.

**Wall session**:
The brief period after a person enters their PIN when the kitchen wall can act as them.

### The durable record

**Export**:
The set of plain files, readable by a person without the app, that holds everything the family would want to keep if The Burrow stopped running.
_Avoid_: backup, dump, snapshot

**Snapshot**:
A verified copy of the live database file, taken while the server runs.
_Avoid_: backup, export

**Restore**:
Rebuilding a working Burrow database from an export alone.
_Avoid_: import, recovery, reload

**Round trip**:
Restoring an export and exporting the result again; the export survives when the second export is byte-identical to the first.
_Avoid_: re-export, regeneration

**Golden export**:
The family's most recent real export, used as the reference a round trip must reproduce.
_Avoid_: fixture, sample export

**Restore drill**:
A rehearsal that restores an export into a throwaway database and proves nothing was lost against the live one.
_Avoid_: restore test, recovery check
