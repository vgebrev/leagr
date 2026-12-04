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
- Game scheduling and the **fixtures screenshot** (rounds 1–3 for all teams), which the admin
  currently posts after scheduling. It is the natural next step: a `games.scheduled` event plus
  one more capture target, with no new infrastructure.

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

### Interface (as built, 2026-12-04)

```js
send(groupName, message);
// message: { text, preview?: { url, title, description, image? } }
//        | { image, caption? } | { video, caption? }
// → { ok: true } | { ok: false, reason: 'disabled' | 'not-connected' | 'group-not-found'
//                                       | 'group-ambiguous' | 'send-failed' }
getStatus(); // → { status, account }: status is 'disabled' | 'connecting' | 'connected'
//                | 'unpaired' | 'logged-out' | 'replaced'; account is the paired number
checkTarget(groupName); // 'valid' | 'not-found' | 'ambiguous' | 'not-connected' | 'disabled'
listTargets(); // group display names (sorted), or null when not connected
```

`createWhatsAppClient()` builds a client. `startWhatsApp()`, `stopWhatsApp()` and `getWhatsApp()`
manage the process-wide one, and `getWhatsApp()` returns a disabled stand-in when WhatsApp is off.

- **One session per deployment.** The paired number is a member of each league's group. Groups
  are resolved by name to JID from an in-memory map, read on connect. A name that isn't found
  causes one re-read, so a group the number joins after connecting works without a restart.
- **The server never shows a QR.** If WhatsApp asks for one, the session is unpaired: the status
  becomes `unpaired`, an error is logged, and the connection stops instead of looping new QR codes.
  Pairing is done by `npm run whatsapp:pair`.
- **Terminal disconnects stop reconnecting:** `401 loggedOut` → `logged-out`, and
  `440 connectionReplaced` → `replaced`. The second is two clients on one session, e.g. dev and
  prod at once, and reconnecting would make them evict each other forever. `515 restartRequired`
  (normal right after pairing) reconnects immediately. Anything else reconnects with exponential
  backoff (2 s doubling to 5 min, reset once connected). A failure to connect at all also backs
  off.
- **Sends are serialised** with a 2 s gap, so a burst does not look like spam.
- **Sent messages are kept (the last 200) for Baileys' `getMessage`.** A group member whose device
  could not decrypt a message asks for a resend. Without the original it cannot be resent, and that
  member sees "Waiting for this message".
- **History sync stays at Baileys' default.** Disabling it entirely makes Baileys warn that it
  starves itself of LID mappings and becomes unstable (seen in the first real run).
  `syncFullHistory: false` only skips requesting the full archive.
- Baileys is loaded with a dynamic `import()`, so it costs nothing when WhatsApp is off. Its logger
  is bridged to ours at warn and error only.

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

`whatsapp-auth` sits next to the league directories under `DATA_DIR`, so it is in
`reservedLeagueNames.js` (done 2026-12-04). No league can claim that subdomain, and a request
for `whatsapp-auth.<domain>` does not resolve to it as a league. Anything that enumerates leagues
from `DATA_DIR` (the scheduler) must skip it.

### Pairing

`npm run whatsapp:pair` (`scripts/whatsapp-pair.mjs`) uses the adapter itself in pairing mode
(`onQr`), so it does not break the "only `whatsapp.js` imports Baileys" rule. It shows a terminal
QR, waits for the scan, prints the paired number and the group names, then exits. If the number
is already paired, it just connects and lists the groups, which makes it a quick health check too.
`scripts/` is not in the runtime image, and the image has no shell. This is one reason copying the
paired auth state may be simpler than pairing on prod.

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

- **Started from the `init` hook in `hooks.server.js`** via `backgroundServices.js` (which also
  attaches the event-logging subscriber). One `setInterval` per process, once a minute, plus an
  immediate tick at start for catch-up. The timer is `unref`'d, and nothing starts while
  `building`. `SCHEDULER_ENABLED=true|false` overrides the default, which is on in production
  and off under the dev server. Restarting is idempotent, so a dev hook reload never leaves two
  schedulers running.
