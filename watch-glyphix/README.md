# openGym for Glyphix OS

This is the Glyphix OS watch app. It uses the existing openGym server watch relay: the phone page
leaves a workout snapshot in `/api/watch/box`, the watch logs events into a persistent outbox and
the phone applies them once. See [docs/GLYPHIX_OS.md](../docs/GLYPHIX_OS.md).

## Current scope

- Existing watch-link pairing and the user's own openGym server
- Routine start and continue
- Rep and per-side set logging with weight and rep controls
- Rest countdown, +15 and Skip
- Finish, two-tap Discard and a local summary
- Relaunch-safe state, outbox, clock offset and event sequence
- Settings for server, pairing, haptics and local unpair

Heart rate, Glyphix widgets, background haptics and phone interconnect are not part of this first
implementation. They require capabilities that are absent or unconfirmed on the reference firmware.

## Development

```powershell
Set-Location F:\Project\openGym-main\watch-glyphix
npm install
npm test
npm run gx -- --version
npm run gx -- list device
npm run emu -- -wt
```

Build a package after selecting a device profile that matches the watch:

```powershell
npm run build -- -d <device-profile>
```

The package is written under `.glyphix-work/dist/<device-profile>/<package-name>/`.

For a personal build, set `DEFAULT_SERVER` in `src/config.js` to the openGym origin. The watch then
only needs the one-time pairing code. Do not put a watch token in that file.

## Tests

The protocol layer has no Glyphix imports. `npm test` verifies the same rules as the other watch
ports: a pending tick resists older snapshots, an unconfirmed watch start survives, finished
workouts do not revive, set ids distinguish repeated exercises, accepted events leave the outbox
and malformed storage starts cleanly.

The Glyphix simulator and a real watch are still required for template layout, `showIme`, MAS
networking, vibration and screen-off behavior.
