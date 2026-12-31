# openGym on Glyphix OS

Status: installed on the real watch. `watch-glyphix/` contains the app shell, protocol core, relay,
storage adapters and first workout UI. The app starts on an OPPO Watch S and shows its expected
unpaired state. Network pairing still needs a reachable openGym server and a live pairing code.

## 0. Implemented in this checkout

The first implementation now contains:

- a Glyphix app manifest, icon, app lifecycle and Settings route;
- Node-tested snapshot parsing, pending ticks, set ids, finish, discard, rest values and summaries;
- a persistent state/outbox store that saves an event before showing the set complete;
- pairing and mailbox relay adapters for `@system.fetch`;
- built-in server and pairing-code keyboards that do not rely on an app-provided IME page;
- home, workout, rest, finish, summary and Settings screens;
- a small server correction so a `rest` event is accepted by the existing mailbox;
- successful compilation for the 360, 368, 390, 410 and 466 pixel device profiles installed with
  the pinned Glyphix toolchain.
- successful installation on an OPPO Watch S (`OWW262`) through the Glyphix assistant
  (`com.glyphix.assistant`); the watch reports Nucleus `0.7.0-44` and runtime `0.7.0-68`;
- the app starts and displays `Not paired` / `No plan today` until a server snapshot is paired.

The remaining hard gates are a real server pairing, MAS network path, screen-off scheduling,
vibration and interaction testing with a real openGym profile.

The implementation agent should read this document together with
[WATCH_SYNC.md](WATCH_SYNC.md) and [ZEPP_OS.md](ZEPP_OS.md) before starting.

## 1. Goal and decision

The goal is to put the useful openGym workout flow on a Glyphix OS watch without changing the
openGym phone page's source of truth or inventing a second workout protocol.

The selected architecture is:

```text
Glyphix watch app
  -- POST /api/watch/box ----------------------> user's openGym server
  <-- snapshot JSON, accepted event ids --------                  ^
                                                                 |
openGym page in the phone or web app                             |
  -- PUT /api/watch/snapshot -----------------------------------+
  <-- GET /api/watch/events, POST /api/watch/ack ----------------+
```

Reuse the existing relay instead of adding a Glyphix-specific backend:

- Pairing uses `POST /api/watch/redeem`.
- The watch reads a snapshot and uploads its event outbox with `POST /api/watch/box`.
- The phone page still owns the workout, applies events once and saves the result.
- A missing network connection never loses a set because events remain in the watch's persistent
  outbox until the server accepts them.

The Glyphix app talks to the server directly with `@system.fetch`. It does not require a Zepp Side
Service or changes to the openGym phone app. The existing `/api/watch/*` routes are generic enough
to serve another watch, although their user-facing labels and some comments currently say
"Zepp OS".

## 2. Source and hardware baseline

The current source snapshot is at `F:\Project\openGym-main`:

- `frontend/package.json` reports version `1.4.5`.
- `watch-zepp/app.json` reports `versionName` `1.4.5` and `versionCode` `10405`.
- The directory is a downloaded source archive, not a Git checkout. It has no `.git`, so there is
  no recorded commit id or local diff history.
- An implementation branch should be made from the corresponding upstream `main` commit once the
  maintainer can supply it. Do not describe this copied directory as a reproducible revision.

The phone detected over ADB is an OPPO device with serial `3B165J0012400000`. The paired watch is an
OPPO Watch S, model `OWW262`, with a 464 by 464 round display. The local Glyphix device list has no
464 profile, so the installed development package uses the nearest 466 by 466 profile. The Glyphix
documentation in this specification was cross-checked against the
PurrLaunch documentation bundle from commit:

```text
https://github.com/purrrock/PurrLaunch
369c933575adf53ae76e761277f21e01b74b088f
```

The hardware-specific notes in that bundle use a DT NO.1 G1 with ATS3085S and a 466 by 466 round
screen. Those notes are useful as warnings, not as proof about every Glyphix watch. Run section 8
on the actual watch before relying on any hardware-specific conclusion.

