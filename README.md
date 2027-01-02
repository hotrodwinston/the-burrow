# The Burrow · Open-Source Family Command Center

**Own your family calendar, chore board, reward currency, moving-photo newspaper, and home dashboard—without a locked-down screen, a monthly subscription, or a cloud account.**

Built for **Video 577 ("We Beat Skylight Calendar")**, **The Burrow** is a local-first family portal (`/`) and 1920×1080 kitchen wall dashboard (`/panel`) powered by **Bun + TypeScript + React + SQLite**.

- **Run it anywhere**: starts in 30 seconds with `bun start` or `docker compose up -d` on any laptop, Mac Mini, Windows/Linux PC, Synology/Unraid NAS, Proxmox VM, or Raspberry Pi.
- **Put it on any screen**: open `/panel` on an old iPad on the kitchen counter, an Android tablet, any web browser, a TV, or a 27-inch touchscreen monitor on the wall. Open `/` on parents' phones and laptops.
- **Connect it from the app**: the Keeper's Desk → **Integrations** page holds every household setting — openHAB **and Home Assistant**, Immich and photo caching, the two Google Calendar iCal links, the Ask assistant with its speech-to-text and text-to-speech endpoints and off switch, the Ask fallback key, announcements, room/dinner/timer entities, house branding, timezone and the network gates — in the household database, with no env file to edit, no rebuild, and no restart (the few values read at startup are marked *restart to apply*). Google Calendar's OAuth, feed and poll settings are set only in the compose file environment variables. A value saved there wins over `.env`, and removing it hands the key back to the environment.
- **Use whatever tools you want**: works **100% standalone out of the box** with zero `.env` keys required (using built-in demo providers and local SQLite; demo mode is on by default when integrations are unconfigured, and setting `BURROW_DEMO_MODE=off` disables all sample demo data immediately). If you happen to run Google Calendar, openHAB, or Immich, each one connects independently—or you can paste a prompt from [`PROMPTS.md`](PROMPTS.md) into Claude Code, Codex, or Cursor to swap in whatever tools you actually own.

![The Burrow 1920x1080 Kitchen Wall Home Board](docs/screenshots/wall-home.png)

---

## Quickstart (30 Seconds · Zero API Keys Required)

### Option A: Run with Bun (Mac, Linux, Windows, Pi)

```bash
git clone https://github.com/theNetworkChuck/the-burrow.git
cd the-burrow

bun install
bun run seed     # Creates var/burrow.sqlite with demo family accounts & wall PINs 1111-4444
bun run build    # Builds the Vite React client into client/dist
bun start        # Listening on http://localhost:7780
```

### Option B: Run with Docker Compose (Any Docker Host or NAS)

```bash
git clone https://github.com/theNetworkChuck/the-burrow.git
cd the-burrow

docker compose up -d
```

The container automatically seeds `/app/var/burrow.sqlite` (persisted in the `burrow-data` Docker volume, or on your host at `./var` if you run `mkdir -p var` and use a bind mount) on first boot. To customize your family roster in Docker without rebuilding the image, copy or write your custom roster to `/app/var/family.local.json` inside the persistent `burrow-data` volume (for example: `docker compose cp data/family.local.json burrow:/app/var/family.local.json && docker compose exec burrow bun run reset-family --yes`), or set `BURROW_FAMILY_CONFIG`.

### Option C: Portainer

Two stack styles, depending on how you deploy:

**Repository stack (builds on the Docker host, needs no registry).** Stacks → Add stack → Repository, point it at this repository, and set the compose path to `docker-compose.yml`. Portainer clones the repo and builds the image on the host itself. No `.env` is needed either: every integration key is passed through with a `${...}` default, so put your values in the stack's Environment variables panel (unset keys just stay in demo mode).

**Web editor stack (runs a published image).** Paste [`docker-compose.portainer.yml`](docker-compose.portainer.yml) into Stacks → Add stack → Web editor and set your values in Portainer's Environment variables panel. That file deliberately has no `env_file` and no host UID/GID mapping, so it works with no checkout; everything durable lives in the `burrow-data` volume. The image is published to `ghcr.io/hotrodwinston/the-burrow` by `.github/workflows/release.yml` whenever a `v*` tag is pushed (currently `linux/amd64`; see the note in that workflow to add `arm64` back) — pin `BURROW_IMAGE_TAG` to a release (e.g. `1.2.0`) instead of `latest`. If the GHCR package is private, add a registry with `read:packages` under Portainer → Registries first.

