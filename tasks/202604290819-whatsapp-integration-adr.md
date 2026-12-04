# ADR: WhatsApp Notifications, App Events and Media Capture

**Date:** 2026-04-29 (revised 2026-10-08, 2026-12-04)
**Status:** Accepted, with open questions (see [Open Questions](#open-questions))
**Deciders:** Veli Gebrev

> **Revision 2026-12-04:** Restructured from one WhatsApp feature into **three standalone
> components plus an orchestrator**: a WhatsApp sender, an app event bus with a time-based
> scheduler, and a media capture service. Each can be built and tested on its own, and the
> orchestrator (`notifications.js`) wires them together. Other changes:
>
> - Registration open is time-derived. No API call opens it, so the old Phase 4 hook ("games API
>   POST when `status` transitions to `open`") pointed at something that does not exist. A
>   scheduler now raises it.
> - Automatic team draws are **deferred**. Attendance has been low enough that draws are being
>   delayed by hand. The draw stays user-triggered. Only the replay video and teams screenshot
>   are automated.
> - Draw media waits for team logos by keeping the promise `generateLogosForDraw` already returns.
>   No file-watcher is needed.
> - Recording runs in a **separate Playwright container**, so the distroless app image is untouched.
> - Baileys is re-pinned to stable **`7.0.1`** (from `7.0.0-rc14`).
> - Player-removed notifications remain in v1.
>
> **Revision 2026-12-04 (b):** Settled open questions: capture goes through the public URL; player-removed
> rules (active list or team, with remaining count and next on the waiting list); only the first
> draw of a session sends media; soundtrack library sourcing and licensing; `TZ` set via `APP_TZ`
> in `deploy.env`.
>
> **Revision 2026-10-08:** Re-assessed Baileys maintenance, added the channel boundary, moved
> notification hooks out of `playerManager`, added operational hardening.

---

## Context

Leagr reaches players through the app and through email (access-code recovery). The groups that
use it coordinate in WhatsApp, and several weekly admin tasks are currently done by hand: posting
the registration link, and recording the draw replay with music and posting it with a screenshot
of the teams.

### v1 use cases

| Event              | Trigger                                    | Message                                                                          |
| ------------------ | ------------------------------------------ | -------------------------------------------------------------------------------- |
| Registration opens | **Time-based**: league registration window | Text + link (link previews already work, see `202610231030-link-share-previews`) |
| Teams drawn        | **User**: "Generate Teams" button          | Draw replay video + teams screenshot                                             |
| Player removed     | **User**: player removal                   | Text: a spot has opened                                                          |

### Deferred

- Automatic team draw at `teamDrawTime`. The scheduler makes this easy to add later, and it is a
  product decision, not a technical one.
- Inbound messages and bot commands, direct messages to players, other channels.

---

## Decision

Build three components that do not know about each other, plus one module that wires them together:

```
            PRODUCERS                                 CONSUMER
 ┌──────────────────────────────┐
 │ API routes                   │  emit
 │  POST /api/teams    ─────────┼──────────┐
 │  DELETE /api/players ────────┼────────┐ │
 └──────────────────────────────┘        │ │
 ┌──────────────────────────────┐        ▼ ▼
 │ scheduler.js (minute tick)   │──▶  events.js  ──on──▶  notifications.js  (orchestrator)
 └──────────────────────────────┘   (in-process bus)        │  config, toggles, formatting
                                                            │
                                         ┌──────────────────┴─────────────────┐
                                         ▼                                    ▼
                                 capture.js (client)                  whatsapp.js (adapter)
                                         │ HTTP                               │ WebSocket
                                         ▼                                    ▼
                              leagr-capture container                    WhatsApp Web
                              (Playwright + ffmpeg)
```

1. **WhatsApp sender** (`src/lib/server/whatsapp.js`): sends `{ text } | { image, caption } |
{ video, caption }` to a group by name. It is the only module that imports `baileys`.
2. **Events** (`src/lib/server/events.js` + `src/lib/server/scheduler.js`): a small typed
   in-process event bus. API routes emit user-triggered events, and a scheduler emits time-based
   ones.
3. **Media capture** (`capture/` service + `src/lib/server/capture.js` client): a separate
   container that drives a headless browser like a user would, then returns an MP4 or PNG.
4. **Orchestrator** (`src/lib/server/notifications.js`): subscribes to events, reads each
   league's notification config, calls capture when needed, and sends through `whatsapp.js`.
   This is the only module that knows about all three components.

### Module rules

1. **Only `whatsapp.js` imports `baileys`.** JIDs, Baileys message shapes and socket events never
   leave it.
2. **Server managers never emit or notify.** Events are raised by API routes, after the operation
   succeeded, and by the scheduler. `playerManager` and the other managers have no network side
   effects, and their tests need no mocks.
3. **Producers don't know who listens.** A route emits `teams.drawn` and returns. It does not
   import `notifications.js`, `capture.js` or `whatsapp.js`.
4. **Nothing downstream can fail or delay a request.** `emit()` is synchronous. Each listener is
   wrapped so a throw or a rejected promise is logged and swallowed.
5. **One channel, one capture backend.** No provider registry. A second channel would implement the
   same `send / getStatus / listTargets` surface.

---

## Component 1: WhatsApp Sender

Mostly unchanged from the 2026-10-08 revision.

### Library: Baileys `7.0.1`, exact pin

| Date       | Release      | Note                                                                    |
| ---------- | ------------ | ----------------------------------------------------------------------- |
| 2026-07-29 | `7.0.0-rc14` | Previous pin                                                            |
| 2026-12-01 | `7.0.0`      | First stable 7.x. WA Web version bumps now land via release PRs (#2939) |
| 2026-12-03 | `7.0.1`      | One fix: handle and ack the `<status>` stanza (#2958)                   |

- `.npmrc` has `min-release-age=5`, so npm refuses `7.0.1` until about 2026-12-08. The single
  commit since `7.0.0` was reviewed by hand (2026-12-04) and accepted. Install with a one-off
  override: `npm install --save-exact baileys@7.0.1 --min-release-age=0`. Do not relax `.npmrc`.
- Pairing-code (phone-number) linking is still broken upstream (#2764 open). **Pair by QR only.**
- PR #2844 (the WA Web version bump cited previously) was closed unmerged and superseded by the
  release process. Still fetch the WA Web version at runtime on connect, falling back to the
  bundled one.
- `whatsapp-rust-bridge@0.5.4` is still a dependency. **Run the container smoke test before
  building on it** (the same libc trap as `sharp`, see the Dockerfile `prod-deps` comment).
- Fallback if Baileys stalls: whatsapp-web.js (Puppeteer-based). Only the adapter changes.

### Interface

```js
send(groupName, message); // message: { text } | { image, caption } | { video, caption }
// → { ok: true } | { ok: false, reason: 'not-connected' | 'group-not-found'
//                                       | 'group-ambiguous' | 'send-failed' }
getStatus(); // 'disabled' | 'connecting' | 'connected' | 'qr-pending' | 'logged-out'
listTargets(); // group display names
```

- One session per deployment. The paired number is a member of each league's group. Groups are
  resolved by name to JID from an in-memory map, rebuilt on (re)connect.
- `loggedOut` (401) stops the reconnect loop and sets status to `logged-out`, logged at `error`.
  Other disconnect reasons reconnect with backoff.
- `send` calls are serialised through one queue with a small gap between sends, so a burst
  (video + screenshot, several leagues opening at the same minute) does not look like spam.

### Account and environments

- **Account:** "Leagr Announcements", a dedicated SIM on a spare phone. The phone is the primary
  device and must stay powered and online. WhatsApp eventually unlinks companion devices whose
  primary has been offline for about two weeks, which would surface as `logged-out`.
- **One SIM, used in dev until ship.** Pair against the dev machine first. Dev sends to a private
  test group or uses `WHATSAPP_DEV_DESTINATION`. **Never run dev and prod against the same auth
  state at once.** Two clients with one session repeatedly disconnect each other.
- **Moving to prod** (see [Open Questions](#open-questions)): either re-pair on prod, or copy the
  dev auth directory into the prod data dir and delete it from dev. If copying, the files must end
  up owned by uid 65532. Files copied in from Windows arrive root-owned, which is the silent
  "reads fine, writes nothing" failure from the September nonroot cutover.

### Environment variables

| Variable                   | Default               | Purpose                                                                                  |
| -------------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| `WHATSAPP_ENABLED`         | `false`               | Master switch. When false the adapter never connects                                     |
| `WHATSAPP_AUTH_PATH`       | `data/whatsapp-auth/` | Baileys auth state directory                                                             |
| `WHATSAPP_DEV_DESTINATION` | —                     | E.164 number. When set, every send goes here instead of the group, with a warning logged |

`whatsapp-auth` sits next to the league directories under `DATA_DIR`. Add it to
`reservedLeagueNames.js` so no league can claim that subdomain. Anything that enumerates leagues
from `DATA_DIR` (the scheduler) must skip it.

### Pairing

`scripts/whatsapp-pair.js` uses the configured auth path. It shows a terminal QR, waits for the
scan, prints the paired number and the group names, then exits. Note that `scripts/` is not in the
runtime image, and the image has no shell. This is one reason copying the paired auth state may
be simpler than pairing on prod.

---

## Component 2: App Events and Scheduler

### Event bus (`src/lib/server/events.js`)

About 40 lines around `node:events`. It exists to keep the rules above true: routes and the
scheduler do not import the notification stack, and route tests assert "emitted X" instead of
mocking WhatsApp.

```js
emit(name, payload); // synchronous; each listener isolated (try/catch + .catch on returned promises)
on(name, listener); // → unsubscribe
```

The event map is declared in `src/lib/shared/domain.d.ts` (`AppEventMap`), so `emit` and `on`
are type-checked against the payloads.

| Event                 | Payload                                                                                                                              | Raised by                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `registration.opened` | `{ leagueId, date }`                                                                                                                 | scheduler                             |
| `teams.drawn`         | `{ leagueId, date, logos: 'ready' \| 'partial' \| 'disabled' }`                                                                      | `POST /api/teams`, after logos settle |
| `player.removed`      | `{ leagueId, date, playerName, wasAvailable, team: string \| null, availableCount, playerLimit, nextOnWaitingList: string \| null }` | `DELETE /api/players`, after success  |

`player.removed` describes where the player was **before** removal, and the route cannot see that
afterwards (the response carries the post-removal lists). `playerManager.removePlayer()` returns
the removed player's prior location (`available` / `waitingList`, and the team if any) alongside
the new state. That is a return value, not a side effect, so module rule 2 still holds.

The bus is in-process and does not persist. An event in flight during a restart is lost. That is
acceptable for notifications. The scheduler's own state persists (below), so time-based events
are not lost.

### Teams drawn: waiting for logos

`TeamLogoManager.generateLogosForDraw()` already returns a promise that resolves once every
team's logo has saved or failed (`Promise.allSettled`). The route currently discards it. Change
the route to keep it:

```js
const logosSettled = settings.teamLogos?.enabled
    ? createTeamLogoManager().setLeague(leagueId).generateLogosForDraw(date, result.teams) // returns outcome
    : Promise.resolve('disabled');
logosSettled.then((logos) => events.emit('teams.drawn', { leagueId, date, logos }));
```

The response still returns immediately. `generateLogosForDraw` gains a return value (`'ready'` or
`'partial'`) so the event can say whether any logo failed. Give the wait a ceiling (5 minutes) so
a hung OpenAI request cannot hold the video back for ever. Past the ceiling, emit with
`'partial'`.

### Scheduler (`src/lib/server/scheduler.js`)

Raises time-based events. v1 raises only `registration.opened`. `teamDraw.opened` and
`registration.closed` are a table entry each when needed.

- **Started from `hooks.server.js` init**, one `setInterval` per process, once a minute. Not in
  tests or `vite dev` unless explicitly enabled (`SCHEDULER_ENABLED`, default on in production).
- **Each tick**, for each league directory, it:
    1. Loads league settings. Skips the league if `registrationWindow.enabled` is false.
    2. Works out the next session date from `competitionDays`, reusing `nextCompetitionDate`
       from `newsFeed.js` (move it to `shared/helpers.js`).
    3. For each scheduled event, checks whether the trigger time has passed (reusing
       `isRegistrationOpen`, so the scheduler and the app can never disagree) and whether the day
       file has no `scheduledEvents.<event>` marker.
    4. If due: writes the marker **first** (`data.set` on the day file), then emits. Writing first
       means a crash between the two loses one notification but never sends two.
- **Catch-up window:** if the app was down at the trigger time, an event is still raised when it
  comes back, up to **2 hours** late. After that the marker is written without emitting, so an
  outage never produces a stale "registration is open!" late in the day.
- **Leagues with nothing configured cost one settings read per minute.** Fine at the current
  scale.

### Time zone (verified 2026-12-04: production runs on UTC)

The client correctly blocks signups before 07:00 SAST. But that check runs **only in the
browser**. The server's time-window checks run on the **container's** clock:
`isCompetitionEnded` (all write operations, via `validateCompetitionOperationsAllowed`),
`validateTeamDrawAllowed` (the non-admin draw gate) and the fantasy market (`fantasyManager.js`).
The scheduler will be the next.

Checked on the live container 2026-12-04: the time zone is `UTC`. `deploy.sh` and the host env
file do not set `TZ`. So today, on the server, every window is **2 hours late in SAST terms**:

- the non-admin draw gate opens at 18:00 instead of 16:00,
- the fantasy market opens 2 hours after registration does,
- the session locks at 14:00 instead of 12:00.

**Fix:** set `TZ=Africa/Johannesburg` on the container. No app configuration is added. Verified
against the pinned distroless runtime image: with `TZ` set, Node reports `Africa/Johannesburg`,
and Friday 16:00 for a Saturday session computes as `14:00Z`. A per-league time zone is not
justified until a league outside SA exists.

Re-check after deploying:

```
docker exec leagr /nodejs/bin/node -p "Intl.DateTimeFormat().resolvedOptions().timeZone + ' ' + new Date()"
```

Separately: player signup outside the registration window is **not enforced server-side**. The
API accepts it and only the UI blocks it. Out of scope here, but worth a follow-up.

---

## Component 3: Media Capture

### Why a separate container

The app runs on distroless nodejs24, as non-root, with no shell, Chromium or ffmpeg (hardened in
September). Playwright needs a full Debian userland and roughly 500 MB. Keeping it in its own
container:

- leaves the app image and its security posture unchanged,
- isolates Chromium's memory use. The Windows host also serves unrelated sites, so the capture
  container gets its own `--memory` limit,
- matches what the job actually is: a scripted stand-in for a person opening the page and
  screen-recording it.

### Shape

- `capture/` at the repo root: its own `package.json`, `Dockerfile` (official Playwright image
  pinned by digest, plus `apt-get install ffmpeg`) and a ~150-line Node HTTP server. The
  soundtrack is mounted, not built in (see [Soundtrack library](#soundtrack-library)).
- **Generic API.** It knows nothing about Leagr:

    ```
    POST /capture
    { url, kind: 'video' | 'image', viewport, localStorage?: Record<string,string>,
      extraHeaders?: Record<string,string>, doneSelector, timeoutMs, soundtrack?: boolean }
    → 200 video/mp4 | image/png   (body is the file)
    ```

    For `video`: start recording, wait for `doneSelector`, stop, then mux a random track with
    `ffmpeg -i replay.webm -i track.mp3 -c:v libx264 -c:a aac -shortest -movflags +faststart`
    (re-encoded to H.264, which WhatsApp plays inline. VP8 WebM won't).

- **One job at a time** inside the container (a simple queue). Draws are weekly, so throughput
  does not matter, and memory does.
- `src/lib/server/capture.js` is the app-side client. `recordDrawReplay(leagueId, date)` and
  `screenshotTeams(leagueId, date)` build the request: URL, the league access code in
  `localStorage[\`${leagueId}/accessCode\`]` (the same thing a user's browser holds, so the app
  needs no new auth path), and the selectors.

### Reaching the app: the public URL (decided 2026-12-04)

The capture browser opens `https://{league}.leagr.co.za/teams?date=…&capture=1`, exactly as a
player's phone would: through DNS, IIS/ARR and the normal headers. That makes it a real user, so
the app needs no exceptions:

- `X-Forwarded-Host` and `X-Forwarded-Proto` are set by ARR, so the league resolves normally.
- The `_ls` cookie is `secure`, and the page is HTTPS, so the cookie is stored.
- `Origin` matches `ALLOWED_ORIGIN`.

The internal route (`http://leagr:3000`) was rejected because it fails all three.

The URL is built by the same helper that builds the links in messages (from `APP_URL` plus the
league subdomain), so dev and prod differ only in `APP_URL`.

The one dependency is **hairpin access**: a container on the Windows host must reach the host's
own public hostname. Prove this in the Phase 0 spike. If Docker Desktop cannot hairpin, the
fallback is to point the league hostnames at the host from inside the capture container
(`--add-host pirates.leagr.co.za:host-gateway`), still going through IIS.

The app still reaches the capture service directly (`http://leagr-capture:3000` on a shared Docker
network), because that direction has none of these constraints. The capture container publishes
no port.

### Soundtrack library

Each video gets a random background track, as the manual clips do today.

- **10–15 upbeat tracks**, each at least as long as the longest replay (about 60 s), MP3.
- **Not committed to git.** The repo is public, and most "royalty-free" licences (Pixabay, Mixkit
  and similar) allow using a track in your own video but forbid redistributing the audio file on
  its own. A public repo containing the MP3s is exactly that. Committing would be safe only for
  **CC0** tracks, and limiting ourselves to CC0 shrinks the choice for no gain.
- **Mounted instead:** the tracks live on the host (`C:/leagr/music`, next to `data` and
  `logs`) and are mounted read-only into `leagr-capture` at `/music`. For dev, `capture/music/` is
  gitignored.
- **`capture/music/LICENSES.md` is committed:** one row per track with title, artist, source URL,
  licence, and the date it was downloaded. That is the record that the use is permitted, and
  it means the library can be rebuilt on a new host.
- **Sources to check, in order:** Pixabay Music, Mixkit, Free Music Archive (filter by licence
  allowing commercial use and no attribution, or CC-BY and attribute in `LICENSES.md`), YouTube
  Audio Library. Check each track's licence text at download time, because licences change.
- If the directory is empty or missing, the video is sent **without** audio and a warning is
  logged. Music never blocks the send.

### App-side changes

- `/teams` gains a **capture mode** (`?capture=1`): auto-plays the existing draw replay at a fixed
  pace, hides interactive chrome, and sets `data-capture-done` on `<body>` when the animation
  ends. For the screenshot, it is set once every logo `<img>` has loaded. This reuses the real
  page, so the clip looks like the ones made by hand today.
- No other route changes.

### Output limits

WhatsApp re-encodes, and caps video at about 16 MB on most clients. Record at 720p and keep the
replay under about 60 s. Recordings run well under the cap.

---

## Orchestrator: `notifications.js`

Subscribes at startup (from `hooks.server.js` init, after `whatsapp.init()`):

| Event                 | Guard                                                                       | Action                                                                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `registration.opened` | league `whatsapp.enabled` + `notifications.registrationOpen`                | text with `https://{league}.leagr.co.za/players?date=…`                                                                                                                  |
| `teams.drawn`         | `notifications.drawReplay`, **no `notificationsSent.drawMedia` marker yet** | Write the marker, then `capture.recordDrawReplay` → send video; `capture.screenshotTeams` → send image. Each half independent: a failed video still sends the screenshot |
| `player.removed`      | `notifications.playerRemoved`, `wasAvailable` or `team`, session not ended  | text: see [Player removed](#player-removed-decided-2026-12-04)                                                                                                           |

All failures are logged with `leagueId`, `date` and the event, and never retried automatically
in v1. The admin can always post by hand, which is today's workflow.

### First draw only (decided 2026-12-04)

The group's workflow is **one draw, then manual team management**. Only the first draw of a
session produces media.

- The day file gets `notificationsSent: { drawMedia: <ISO timestamp> }`.
- The subscriber writes the marker **before** capturing, for the same reason as the scheduler: a
  failure loses one send but can never send twice. If the first attempt fails, the admin posts by
  hand.
- A later `teams.drawn` for the same session (regeneration, if a league enables
  `canRegenerateTeams`) finds the marker and does nothing.
- Manual moves after the draw emit nothing.
- To force a resend while testing, delete the marker from the day file.

### Player removed (decided 2026-12-04)

Notify only when the removed player was taking up a place:

| Player was…                 | Message                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| On a team (teams drawn)     | Which team they left, plus the top of the waiting list (if any)                          |
| On the active list, no team | How many active players remain (of the limit), plus the top of the waiting list (if any) |
| On the waiting list only    | No notification                                                                          |

"On a team" takes precedence, because a team player is also on the active list. Self-removals and
admin removals are treated the same: either way a place is free.

Scope is `DELETE /api/players` (the player is removed from the session). Moving a player from a
team to the waiting list during manual team management also frees a team place, but it is an
admin action as part of rebalancing, not a dropout, so it emits nothing in v1.

### League settings (`info.json`)

```json
{
    "whatsapp": {
        "enabled": true,
        "groupName": "Saturday 5s ⚽",
        "notifications": {
            "registrationOpen": true,
            "drawReplay": true,
            "playerRemoved": true
        }
    }
}
```

`whatsapp` is a nested block, and the league-settings merge is shallow (see the comment on
`gameDurationMinutes` in `defaults.js`). Resolve it with a deep-merge helper, as is done for
`fantasy`. The settings page validates the group name on blur and on save via
`POST /api/whatsapp/validate-group` (admin), and shows `GET /api/whatsapp/status`, with a distinct
`logged-out` warning.

### Message formats

```
📋 *Registration is open for Saturday, 6 December*
https://pirates.leagr.co.za/players?date=2026-12-06

⚠️ *Sipho has dropped out of Team Blue for Saturday, 6 December*
Next on the waiting list: Thabo
https://pirates.leagr.co.za/players?date=2026-12-06

⚠️ *Sipho has dropped out for Saturday, 6 December*
22 of 24 places taken. Nobody on the waiting list.
https://pirates.leagr.co.za/players?date=2026-12-06

🎲 *The draw for Saturday, 6 December is done!*        ← video caption
```

---

## Implementation Plan

Each component is built and tested on its own, then wired together. Order is chosen so the
riskiest unknowns are found first.

### Phase 0: Spikes and checks (no app code)

- [x] Verify the container time zone: UTC (2026-12-04).
- [x] `APP_TZ` added to `deploy.env.example`, forwarded as `TZ` by `deploy.sh`, documented in the
      README (2026-12-04).
- [ ] Add `APP_TZ="Africa/Johannesburg"` to the real `deploy.env`, deploy, and re-check.
- [ ] Baileys smoke test in the **production image**: `baileys@7.0.1` + `whatsapp-rust-bridge`
      load under distroless, and a socket can be constructed.
- [ ] Pair the Leagr Announcements number in dev, then send text, image and video to a private test
      group from a throwaway script.
- [ ] Capture spike on the production host: a throwaway Playwright container opens
      `https://pirates.leagr.co.za/teams?date=…` (hairpin check) and records it.

### Phase 1: Events and scheduler

- [ ] `events.js` + `AppEventMap` in `domain.d.ts`. Tests: listener isolation (sync throw, async
      rejection), unsubscribe.
- [ ] `scheduler.js` with an injectable clock. Tests: due/not-due, marker written before emit, no
      double fire across ticks or restarts, 2-hour catch-up then silent, disabled window, skips
      `whatsapp-auth` dir.
- [ ] `removePlayer()` returns the prior location. Emit `player.removed` from `DELETE /api/players`, and `teams.drawn` from `POST /api/teams`
      after logos settle (with ceiling). Route tests assert the emit, and no emit on failure paths.
- [ ] Until components 2 and 3 exist, a logging subscriber makes the events visible in `app.log`.

### Phase 2: WhatsApp sender

- [ ] `whatsapp.js` per the interface above. Unit-test reconnect/status logic against a fake socket.
- [ ] `scripts/whatsapp-pair.js`, `.gitignore` the auth dir, reserved league name, env vars.
- [ ] `GET /api/whatsapp/status`, `POST /api/whatsapp/validate-group`.

### Phase 3: Orchestrator and settings (text notifications go live)

- [ ] `notifications.js` with `whatsapp.js` and `capture.js` mocked. Tests per event: guards,
      formatting, dev-destination redirect.
- [ ] Settings UI section + validation in `#lib/shared/validation.js` + settings cache invalidation.

### Phase 4: Media capture (draw media goes live)

- [ ] `capture/` service + Dockerfile.
- [ ] Soundtrack: source 10–15 tracks, fill in `capture/music/LICENSES.md`, copy them to
      `C:/leagr/music` on the host.
- [ ] `/teams?capture=1` mode with `data-capture-done`.
- [ ] `capture.js` client, then the `teams.drawn` subscriber with the first-draw marker.
- [ ] `deploy.sh`: create the Docker network (idempotent), build/run/roll back `leagr-capture`
      alongside `leagr`, with a memory limit and the read-only music mount. Verify inside the deployed containers, not just with
      `npm test`.

### Phase 5: Docs

- [ ] `CLAUDE.md`: module rules above, env vars, `capture/` directory.
- [ ] `tasks/<timestamp>-whatsapp-notifications-implementation.md`.

---

## Consequences

**Positive**

- Three components that are useful and testable alone. The scheduler and events have value
  before WhatsApp exists (for example automatic draws later), and capture is reusable for other
  shareable media (year recap, standings).
- The app image and its hardening are unchanged.
- Replaces three manual weekly tasks, and players see results in the group they already use.

**Negative / risks**

- Baileys is unofficial. WhatsApp ToS prohibits it. Mitigated by a dedicated number that only posts
  to groups it was added to.
- A second container to build, deploy and roll back on a shared Windows host.
- In-process events are lost on restart (accepted). Scheduler markers make time-based events
  survive restarts.
- Session invalidation needs a person to re-pair. It is surfaced as `logged-out`, not silent.
- Group rename after configuration breaks sends until the name is re-saved (logged).

---

## Alternatives Considered

- **Meta Cloud API (official).** Groups API requires an Official Business Account and caps groups
  at 8 participants. Ruled out for 24-player groups.
- **Telegram.** Users are committed to WhatsApp.
- **Playwright in the app image.** Undoes the distroless/nonroot hardening and adds about 500 MB
  and Chromium's memory use to the app process.
- **External scheduler** (Windows Task Scheduler calling an endpoint). Adds config outside the repo
  on a host that is already hard to reason about. Trigger times already live in league settings.
- **Direct calls instead of an event bus.** Workable with three producers. Rejected because it
  makes routes import the notification stack and route tests mock WhatsApp. The bus is about 40
  lines.
- **File-watcher for logo readiness.** Unnecessary, because the promise already exists.

---

## Open Questions

1. **Prod pairing:** re-pair on prod (needs a way to show the QR from a shell-less container), or
   copy the dev auth state over, which needs a `chown` to 65532. Decide at ship time. The one SIM
   is used in dev until then.

### Resolved

- **How capture reaches the app:** through the public URL. See
  [Reaching the app](#reaching-the-app-the-public-url-decided-2026-12-04).
- **Player removed:** see [Player removed](#player-removed-decided-2026-12-04).
- **Regenerated teams:** first draw only. See [First draw only](#first-draw-only-decided-2026-12-04).
- **Time zone:** `APP_TZ` in `deploy.env`. See [Time zone](#time-zone-verified-2026-12-04-production-runs-on-utc).