## 3. Confirmed constraints

These constraints shape the implementation:

| Capability | Decision for this port | Consequence |
| --- | --- | --- |
| Package format | Build a Glyphix `.pkg`, install through the watch's supported channel or PurrLaunch | A Wear OS `.apk` cannot be installed or renamed into a working package |
| UI runtime | Glyphix `.ux`, CSS and JavaScript, no DOM | Do not copy React, HTML browser APIs or Zepp widget objects |
| Network | `@system.fetch` supports HTTP/HTTPS and GET/POST/PUT | It can call the existing relay directly |
| Network dependency | On the reference hardware, `fetch` goes through the phone's MAS/Bluetooth network | A paired phone with a working network bridge is required; test this before UI work |
| Storage | `@system.storage` persists JSON values per app | Store session, outbox, token and preferences there |
| Background | `@system.app.keepForeground` is not available on the reference hardware | The system may suspend the app when the screen turns off |
| Phone interconnect | `@system.interconnect` is absent on the reference hardware | Do not design pairing or sync around this API |
| Heart rate | `watch.permission.READ_HEALTH_DATA` is documented as not supported yet | Heart rate is not part of the MVP |
| Vibration | `@system.vibrator.vibrate({ mode: 'short' | 'long' })` is available | Rest nudges and finish feedback can be attempted while the app is active |
| Scheduled tasks | `@system.schedule` exists but cannot schedule less than 60 seconds ahead | It is not a reliable replacement for a short rest timer |
| Keep alive | A normal background application may be killed in about half a minute | Timestamps and persisted state must survive suspension; no in-memory-only timer may own the workout |

Hardware quirks to tolerate:

- `storage.get()` may return the string `"undefined"` for an absent key.
- `storage.delete()` may require a raw key string on some firmware.
- File APIs have differed from their documented Promise shapes on some devices.
- Heavy loops can trigger the watchdog. Keep snapshot parsing and persistence bounded.
- Do not rely on canvas or CSS transforms on the reference hardware.

## 4. Product scope

### 4.1 MVP, must ship

1. A Glyphix app that starts, displays its connection status and survives relaunch.
2. Pairing with a user's self-hosted openGym server through the existing one-time watch code.
3. The weekly streak and the available routine list from the phone's snapshot.
4. Start today's routine, another routine, or continue the workout already active on the phone.
5. Show the current exercise, set number and weight/reps values.
6. Adjust weight and reps, log a normal or warm-up set, and skip a set.
7. Queue every `start`, `setDone`, `finish` and `discard` event durably before sending it.
8. Run a rest countdown from the absolute end timestamp in the snapshot.
9. Support `+15`, Skip and a finish confirmation on the watch.
10. Keep a completed workout from being revived by a stale snapshot.
11. Synchronize immediately on launch, after every event and every 15 seconds while active.
12. Show clear offline, unpaired and invalid-token states without deleting the outbox.

### 4.2 Should ship after the MVP gate

1. Per-side sets, using the existing `side` event field.
2. Timed holds, using `sec` and the existing tick event.
3. Exercise menu with skip, finish and two-tap discard.
4. Summary with duration, working sets, volume and personal records.
5. Chinese and English UI strings, then additional languages if package size allows.
6. Rest haptics at ten seconds remaining and at zero while the app remains active.
7. Optional Glyphix widget or complication if the actual firmware supports the manifest widget API.

### 4.3 Explicitly out of scope for the first release

1. Reading heart rate through a private or undocumented API.
2. Running the Wear OS APK or embedding an Android compatibility layer.
3. A phone-only mode with no openGym server.
4. A native Glyphix phone companion application.
5. Cardio screens that require phone-side workout actions not represented by the current watch
   protocol.
6. Background network polling or a guarantee that the watch haptic fires while the screen is off.
7. Rewriting the existing server mailbox, authentication or conflict model.