- **Each tick**, for each league (a directory with an `info.json` whose name passes
  `isValidSubdomain`, which excludes `whatsapp-auth`):
    1. Loads league settings from `info.json` (`getEffectiveLeagueSettings`; the window and
       competition days are league-only). Skips the league if `registrationWindow.enabled` is
       false.
    2. Considers each date from 7 days back to 14 ahead that falls on a competition day. This is
       simpler than `nextCompetitionDate`, which skips _played_ dates and so needs player history.
    3. For each, works out the moment registration opens with `registrationOpensAt()` (new in
       `shared/helpers.js`; `isRegistrationOpen()` now uses it too, so the scheduler and the app
       share one definition of "open").
    4. **Due** means that moment has passed by no more than `CATCH_UP_MS` (2 hours) and there is
       no marker yet. If due, it writes the marker **first**, then emits. A crash between the two
       loses one notification but never sends two. If the marker can't be written, it doesn't emit.
- **Catch-up window:** an outage across the trigger time is recovered, up to 2 hours late.
  After that the moment is simply outside the window, so it is never announced, and no "silent
  marker" is needed.
- **State lives in `data/{leagueId}/scheduler.json`, not the day file** (changed 2026-12-04).
  The scheduler runs before anyone has registered. Writing a marker into the session's day file
  would create a `YYYY-MM-DD.json` that rankings, the year recap and the news feed then scan as a
  session. The file maps event → session date → ISO timestamp. It is written via temp file +
  rename, and markers older than 60 days are pruned on each write.
- **Leagues with nothing due cost one `info.json` read per minute.** Fine at the current scale.
- Verified 2026-12-04 against the production build. A scratch league whose window had opened 5
  minutes earlier was announced at startup (`lateBySeconds: 351`), and a restart did not announce
  it again.

### Time zone (verified 2026-12-04: production runs on UTC; fixed in 2.31.2)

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