Both paths serve the wall at `http://<host>:7780/panel`.

### Open Your Screens

- **Kitchen Wall Dashboard (1920×1080, login-free on LAN)**: [`http://localhost:7780/panel`](http://localhost:7780/panel)
- **Family Portal (Phone & Desktop)**: [`http://localhost:7780/`](http://localhost:7780/) (initial parent sign-in credentials are written to `var/initial-credentials.txt` on first seed, or in Docker via `docker compose exec burrow cat /app/var/initial-credentials.txt`; the compose stacks also arm a default Keeper sign-in, `${BURROW_KEEPER_USERNAME:-<first grown-up>}` / `${BURROW_KEEPER_PASSWORD:-burrow-keeper}`, for stacks where that file cannot be opened — set your own in the app and it wins from then on; kids' demo wall PINs are `1111`, `2222`, `3333`, `4444`).

### From Outside the Home (Android App + Pangolin mTLS)

The [`android/`](android/README.md) folder holds a small Android WebView app for opening The Burrow through a [Pangolin](https://pangolin.net) tunnel that requires a client certificate (mTLS). The certificate and key are installed on the phone; Android's KeyChain keeps the key and the app only asks Android to use it during the tunnel's TLS handshake. Build it with `./gradlew assembleDebug` (JDK 17, Android SDK 35). The full guide — certificate creation, Pangolin resource setup, Burrow environment settings, and install steps — is in [`android/README.md`](android/README.md).

### Kitchen Wall Kiosk App (Local Network)

The [`burrow_panel/`](burrow_panel/README.md) folder holds a second Android WebView app that shows the `/panel` kitchen wall full screen on a tablet or touchscreen on the home network. It locks to landscape and reverse landscape, hides the system bars, keeps the screen on, and has a size picker for the Small (1024×600), Wide (16:9) and Tall (4:3) wall stages. It allows HTTP for the local network and needs no client certificate. Build it with `./gradlew assembleDebug` in that folder. Setup, `BURROW_WALL_NETS`, and troubleshooting are in [`burrow_panel/README.md`](burrow_panel/README.md).

---

## What Ships in the Starter (The 7 Core Modules)

| Module | Wall Surface (`/panel`) | Family Portal (`/`) | Standalone vs. Connected |
|---|---|---|---|
| **Calendar** (`calendar`) | **Today Card** with face rings + **THE DAY** (Week & Month views, PIN/voice event add, automatic 60-day birthday & holiday countdowns) | `/calendar` schedule & countdown manager | Boots with relative-to-today demo events and supports standalone local SQLite event creation; optionally mirrors Google Calendar (`BURROW_CAL_*`). |
| **Tasks & Burrow Koin** (`tasks`) | **Tasks Card** with live progress rings, **Burrow Koin** balances, Zone Mode chore timer takeover, and PIN-gated reward shop (`FAMILY`) | `/tasks` parent task editor, coin pay table, & reward approvals | 100% local SQLite with append-only coin ledger (`tasks_koin`); optional openHAB rule cues (`BURROW_ZONE_MODE_SCRIPT`). |
| **Groceries & Dinner** (`grocery`) | **Tonight's Dinner** banner at the foot of Today + voice update door | `/grocery` shared shopping list & weekly dinner planner | 100% local SQLite (`grocery/dinner.md` export). |
| **Memories & The Daily Burrow** (`pensieve`) | **On This Day** tilted photo card, full-screen **Memories** album viewer, and **The Daily Burrow** moving-photo newspaper screen saver | `/memories` photo memories & face chooser | Boots with synthetic photos and looping H.264 MP4 motion clips; optionally connects to Immich (`BURROW_IMMICH_*`). |
| **Mail** (`owlery`) | Family mail broadcast post behind **THE DAY** | `/mail` ink pad & family mail | 100% local SQLite (`owlery_letters`). |
| **Rooms** (`map`) | **Rooms** card grid with a control tile per device and one card per room, plus header **Weather** and **Timers** | `/map` room & device controls | Ships with a 19-room, 2-floor sample house and demo weather; optionally connects to openHAB (`BURROW_OPENHAB_*`). |
| **Today's Verse** (`verse`) | **Today's verse** card on the home board, refreshed each morning at 5:00 local time | Panel block only (`blocks.verse`), no portal page | 100% local SQLite cache (`daily_verses`) fetched from `https://www.bible.com/verse-of-the-day`. |

### The Daily Burrow (Moving-Photo Front Page)

When the kitchen wall sits idle, it transforms into **The Daily Burrow**—a MinaLima-inspired broadsheet newspaper featuring "On This Day" family headlines and continuously looping H.264 motion clips. Touch anywhere on the glass to return instantly to the home board.

![The Daily Burrow Moving-Photo Newspaper](docs/screenshots/daily-burrow.png)

### The Two-Floor Sample House (`Rooms`)

Tap **Rooms** in the bottom dock to open the room dashboard (`Living Room`, `Kitchen`, `Dining Room`, `Entry`, `Study`, `Upstairs Hall`, `Primary Bedroom`, `Kids Room 1`, `Kids Room 2`, `Bath`). Each room is a card with one control tile per device — light, switch, speaker, camera or door. In demo mode, tapping a tile updates the in-memory house state immediately.

![The Rooms dashboard](docs/screenshots/rooms.png)

### Ask (the wall's assistant)

The **Ask** door replaces the local voice satellite the video's reference scripts describe — that satellite was never included, so the old tile answered nothing on any other house. Ask speaks the OpenAI-compatible REST API, so it can run entirely on a CPU-only homelab (Ollama for answers, faster-whisper for speech-to-text, Piper for speech) or against a hosted provider. Point it at endpoints with `BURROW_ASSISTANT_URL`, plus `BURROW_ASSISTANT_STT_URL` and `BURROW_ASSISTANT_TTS_URL` for voice. With nothing configured the door is not drawn at all, and `BURROW_ASSISTANT=off` hides it and refuses every assistant route even when an endpoint or `BURROW_OPENAI_KEY` is present — delete the line to bring it back. Typed questions work even when voice is not configured, and the wall timers keep their own existing path.

### Honest Data, Live Rooms, and Quick Actions

The wall no longer presents sample data as if it were the house. When an integration is running on its demo provider, or is simply not connected, the card it feeds wears a small "sample data" or "not connected" chip — so a broken link looks broken instead of looking like a house with the wrong lights. On openHAB the wall also stops waiting for its 45-second read: item changes are pushed over openHAB's own `/rest/events` and the panel is re-read within a couple of seconds.

Up to four of the household's scenes, scripts and automations (called quick actions in Rooms) now sit on the front page as a pinned quick-action row, one tap from Goodnight or All lights off, cast through the same wall route Rooms uses. The Keeper's Desk gains **The house** tab: every entity the wall asks for, the openHAB item each one resolved to, what is missing, and a ready-to-paste `BURROW_OPENHAB_ITEMS` block for the gaps.

#### openHAB Actions and Remotes

openHAB has no native scene or script list in The Burrow. An openHAB **item** becomes an Automations candidate when its name ends with `_Scene`, `_Script`, or `_Automation` (for example `Movie_Time_Scene` → `scene.movie_time`). Its label becomes the display name. You can also map a Switch, Dimmer, or Color item to a scene, script, or automation id in `BURROW_OPENHAB_ITEMS`; the item keeps its own device mark and is offered as an action too.

When a family member runs the action, The Burrow sends `ON` to that item. Your openHAB rule must react to `ON`. **Automations** also lists openHAB rules from `/rest/rules` as candidates: add one directly as a new Automation and The Burrow maps it to `rule:<uid>` automatically. A uid with only lowercase letters, digits, and underscores keeps its name, such as `bedtime_rule` → `automation.rule_bedtime_rule`. Other uids get a short stable suffix, so different spellings do not share one Automation id. In **The Keeper's Desk → Automations**, a Keeper can also bind an existing action to an openHAB Switch, Dimmer, or Color item, or to an openHAB rule with `rule:<uid>`. A rule binding runs the rule directly. You can also put `rule:<uid>` in `BURROW_OPENHAB_ITEMS` for a scene, script, or automation id. The house model and doctor list openHAB rules as actions too. They show rule health, mark rules already in Automations, and warn when an item already owns a rule's Automation id. A Keeper can add a rule there or choose a new target for a missing rule in the doctor. A map export saves rule links in `map/openhab.json`, so a restored map keeps them. The dinner script is always excluded.

Remote control (“Who may drive”) needs a Home Assistant style remote entity beside the media player. openHAB media items do not have that entity, so **Device settings** explains the limit on the row instead of showing a broken control. Use the screen’s own remote or app with openHAB.

The **The house** tab lists every openHAB action item it finds and helps you bind missing actions.

Announcements speak through the integration the house already has: name one text entity with `BURROW_ANNOUNCE_ENTITY`, and whatever rule already drives your speakers says what the Burrow writes to it (`bun server/announce-cli.ts "Dinner is ready"`, or `POST /api/panel/announce` from the wall's networks). No Google API, no model, no microphone.

---

## Make It Yours with AI (`PROMPTS.md` & `AGENTS.md`)

The real point of Video 577 isn't that you should copy our exact house—it's that **software is now personal**. You can open an AI coding agent in this folder and reshape the entire app around your family in minutes:

1. **[`PROMPTS.md` — 6 Copy-Paste AI Customization Prompts](PROMPTS.md)**
   - **Prompt 1 (`Interview Me & Customize Our Family Portal`)**: Your AI interviews you about your family members, kids' ages, chore rewards, and screens, writes your personal roster to gitignored `data/family.local.json` (so public GitHub forks never commit real children's names, birthdays, or PINs!), and runs `bun run reset-family --yes` (or in Docker: `docker compose cp data/family.local.json burrow:/app/var/family.local.json && docker compose exec burrow bun run reset-family --yes`, or via `BURROW_FAMILY_CONFIG`).
   - **Prompt 2 (`Swap or Remove External Integrations`)**: Replace Immich with a local photo folder, replace Google Calendar with an `.ics` URL, or remove smart-home cards for a simpler board.
   - **Prompt 3 (`Shape Our Rooms and Floors`)**: Hand your AI your floor and room list to edit the starter SQL, or use the Keeper's Desk → Rooms & floors menu to rename, add, reorder, move, and remove rooms and floors.
   - **Prompt 4 (`Build a Brand-New Module`)**: Add a new module through the one-line `server/modules/index.ts` contract.
   - **Prompt 5 (`Mockup a New Screen First`)**: Generate a standalone HTML mockup before editing React components.
   - **Prompt 6 (`Optional Voice Assistant & Home Assistant Wiring`)**: Customize the Home Assistant YAML and voice webhooks for your entities.
2. **[`AGENTS.md` / `CLAUDE.md` — The AI Agent Operating Manual](AGENTS.md)**
   - Auto-loaded by Claude Code, Codex, Cursor, and Antigravity. Teaches your AI the `"shared content, per-person state"` SQLite pattern, the 1-line module contract, the 1920×1080 no-scroll wall geometry rules, and the CSS/React guardrails.
3. **`bun run verify-custom` (`tools/verify-custom.ts`)**
   - Automated validator that every prompt runs to verify `data/family.json` (and `data/family.local.json`), CSS token rules, `AGENTS.md` references, and TypeScript compilation.

---

## Optional: How NetworkChuck Built the Physical Wall in Video 577

Want to build the exact 27-inch kitchen touchscreen and "Hey Pat" local voice satellite from the video? Again, **this hardware is 100% optional**—an iPad on a stand or any browser works great—but everything from the video is documented and ready to use:

- **[`docs/VIDEO-577-BUILD.md`](docs/VIDEO-577-BUILD.md)** — Full walkthrough covering the Waveshare 27" capacitive touch monitor, Raspberry Pi 5 (8GB), Keyestudio ReSpeaker 2-Mic Pi HAT v1.0 (`wm8960-soundcard` overlay), PipeWire split HDMI-speaker / HAT-mic routing, Wayland Chromium kiosk flags, and Linux Voice Assistant pairing.
- **[`examples/video-577-pi-and-ha/wall/`](examples/video-577-pi-and-ha/wall/)** — Generic, env-driven `setup-pi.sh` (supports `--dry-run`), `kiosk.service`, `pipewire-wall.sh`, `lva_launch.py` (`WALL_ONE_ASK=1` + `cancel_run`), and `probe_cancel.py`.
- **[`examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml`](examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml)** — Ready-to-import Home Assistant `script.zone_mode` and `rest_command` webhooks for Pat's 3 voice webhook doors (`/api/m/grocery/dinner/voice`, `/api/m/calendar/countdowns/voice`, `/api/m/calendar/events/voice`) plus `/api/m/tasks/zone-mode/start` (using a parent-bound `tasks:keeper` token with `{"via": "voice"}`).

---

## Privacy, Network Traffic & LAN Security

The Burrow stores all durable data in a single local SQLite file (`var/burrow.sqlite`) and exports human-readable Markdown and JSON snapshots via `bun run export`. It contains **zero analytics, zero tracking beacons, and zero cloud phone-home calls**.

| Destination | Env Keys | When Called |
|---|---|---|
| **None (Default Demo / Standalone Mode)** | *(none, or `BURROW_DEMO_MODE=off`)* | **Zero outbound network requests.** Calendar, Tasks, Groceries, Mail, Memories, and Map run 100% locally. Today's Verse reads its daily verse from bible.com (`https://www.bible.com/verse-of-the-day`) and keeps the last cached verse if the site is unreachable. Demo mode is on by default when integrations are unconfigured; setting `BURROW_DEMO_MODE=off` disables all sample demo data immediately. |
| **Google Calendar API** (`oauth2.googleapis.com`, `www.googleapis.com`) | `BURROW_CAL_*` | Only when configured to mirror or add events to your Google Calendar. |
| **openHAB** (Local LAN) | `BURROW_OPENHAB_URL`, `BURROW_OPENHAB_TOKEN`, `BURROW_OPENHAB_ITEMS`, `BURROW_OPENHAB_WEATHER_ITEM` | Only when configured to read item states (`/rest/items`), send commands, and follow `/rest/events`. Home Assistant stays as a fallback via `BURROW_HASS_*`. |
| **Immich** (Local LAN) | `BURROW_IMMICH_*` | Only when configured to pull On-This-Day family photos and faces from your local Immich server. |
| **Ask fallback (OpenAI)** | `BURROW_OPENAI_KEY` (`OPENAI_API_KEY`) | Only when `BURROW_ASSISTANT_URL` is not set and the family uses Ask. |

- **Reverse-Proxy & Public-Tunnel Protection (`/api/panel*` → 404)**: `/api/panel` and `/api/panel/*` unconditionally block `cf-connecting-ip` with HTTP `404` and reject reverse-proxy headers (`x-forwarded-for`, `x-real-ip`, `forwarded`, `true-client-ip`) unless `BURROW_TRUST_PROXY=1` is set for a local LAN reverse proxy.
- **Trusted Wall Subnet Fence (`BURROW_WALL_NETS`)**: All login-free wall writes (Timers, Burrow Koin requests, Calendar wall adds, Map device controls, and Pat voice webhooks) and full photo album browsing are restricted to source IPs listed in `BURROW_WALL_NETS` (defaulting to loopback `127.0.0.1,::1` when unset, and supporting the `private` / `lan` shorthand for RFC1918 private networks such as `192.168.1.1/24` or `10.0.0.1/8`). See [`SECURITY.md`](SECURITY.md) for details.

---

## Useful Commands

```bash
bun start                        # Start the server on http://0.0.0.0:7780
bun run dev                      # Start with hot reload
bun run build                    # Build the React client (client/dist)
bun run seed                     # Seed initial database from data/family.local.json or data/family.json
bun run reset-family --yes       # Checkpoint WAL, archive var/burrow.sqlite, and reseed cleanly
bun run verify-custom            # Validate family config, Map rooms, CSS tokens, AGENTS.md, and TypeScript
bunx tsc --noEmit                # Typecheck server, client, shared, and tools
bun test                         # Run the test suite
bun run export                   # Export all durable tables to human-readable Markdown/JSON
bun run restore-drill            # Rebuild a fresh DB from export/ and verify every table matches
bun run roundtrip                # Prove export -> restore -> export is byte-identical
```

---

## License

Released under the **[MIT License](LICENSE)** (`Copyright (c) 2026 NetworkChuck`). Fork it, point your AI at [`PROMPTS.md`](PROMPTS.md) (which writes your personal family roster to gitignored `data/family.local.json`), and make it your family's own.