## 5. Proposed project layout

Create a sibling of `watch-zepp/`:

```text
watch-glyphix/
  README.md
  package.json
  src/
    app.js
    manifest.json
    config.js
    assets/
      icon.png
    common/
      protocol/
        session.js
        relay.js
        storage.js
      ui/
        format.js
        theme.js
    pages/
      main/
        index.ux
      settings/
        index.ux
    i18n/
      default.json
      zh-CN.json
  test/
    session.test.js
    relay.test.js
    storage.test.js
  preview/
    README.md
```

Start `common/protocol/session.js` as a port of
`watch-zepp/lib/session.js`, preserving its comments and provenance. Keep it independent of
Glyphix modules so Node can run its tests. Add only what the Glyphix UI needs:

- carry `snapshot.now` and the compact clock offset;
- attach a monotonic per-watch `seq` and `off` to queued events;
- preserve the existing snapshot conflict rules and outbox behavior;
- avoid optional chaining unless the target runtime has been tested with it.

Do not move the canonical protocol into a shared package in the first implementation. The
repository intentionally keeps watch ports near their native code, and a refactor across Apple,
Wear OS, Garmin, Zepp and Glyphix would enlarge the change unnecessarily.

## 6. Protocol implementation

### 6.1 Pairing

The phone page requests a code through `POST /api/watch/pair`. The watch redeems it:

```js
const response = await fetch.fetch({
  url: cleanServer(server) + '/api/watch/redeem',
  method: 'POST',
  header: { 'Content-Type': 'application/json' },
  data: JSON.stringify({
    code: normalizedCode,
    name: 'Glyphix watch',
  }),
  responseType: 'json',
  timeout: 15000,
})
```

On HTTP `200`, persist `{ server, token, id, name }`. Normalize a typed code by removing spaces
and hyphens only for transport if the server's existing code format requires the displayed
`XXXX-XXXX-XXXX` form. The server is the source of truth for whether the code remains valid.

Pairing UI rules:

- A personal build may set `DEFAULT_SERVER` in `src/config.js` to avoid typing a long URL on the
  watch.
- A non-empty value saved in Settings overrides `DEFAULT_SERVER`.
- The 12-character code is entered once. There is no expectation that the current hardware exposes
  `@system.interconnect`.
- Never compile a watch token or pairing code into the application.
- If the phone page still says "Zepp OS watch", that is a label issue, not a protocol blocker.
  A later UI change can call the section "Watch relay" and mention both Zepp OS and Glyphix.

### 6.2 One sync exchange

Use one request for both directions:

```js
const response = await fetch.fetch({
  url: server + '/api/watch/box',
  method: 'POST',
  header: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token,
  },
  data: JSON.stringify({ events: outbox.slice(0, 50) }),
  responseType: 'json',
  timeout: 15000,
})
```

Required handling:

| Result | Action |
| --- | --- |
| HTTP `200` with `accepted` | Remove exactly those ids from the outbox |
| HTTP `200` with `json` | Parse and apply the snapshot atomically |
| HTTP `401` | Keep the outbox, clear the token, show "Pair again" |
| Timeout or transport exception | Keep the outbox, show "Offline" and retry later |
| HTTP `5xx` or malformed JSON | Keep the outbox and retry with backoff |

The documented Glyphix response object uses `code`, not `status`. Headers use `header`, not
`headers`. The implementation must have a small adapter instead of copying browser `fetch`
assumptions.

### 6.3 When to sync

- On `onCreate` and `onShow`.
- Immediately after every event is durably queued.
- Every 15 seconds while the app is visible and the session is active.
- When returning from Settings.

Prevent overlapping requests with a `syncing` flag. If a second trigger happens during a request,
set `again = true` and run one more exchange after the current one finishes. That prevents an
event created during a request from waiting a full polling interval.

When offline, use bounded retries while active:

```text
15 s, 30 s, 60 s, then 60 s
```