- `capture/` at the repo root: its own `package.json`, `Dockerfile` and a ~150-line Node HTTP
  server. The soundtrack is mounted, not built in (see [Soundtrack library](#soundtrack-library)).
- **Image: not the official Playwright image.** That is 3.65 GB, with every browser. Build on the
  same pinned `node:24-bookworm-slim` as the app's `prod-deps` stage, add `playwright-core`
  (exact pin), `npx playwright install --with-deps --only-shell chromium` (headless shell only),
  and `ffmpeg`. Measured in the spike: **1.54 GB, 404 MB gzipped**. Headless shell records video
  fine.
- **Generic API.** It knows nothing about Leagr:

    ```
    POST /capture
    { url, kind: 'video' | 'image', viewport, doneSelector, timeoutMs, soundtrack?: boolean }
    → 200 video/mp4 | image/png   (body is the file)
    ```

    For `video`: start recording, wait for `doneSelector`, stop, then mux a random track with
    `ffmpeg -i replay.webm -i track.mp3 -c:v libx264 -c:a aac -shortest -movflags +faststart`
    (re-encoded to H.264, which WhatsApp plays inline. VP8 WebM won't).

- **One job at a time** inside the container (a simple queue). Draws are weekly, so throughput
  does not matter, and memory does.
- `src/lib/server/capture.js` is the app-side client. `recordDrawReplay(leagueId, date)` and
  `screenshotTeams(leagueId, date)` build the request: the URL and the selectors. The URL comes
  from the same link builder as the messages, so it carries `&code=`. `+layout.js` stores the code
  and the browser is logged in, exactly as when a player opens a shared link. The app needs no new
  auth path, and the capture service needs no Leagr-specific options (the spike confirmed this).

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

The one dependency was **hairpin access**: a container on the Windows host reaching the host's
own public hostname. **Proven 2026-12-04:** a container on the production host resolved
`pirates.leagr.co.za` to the public IP, and came back in through IIS/ARR with a 200. The league
resolved, `?code=` logged it in, the `secure` `_ls` cookie was stored, and no request failed. No
`--add-host` fallback is needed.

The app still reaches the capture service directly (`http://leagr-capture:3000` on a shared Docker
network), because that direction has none of these constraints. The capture container publishes
no port.

### Soundtrack library

Each video gets a random background track, as the manual clips do today.

- **10–15 upbeat tracks**, each at least as long as the longest replay (about 60 s), MP3.
- **Never committed to git.** The repo is public, and the chosen library's licence (Mixkit Stock
  Music Free License) permits use in videos but **not distribution** of the audio. A public repo
  containing the MP3s would be distribution.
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
  ends. For the screenshot, it is set once every team's logo has loaded. **Logos are CSS
  background watermarks, not `<img>` elements** (the spike found zero `<img>` tags on `/teams`),
  so capture mode must preload each logo URL itself (`new Image()`, await `decode()`) before
  setting the flag. Waiting for network idle is not enough. This reuses the real
  page, so the clip looks like the ones made by hand today.
- No other route changes.

### As built (2026-12-04)

Decisions made while building Phase 4, which supersede the sketches above where they differ:

- **Dark mode, 2x, cropped** (requested 2026-12-04). The capture browser asks for a dark colour
  scheme, so the app's "system" theme renders dark with no app change. The video is cropped to the
  replay (title, controls and the modal's close button are hidden in capture mode), and the teams
  screenshot to the teams grid, from below "Show ELO" to above the bottom navbar. Both crop to the
  element marked `data-capture-clip`. Screenshots and video are rendered at 2x through Chromium's
  own `--force-device-scale-factor`. Playwright's `recordVideo`, and its scale emulation with
  the DevTools screencast, both deliver frames at CSS-pixel size only.
- **The video is rendered frame by frame, not recorded in real time.** The container has no GPU.
  Chromium's software rendering could not animate the replay at full speed (measured about 29 fps
  with stalls at 2x under the 1.5-CPU limit, and visibly choppy even at 1.5x). GPU passthrough on
  Docker Desktop for Windows is CUDA-only. Two lower-level attempts failed: Chromium's begin-frame
  control (animations advanced in jumps, confetti disappeared) and DevTools virtual time (stalled
  after 37 frames). What works is freezing **page** time and stepping it one frame at a time:
    - Playwright's clock drives timers, `requestAnimationFrame`, `Date` and `performance.now`.
    - Every Web Animation (CSS transitions and animations, and Svelte transitions) is paused when
      first seen and set to the fake clock's time each frame. One that has run its course is
      finished, so its `finish` event fires; Svelte removes outro'd elements on it.
    - Each step is screenshotted, then the frames are encoded at 30 fps.
    - The confetti runs on the main thread in capture mode (`useWorker: false`), because the clock
      cannot reach a worker.

    A 42 s replay renders in about 140 s, using about 105 MB, under production's limits. The user
    judged it much smoother, if still not ideal.

- **Page protocol:** `/teams?capture=replay|teams`.
    - The page preloads every logo URL the replay and the tables use, then sets
      `<html data-capture="ready">`, or `"unavailable"` if there is nothing to capture.
    - For video, the service dispatches `capture:start` and the page calls `DrawReplay.play()`.
      `onfinish` sets `data-capture="done"`.
    - Helpers are in `src/lib/client/capture.js`.
- **Service API:**
    - `POST /capture` takes `{url, kind, clipSelector?, viewport?, scale?, colorScheme?,
timeoutMs?, soundtrack?, track?}`. URLs are limited to `CAPTURE_ALLOWED_HOSTS` and their
      subdomains, so the service is not an open fetch proxy. Codes are redacted in its logs.
    - `GET /tracks` lists the library, and `GET /health` reports status.
    - Jobs run one at a time, with at most 4 queued. The image runs as the base image's `node`
      user.
    - `playwright-core` is pinned to **1.65.1**. 1.65.2 was inside the 5-day `min-release-age`.
- **Soundtrack rotation** (requested 2026-12-04). It is the same idea as the noun pool: a
  per-league shuffled list in `data/{leagueId}/soundtrack-pool.json`, played in order.
    - It reshuffles when used up, without repeating the last track across the boundary.
    - A changed library starts a fresh shuffle.
    - The app keeps the pool because the capture container is stateless and replaced on deploy.
      It fetches `GET /tracks` and passes the chosen `track`, which the service accepts only as a
      bare `*.mp3` name in the library. Otherwise the service picks at random.
- **First-draw marker:** `data.setIfAbsent()` is a new atomic set-if-absent under the day file's
  mutex, so of two racing draws exactly one claims `notificationsSent.drawMedia`. The marker is
  only claimed when the league has draw media on **and** `CAPTURE_URL` is set, so a missing
  capture service never uses up the send.
- **Captions:** the video says "🎲 _The draw for Saturday 5 December is done!_" and the image
  says "⚽ _Teams for Saturday 5 December_". Neither has a link.
- **Known cosmetic points**, left for after the first real run:
    - The clip opens on about 1 s of empty board, before the logos fly in, so a first-frame
      thumbnail would be blank.
    - The "⋮" player-menu buttons appear in the teams screenshot, as they do on the page.

### Output limits

WhatsApp re-encodes, and caps video at about 16 MB on most clients. Record at 720p and keep the
replay under about 60 s. Recordings run well under the cap.

---

## Orchestrator: `notifications.js`

Subscribes at startup (from `hooks.server.js` init, after `whatsapp.init()`):

| Event                 | Guard                                                                       | Action                                                                                                                                |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `registration.opened` | league `whatsapp.enabled` + `notifications.registrationOpen`                | text with `https://{league}.leagr.co.za/players?date=…`                                                                               |
| `teams.drawn`         | `notifications.drawReplay`, **no `notificationsSent.drawMedia` marker yet** | Write the marker, then video, then teams screenshot 60–90 s later. See [Draw media sequence](#draw-media-sequence-decided-2026-12-04) |
| `player.removed`      | `notifications.playerRemoved`, `wasAvailable` or `team`, session not ended  | text: see [Player removed](#player-removed-decided-2026-12-04)                                                                        |

All failures are logged with `leagueId`, `date` and the event, and never retried automatically
in v1. The admin can always post by hand, which is today's workflow.

### Draw media sequence (decided 2026-12-04)

This mirrors the manual workflow. The replay clip goes first, then a static image of the teams
about a minute later, so the clip is watched before the answer is given away.

1. `teams.drawn` arrives (logos settled) and the first-draw marker is written.
2. Capture the replay video, then the teams screenshot. They are captured back to back because the
   capture container runs one job at a time, and the screenshot must exist before step 4.
3. Send the video.
4. Wait a **random 60–90 s** from the moment the video send completes, then send the screenshot.
   The randomness is cosmetic: it reads as a person posting, not a bot.

Failure handling:

- If the video capture or send fails, the screenshot is still sent at the same point in the
  sequence (60–90 s after the video would have gone). It is not sent immediately.
- If the screenshot capture fails, the video is unaffected.
- The wait is an in-process `setTimeout`. A restart during the gap loses the screenshot (the
  marker prevents a resend). This is logged, and accepted for a one-minute window once a week.

The screenshot is the `/teams` page in capture mode, once every logo has loaded, at a
portrait phone viewport so it reads well in the chat.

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
https://pirates.leagr.co.za/players?date=2026-12-06&code=XXXX-XXXX-XXXX

⚠️ *Sipho has dropped out of Team Blue for Saturday, 6 December*
Next on the waiting list: Thabo
https://pirates.leagr.co.za/players?date=2026-12-06&code=XXXX-XXXX-XXXX

⚠️ *Sipho has dropped out for Saturday, 6 December*
22 of 24 places taken. Nobody on the waiting list.
https://pirates.leagr.co.za/players?date=2026-12-06&code=XXXX-XXXX-XXXX

🎲 *The draw for Saturday, 6 December is done!*        ← video caption
```

**Links carry the access code** (`&code=…`), like the app's own Share button (`NavMenu.svelte`).
Anyone given a league link is presumed to be in the league, and `+layout.js` stores the code and
strips it from the address bar. The group is the league, so this exposes nothing the manual share
doesn't already. After an access-code reset, older messages' links fall back to the login page,
as shared links already do. Build links with one helper (base from `APP_URL` + league subdomain +
path + `date` + `code`) that both the messages and capture use.

**Link previews: built by us, never fetched (decided 2026-12-04).** Baileys builds a preview
automatically only if the optional peer `link-preview-js` is installed. Otherwise it sends the bare
link, which is what happened in the first spike send. Installing it was tried, and rejected:

- `link-preview-js@3.x`, the range Baileys accepts, has two open high-severity SSRF advisories
  (IPv6/loopback, and a DNS-rebinding bypass of the earlier fix), with no fixed 3.x release.
- Baileys previews the **first URL in the message text**, and player names are free text
  (blocklist-filtered, up to 100 characters). A "player removed" message for a player named
  `http://127.0.0.1:3000/...` would make the server fetch that address and post the result into
  the group.

So the adapter **always** passes `linkPreview` to Baileys. That is either the preview the caller
supplies (`{ url, title, description, image? }`), or `null`, which disables Baileys' own
generation. Baileys therefore never fetches anything, even if `link-preview-js` reappears
transitively. The orchestrator (Phase 3) fills the preview from the same `pageMeta` the page
renders for crawlers, plus `static/og-image.png`, so it matches what WhatsApp's own scraper shows
for a pasted link. There is no network fetch, and no hairpin dependency.

The image is uploaded as a high-quality link thumbnail (`prepareWAMessageMedia`,
`mediaTypeOverride: 'thumbnail-link'`) for a large preview card. If that upload fails, the
preview is sent without an image. Small (192 px inline) and large variants were both sent to the
dev group on 2026-12-04, and **the large one was chosen**. It is the adapter's default.

---

## Implementation Plan

Each component is built and tested on its own, then wired together. Order is chosen so the
riskiest unknowns are found first.

### Phase 0: Spikes and checks (no app code)

- [x] Verify the container time zone: UTC (2026-12-04).
- [x] `APP_TZ` added to `deploy.env.example`, forwarded as `TZ` by `deploy.sh`, documented in the
      README (2026-12-04).
- [x] `APP_TZ` set in `deploy.env` and deployed in 2.31.2. The container reports
      `Africa/Johannesburg` (2026-12-04).
- [x] Baileys smoke test in the **production image** (2026-12-04). `baileys@7.0.1` installed with
      `npm ci --omit=dev --ignore-scripts` on the `prod-deps` base, run on the pinned distroless
      runtime with production's flags (`--read-only`, `--cap-drop=ALL`, 1 GB). It fetched the WA
      Web version at runtime (`2.3000.1056491763`) and reached a pairing QR. `whatsapp-rust-bridge`
      ships as **WASM**, not a native addon, so it has no libc constraint. Its only install-time
      scripts (Baileys' engine check, protobufjs' notice) are safe to skip.
- [x] "Leagr Announcer" paired in dev by QR (auth in `data/whatsapp-auth/`, already covered by the
      `/data/` gitignore). Text, image and an H.264/AAC MP4 were sent to the "Leagr Development"
      group from a throwaway script (2026-12-04). The 515 restart-required close right after the
      scan is normal and must be handled by reconnecting.
- [x] Capture spike on the production host (2026-12-04). It loaded the slim capture image,
      opened `https://pirates.leagr.co.za/teams?date=2026-11-14&code=…`, took a screenshot and
      recorded WebM. Hairpin, login via `?code=` and the secure cookie all work (see
      [Reaching the app](#reaching-the-app-the-public-url-decided-2026-12-04)). Findings:
    - **`docker pull` fails over SSH** on the host. Docker Desktop's Windows credential helper
      errors with "A specified logon session does not exist", even for public images. Ship the
      capture image the way `deploy.sh` ships the app (`docker save` → `docker load`). Streamed
      gzipped, the 404 MB took 33 s.
    - The image changes rarely, so `deploy.sh` should only ship it when `capture/` changes (tag it
      with a content hash), not on every app deploy.
    - Logos are CSS backgrounds, not `<img>`, so capture mode must preload them (see
      [App-side changes](#app-side-changes)).
    - The spike image was removed from the host afterwards.

### Phase 1: Events and scheduler

Done 2026-12-04.

- [x] `events.js` (`createEventBus`, `appEvents`, `APP_EVENT_NAMES`) + `AppEventMap` and
      `PlayerLocation` in `domain.d.ts`. Tests: delivery, unsubscribe (including mid-emit), sync
      throw and async rejection isolated and logged, `emit` synchronous.
- [x] `scheduler.js` with an injectable clock and data root. Tests: due/not-due, marker written
      before emit, no double fire across ticks or restarts, catch-up inside and outside 2 hours,
      disabled window, per-league settings, several leagues, non-league directories skipped,
      unwritable marker means no emit, a broken league does not stop the others, pruning, and
      start/stop. Passes under `TZ=UTC` and `TZ=Africa/Johannesburg`.
- [x] `removePlayer()` returns `previous` (the prior `PlayerLocation`, read inside the
      transaction). `DELETE /api/players` emits `player.removed`, using the day-level player
      limit when set. `previous` is not leaked into the response.
- [x] `generateLogosForDraw()` resolves `'ready' | 'partial' | 'disabled'`. `POST /api/teams`
      keeps that promise and emits `teams.drawn` once it settles, capped by
      `LOGO_WAIT_CEILING_MS` (5 min, exported from `teamLogoManager.js`, because SvelteKit rejects
      non-handler exports from `+server.js`) via the new `settleWithin()` helper. A rejected logo
      run counts as `'partial'`. The response never waits. New route test
      `test/routes/api/teams/post.test.js`.
- [x] Logging subscriber in `backgroundServices.js`: every event is logged as `[events] <name>`.

### Phase 2: WhatsApp sender

Done 2026-12-04.

- [x] `whatsapp.js` per the [interface](#interface-as-built-2026-12-04). 25 tests against a fake
      connection: status transitions, unpaired/QR handling, 401/440 stop, 515 immediate reconnect,
      backoff growth and reset, connect failures, stop, send mapping, previews (and preview image
      failure), group resolution (unknown, joined later, ambiguous), send failure, dev redirect,
      serialised sends with gap, retry cache, `listTargets`, `checkTarget`.
- [x] `baileys@7.0.1` exact (installed with `--min-release-age=0` after reviewing the one commit
      since 7.0.0). `qrcode-terminal@0.12.0` is a dev dependency, used by the pairing script only.
      `link-preview-js` is deliberately **not** installed (see Link previews). Production
      `npm audit`: 0 vulnerabilities.
- [x] Reserved league name `whatsapp-auth`. The auth dir is already gitignored via `/data/`.
- [x] `npm run whatsapp:pair`. Verified against the dev pairing: connects, lists "Leagr
      Development".
- [x] `WHATSAPP_ENABLED`, `WHATSAPP_AUTH_PATH`, `WHATSAPP_DEV_DESTINATION`: read in the `init`
      hook and started via `backgroundServices.js`. Documented in `deploy.env.example`, README and
      CLAUDE.md, and forwarded by `deploy.sh`, which warns when the dev destination is set.
- [x] `GET /api/whatsapp/status`, `POST /api/whatsapp/validate-group` (admin only, 13 tests).
- [x] Verified end to end through the real adapter: preview text and image to "Leagr
      Development", unknown group reported as `group-not-found`. The **production image** (current
      Dockerfile, unchanged), run with the deploy hardening flags and `WHATSAPP_ENABLED=true`,
      connected alongside the scheduler.

### Phase 3: Orchestrator and settings (text notifications go live)

Done 2026-12-04 for registration-open and player-removed. The `teams.drawn` handler arrives
with capture in Phase 4.

- [x] `notifications.js` subscribes to `registration.opened` and `player.removed`, and is
      registered only when WhatsApp is enabled. 20 tests against a fake client and league
      loader.
- [x] Guards: league missing, WhatsApp off, no group, toggle off, `APP_URL` unset, a
      waiting-list player (no place freed), and a session that has already ended (an admin
      tidying up is not a dropout).
- [x] Wording: dates come from the date string's parts, team keys are title-cased, and WhatsApp
      formatting characters are stripped from player names.
- [x] Registration-open carries a link (`https://<league>.<host>/players?date=…&code=…`) with a
      preview from `pageMeta('/players')` plus `og-image.png` (`build/client/` in the image,
      `static/` in dev; no image if neither is found). The dropout announcement is **plain text,
      with no link or preview** (decided 2026-12-04).
- [x] Failures are logged and never thrown into the bus. The dev-destination redirect stays in
      the adapter.
- [x] `settings.whatsapp` holds `enabled`, `groupName` and the three `notifications` toggles
      (shape under [League settings](#league-settings-infojson)). League-only, with defaults
      that merge deeply
      (`getEffectiveWhatsAppSettings`). The settings POST validates and normalises it with
      `validateWhatsAppSettings`: known keys only, a trimmed name of at most 100 characters,
      required when enabled. The existing save path invalidates the cache.
- [x] Settings UI, `WhatsAppSettings.svelte` (11 tests): a group name field with a Check button
      (`validate-group`); "Announce in the group", disabled until a name is entered and switched
      off if the name is blanked; per-event toggles. The draw toggle is stored now and takes
      effect in Phase 4.
- [x] Verified live (2026-12-04): registration-open and both player-removed variants sent to
      "Leagr Development" through the real adapter.

### Phase 4: Media capture (draw media goes live)

Built and verified locally 2026-12-04. Production deployment is still to do.

- [x] `capture/` service + Dockerfile (1.54 GB image). Pure helpers are tested from
      `test/capture/` (39 tests). Verified under production's flags (`--read-only`,
      `--cap-drop=ALL`, `no-new-privileges`, 1 GB, 1.5 CPUs).
- [x] Soundtrack sourced (2026-12-04): 22 Mixkit tracks, MP3 256 kbps stereo, 90–141 s each, no
      duplicates (checked by decoded-audio checksum). Recorded in `capture/music/LICENSES.md`.
      Audio is gitignored, kept locally in `scratchpad/music/`. The Mixkit licence permits use in
      social media posts (our case), podcasts, ads, educational content and YouTube videos, and
      **does not permit distribution** (confirmed 2026-12-04). The audio must never be committed
      or published, and it reaches production only as a host mount.
- [x] Soundtrack rotation per league (`soundtrackPool.js`, 8 tests).
- [ ] Copy the tracks to `C:/leagr/music` on the host.
- [x] `/teams?capture=replay|teams` mode (`#lib/client/capture.js`, 10 tests; `DrawReplay`
      `capture`/`onfinish`/`play()`, 3 tests).
- [x] `capture.js` client (6 tests) and the `teams.drawn` subscriber with the first-draw marker
      (`data.setIfAbsent`, 5 tests): video, then the image 60–90 s later; the image still at the
      same point when the video fails; nothing on a second draw; no claim without
      `CAPTURE_URL`.
- [x] Verified end to end: real capture container → real adapter → "Leagr Development". Video
      sent at 49 s, random gap 66.6 s, image at 116.5 s.
- [x] `deploy.sh`, behind `CAPTURE_ENABLED` with `REMOTE_MUSIC_DIR`:
    - The image is tagged with a content hash of `capture/`, and shipped (`docker save | gzip |
ssh docker load`) only when that changes.
    - It creates the `leagr-net` network if missing, and runs `leagr-capture` hardened, with no
      published port, the read-only music mount, and `CAPTURE_ALLOWED_HOSTS` taken from
      `APP_URL`.
    - It health-checks from inside the app container.
    - A capture failure never fails the deploy: the app starts without `CAPTURE_URL`.
- [ ] Run the new `deploy.sh` steps against production. Confirm hairpin access from `leagr-net`
      (the spike proved it on the default bridge), then capture a real draw.

### Phase 5: Docs

- [x] `CLAUDE.md`: env vars (`CAPTURE_URL`), the `capture/` directory, `soundtrack-pool.json`.
      README: `CAPTURE_URL`, `CAPTURE_ENABLED`/`REMOTE_MUSIC_DIR`. Module rules still to add.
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
- **Time zone:** `APP_TZ` in `deploy.env`. See [Time zone](#time-zone-verified-2026-12-04-production-runs-on-utc-fixed-in-2312).