The app should still sync immediately after a new local event. There is no background retry
promise on the reference hardware.

### 6.4 Event identity and ordering

Every event must have:

- `id`: unique and at most 80 characters;
- `seq`: a persisted per-watch monotonic sequence;
- `off`: watch clock minus the latest accepted phone clock, in milliseconds;
- the event-specific fields from `docs/WATCH_SYNC.md`.

Use a persisted id prefix that does not reveal the bearer token. A possible form is:

```text
gx-<installation-id>-<counter>
```

The counter and `seq` must be written before the network request. An event can be resent after a
timed-out response. The server and page must see the duplicate as harmless by `id`.

Do not remove an event merely because it was read from the outbox. Remove it only when its id
appears in `accepted`. Unknown ids in the response are ignored.

### 6.5 Snapshot handling

`parseSnapshot` must reject malformed JSON and non-object roots. A valid snapshot with
`active: null` can legitimately end or clear a workout, but it must not cancel an unconfirmed
workout started on this watch. Preserve the rules already implemented in
`watch-zepp/lib/session.js`.

Persist the parsed session immediately after applying a snapshot. Do not persist the raw snapshot
as a second copy. Keep only bounded fields needed by the app, summary and pending local changes.

Compute clock offset from `snapshot.now` and local arrival time:

```text
candidate = watchArrivalMs - snapshot.now
off = minimum of candidates observed in the last five minutes
```

Ignore candidates whose absolute value exceeds 12 hours. Attach the current `off` to a new event
and adjust displayed phone timestamps by it.

### 6.6 Storage

Use these keys:

| Key | Value |
| --- | --- |
| `og_pair` | `{ server, token, id, name }` |
| `og_state` | Persisted session state, with no functions or class instances |
| `og_outbox` | Array of events waiting for `accepted` |
| `og_meta` | `{ eventSeq, installationId, clockSamples, lastStateVersion }` |
| `og_prefs` | `{ language, haptics }` |
| `og_snapshot_order` | Last applied snapshot stamp or `at`, if implemented |

Every user-visible mutation is a transaction:

1. Build the next state and optional event.
2. Persist state.
3. Persist the outbox addition and updated sequence.
4. Redraw.
5. Start the network sync.

If the outbox reaches `OUTBOX_MAX`, do not silently discard the oldest set. Disable further
event-producing actions and ask the user to reconnect. A workout must never look saved because an
event was dropped locally.

Read helpers must tolerate:

- a missing key;
- a literal string `"undefined"`;
- malformed JSON;
- an older state shape;
- storage writes failing because the device is full.

## 7. UI design

The implementation should reproduce the intention of the Zepp app, not its Zepp widget code.

### 7.1 Visual system

- True black background for AMOLED battery use.
- One lime accent for the primary action.
- White for primary values, grey for secondary labels.
- System font where possible.
- No gradients, shadows, stock illustrations or exercise media.
- Minimum 64 px touch targets on a 466 px screen, with at least 8 px separation.
- Use `display: flex` and absolute positioning only where actually supported.
- Keep important content between approximately y=45 and y=370 on the 466 by 466 reference screen.
- Use `config.designWidth` and media queries for 466, 454, 390 and narrow rectangular screens.
- Do not bind CSS class names or rely on CSS transforms on the reference hardware.

The main page can be a single route with a local screen state:

```text
home
set
rest
finish
summary
menu
```

Use the router only for the main and Settings pages. Keeping the workout state on one page avoids
losing timers and transient state when pages are stacked or the app is suspended.

### 7.2 Home

Show:

- connection status: Synced, Offline, Pairing needed;
- weekly streak when present;
- the phone's active workout as the primary "Continue workout" action;
- today's routine as the main start action;
- one to three other routines, bounded by screen space;
- "No plan today" with Quick start if the snapshot provides another routine.

Starting a routine uses `C.start`, immediately persists the `start` event and changes to the set
screen.

### 7.3 Set

Show:

- exercise name;
- set `k` of `n`;
- weight and reps as two large number tiles;
- warm-up indicator when set;
- minus and plus controls for the focused tile;
- a large Done button;
- a menu action for Skip, Finish and Discard.

Interaction:

- Tapping a tile focuses it.
- Plus and minus change weight using the set's or exercise's step, or reps by one.
- Done calls `C.tick` with the final values and a fresh event id.
- A tick is visually complete immediately, even if offline.
- A snapshot that is older than the local tick must not undo the tick.
- After the tick, compute the next exercise/set with `C.next`.
- Start rest only when the core returns a rest and a positive rest duration.
- A skipped set uses the existing local skip behavior and does not invent an event type.

Long-pressing Done is optional for MVP. It may skip the set only after the tap and long-press
gestures have been verified not to fire together.

### 7.4 Rest

Use an absolute `endsAt` timestamp, not a decremented counter as the source of truth. The displayed
remainder is:

```js
Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
```

Show the next set, `+15` and Skip. A progress arc can use `progress-arc` if present on the target
device. Otherwise draw a bounded set of div segments. Never use canvas as the only way to render
the screen.

With haptics enabled:

- short vibration at ten seconds left, once;
- long vibration at zero, once;
- no repeated vibration while suspended.

A rest that started on the phone should replace the local rest only when its protocol timestamp is
newer. A paused rest must not be mistaken for a skipped rest if the implementation supports pause.

### 7.5 Finish and summary

Finish gives three choices:

- Finish and save: `C.finish(..., { discard: false })`;
- Continue: return to the current set;
- Discard: require a second tap and call `C.finish(..., { discard: true })`.

Finish and Discard are events and must enter the outbox before the UI says they happened. After a
successful finish, show a local summary from the result's metrics. Do not wait for a network round
trip to calculate duration, set count or volume.

If the phone ends the workout first, show "Ended on your phone" and return home without sending a
second finish unless the user explicitly tapped Finish on the watch.

### 7.6 Settings

Show:

- server address;
- pair or re-pair;
- last successful sync;
- token status;
- haptic toggle;
- app version and watch model;
- Unpair, which clears the local token but does not automatically destroy a remote mailbox unless
  the user also unpairs in openGym Settings.

Avoid showing the token. Do not place the token in logs, crash messages, screenshots or nested
event parameters.

## 8. Implementation phases and gates

Each phase must finish with the listed gate. Do not mark later hardware behavior as working based
only on the simulator.

### Phase 0: hardware and toolchain spike

Status: waiting for the actual watch. The local simulator builds and runs, but its Mas network path
cannot reach a test server without the Glyphix phone debug bridge.

Build a minimal `.pkg` that displays:

- `@system.device.getInfo()` output;
- screen width, height and shape;
- a storage write/read/delete round trip;
- a short vibration button;
- the result of an authenticated or public HTTPS health request.

Install it on the actual watch. Record the installation channel, package name, firmware version,
model, screen geometry and whether PurrLaunch is present.

Gate:

- `.pkg` installs and launches;
- the watch reaches the intended openGym URL or its test endpoint;
- storage survives a relaunch;
- the UI is not clipped;
- vibration does or does not work, with the result recorded.

If `fetch` cannot reach the server, stop feature implementation and investigate MAS/Bluetooth
network availability. The server-relay architecture cannot be replaced by
`@system.interconnect` on a device where that module is absent.

### Phase 1: scaffold and pure protocol core

Status: implemented. `npm test` passes all 23 protocol, relay and persistence tests.

Create `watch-glyphix/`, copy the Zepp session core, add the Glyphix storage adapter and port the
existing session/store tests. Do not build the final UI until the protocol tests pass under Node.

Gate:

- ESLint/parser compatibility has been checked against the target ES level;
- the copied session tests pass;
- a malformed persisted state starts cleanly;
- an event survives process restart until acknowledged.

### Phase 2: pairing and relay

Status: adapters and UI implemented, simulator layout checked, real Mas transport blocked pending
the phone bridge or hardware.

Implement `@system.fetch` adapters for redeem and box. Test with a fake HTTP adapter in Node and
with a minimal Glyphix page on the watch.

Gate:

- a valid code yields a token;
- the token reads a snapshot;
- an expired code and HTTP `401` are distinguishable;
- a timeout keeps the token and outbox;
- no secret appears in logs.

### Phase 3: home and start

Status: implemented and exercised in the simulator with a temporary in-memory snapshot. Real
phone-to-server delivery remains part of the Phase 0 hardware gate.

Render connection status, streak and routines. Start today's routine and a second routine.

Gate:

- the phone page receives a `start` event exactly once;
- the running workout appears on the phone;
- relaunch during an unconfirmed watch-started workout does not lose it;
- an older snapshot cannot replace it.

### Phase 4: set and rest

Status: implemented. Simulator flow covered an active set, logging it, the 30-second rest screen,
and Skip. The 30-set stress and screen-off checks remain hardware tests.

Add weight/reps controls, Done, Skip, rest and immediate synchronization.

Gate:

- a logged set appears on the phone once;
- duplicate delivery produces one saved set;
- weight and reps match the screen;
- a late snapshot cannot undo the local pending set;
- rest resumes from the correct time after screen-off or app suspension;
- the app does not crash after 30 consecutive sets.

### Phase 5: finish, offline queue and recovery

Status: implemented and exercised through the simulator menu, finish and summary. Real offline
delivery and 100-event relaunch drain remain hardware/integration checks.

Add finish, two-tap discard and summary. Test with the watch offline, the server offline and the
phone page closed in each order.

Gate:

- events created offline are accepted when the connection returns;
- a response lost after server acceptance does not duplicate a set;
- a workout finished on the watch cannot be revived by a stale snapshot;
- a workout finished on the phone is not silently restarted;
- 100 queued sets survive relaunch and drain in order.

### Phase 6: hardening and optional scope

Add per-side and timed sets, localization, haptics, widgets only if Phase 0 confirms them.
Run memory and watchdog tests with large snapshots.

Gate:

- snapshot at the 48 KB phone limit parses without watchdog reset;
- language changes do not require a network restart;
- accessibility and touch targets are checked on the actual screen;
- no exercise media is packaged;
- the `.pkg` is reproducible and its size is recorded.

## 9. Suggested build and test commands

Use PowerShell from the repository:

```powershell
Set-Location F:\Project\openGym-main
gx --version
gx list device
```

For the pure tests:

```powershell
Set-Location F:\Project\openGym-main\watch-glyphix
node --test test/*.test.js
```

For the simulator and package:

```powershell
gx emu -wt
gx build -d <actual-device-profile>
```

The implementer must record the exact Glyphix CLI and SDK versions in `package.json` and the
lockfile. The latest npm package observed while preparing this document was `glyphix` `1.2.10`;
that is not an acceptance guarantee for the target firmware. Do not install a moving latest
version in CI.

The built package is expected under:

```text
.glyphix-work/dist/<device-name>/<package-name>/bundle.pkg
```

Use the real package name printed in the adjacent `manifest.json`. Confirm that PurrLaunch or the
device installer recognizes the result as an application package.

## 10. Test plan

### 10.1 Pure tests

Port the existing `watch-zepp/test/session.test.js` and `store.test.js`. Add:

- `seq` is monotonic across a relaunch and storage write failure;
- a duplicate `accepted` response is harmless;
- unknown accepted ids are ignored;
- clock offset picks the minimum recent sample and rejects a 12-hour outlier;
- malformed storage and malformed snapshots do not crash;
- outbox full blocks further event creation instead of dropping data;
- an HTTP 401 preserves events but clears the token;
- token and server strings are never serialized into an event.

### 10.2 Simulator tests

Use the Glyphix test framework for stable UI paths:

- launch unpaired;
- pair;
- start today's routine;
- change weight and reps;
- finish a set;
- complete or skip rest;
- finish workout;
- open Settings and return.

The simulator cannot prove MAS/Bluetooth networking, vibration, screen sleep or real installer
behavior.

### 10.3 Phone/server integration

Reuse the real server and relay tests in `api/test/server-watch-relay.test.js`, then add a test
harness that plays the Glyphix relay adapter against the real mailbox:

1. pair;
2. phone writes a snapshot;
3. watch uploads a `setDone`;
4. phone reads and acknowledges it;
5. watch reads the resulting snapshot;
6. duplicate upload produces no duplicate mailbox event;
7. unlink revokes the watch token.

No new endpoint is required unless real-device tests expose a missing server capability. If a
route changes, update `api/openapi.yaml` and its tests in the same change.

### 10.4 Real watch acceptance matrix

| Scenario | Pass condition |
| --- | --- |
| Cold launch with valid token | Snapshot appears and outbox drains |
| Cold launch with server down | Outbox remains and Offline is visible |
| Invalid token | Token is cleared, events remain, re-pair is offered |
| Screen off during rest | Elapsed time remains correct when reopened |
| Start on watch | Phone receives one start and the correct routine |
| Set done twice | Phone saves one set |
| Weight or reps changed | Phone receives the displayed values |
| Finish on watch | Phone saves once with finish time |
| Finish on phone first | Watch does not save a duplicate workout |
| Two watches paired | Each token works and events remain idempotent by id |
| 48 KB snapshot | Watch remains responsive |
| 100 offline events | All events drain without loss after reconnect |
| Storage nearly full | App warns and does not pretend an event was saved |

## 11. Security and privacy

- Prefer HTTPS for every non-loopback server. Do not send a watch token over plain HTTP on a
  shared network.
- The watch token is scoped to the mailbox, but it is still a bearer secret.
- Treat snapshot data as private training data. Do not send it to analytics, crash reporting or
  third parties.
- Do not package exercise media or full profile backups.
- Do not add telemetry to this port.
- A 401 clears local authorization but not workout data not yet delivered.
- Unpairing locally and unlinking on the server are separate actions and must be explained.
- Cap server response size before parsing and reject unexpected response roots.

## 12. Known risks and decisions

| Risk | Current decision |
| --- | --- |
| Exact watch model and firmware unknown | Resolved: OPPO Watch S `OWW262`, Nucleus `0.7.0-44`, runtime `0.7.0-68` |
| MAS/Bluetooth network may fail | Gate the architecture on a real fetch test |
| `@system.keepForeground` may not work | Do not promise background haptics; restore from timestamps |
| Health data API unavailable | No heart-rate display in MVP |
| Phone interconnect unavailable | Use the server relay only |
| Small screen and manual server URL entry | Allow a build-time default server and test the IME |
| Downloaded source has no Git metadata | Rebase work onto an upstream commit before opening a PR |
| Existing relay copy says Zepp OS | Change labels only after the functional port is proven |
| Different firmware APIs may differ | Record device profile and gate every optional capability |

## 13. Definition of done

The MVP is done only when all of the following are true on the actual watch:

1. A signed-in user can pair the Glyphix app to their own openGym server.
2. A routine can be started from the watch and appears once on the phone.
3. A set can be logged offline, survive relaunch and reach the phone exactly once after reconnect.
4. Rest timing survives screen-off and does not block logging the next set.
5. The workout can be finished or discarded from the watch without duplication or revival.
6. The app shows useful states for offline, unpaired, expired token and empty plan.
7. The package installs through a documented supported channel and has a reproducible build.
8. Pure protocol tests, relay tests and the real-device acceptance matrix pass.
9. No unsupported heart-rate, background-service or phone-interconnect behavior is claimed.
10. The final change includes this specification, implementation notes, the observed watch model
   and firmware, and the exact tested SDK versions.

