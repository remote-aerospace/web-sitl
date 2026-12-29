# web-sitl

ArduPlane SITL, a 3D view and a basic ground station, all running in one
browser tab. Nothing runs on a server: the static files are the whole thing.

**Try it: <https://remote-aerospace.github.io/web-sitl/>** (Chrome, Edge or
Firefox). It's built from `main` and deployed by
`.github/workflows/pages.yml`.

- **Autopilot and physics:** ArduPilot's own SITL (ArduPlane with its
  built-in fixed-wing model, set up as a flying wing with elevons and hand
  launched), compiled to WebAssembly with ArduPilot's
  [`wasm` board](https://github.com/ArduPilot/ardupilot/pull/34206). It runs
  in real time in Web Worker threads.
- **3D view:** [CesiumJS](https://cesium.com/platform/cesiumjs/) with Google
  Photorealistic 3D Tiles (with a key, see below) or OpenStreetMap on a flat
  globe. Three views: a camera chasing the aircraft, its gimbal camera and
  a north-up 2D map. One is big, the other two are in small windows; click
  one to swap it with the big one.
- **Ground station:** a small MAVLink GCS: status, arm and disarm, takeoff,
  flight modes, target altitude, airspeed and loiter radius, left-click the
  big view to fly there (in GUIDED) or right-click it to point the gimbal
  there (ROI), gimbal tilt/pan buttons,
  camera zoom, keyboard sticks, status messages and an attitude indicator.
  On touch screens and small windows it turns compact: a line of status
  that opens the panel as a drawer, on-screen sticks (throttle left, roll
  and pitch right) and a minimal HUD. The settings button (top right of the
  panel) opens a MAVLink inspector, a parameter editor and a Lua script
  editor.
- **Lua scripts:** ArduPilot's own
  [Lua scripting](https://ardupilot.org/plane/docs/common-lua-scripts.html)
  runs inside ArduPlane, so the page is a way to try scripts before they go
  on a flight controller. Write them in the editor (or start from one of
  ArduPilot's examples), press Run and they're loaded without a reboot;
  what they send (`gcs:send_text`) and their errors show under the editor.
- **Gimbal:** a servo gimbal on SERVO9-11, which ArduPilot stabilises and
  reports itself. The gimbal camera draws what it sees from those angles.
- **Terrain:** the page answers ArduPilot's terrain requests like a GCS,
  from the [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
  (fetched straight from the browser: they allow it, unlike
  terrain.ardupilot.org). ArduPlane follows the terrain in every mode, SITL's
  simulated ground follows the same data, and the status panel and HUD show
  the height above ground (AGL).

## Run

You need Node.js 22.17+, Python 3.10+ and git. The first build downloads
ArduPilot and the Emscripten SDK into `.cache/` (a few GB) and takes a while;
later builds are incremental.

```sh
npm install
npm run build:ardupilot   # ArduPlane -> public/ardupilot/
npm run dev               # http://localhost:5173
```

Press **Takeoff** once the GPS and EKF are ready (about 30 s; the status panel
and log say when): it's thrown, climbs to 60 m and circles. Then
click the map to send it somewhere, or switch modes.

### Docker

The `Dockerfile` builds everything from source (ArduPlane included) and
serves the static files with nginx on port 80. The map keys go in as build
args:

```sh
docker build --build-arg VITE_CESIUM_ION_TOKEN=... -t web-sitl .
docker run -p 8080:80 web-sitl   # http://localhost:8080
```

Browsers only allow the WebAssembly threads on a secure origin, so serve it
over HTTPS (or localhost).

### 3D tiles

Without a key the map is OpenStreetMap on a smooth globe. For Google
Photorealistic 3D Tiles put one of these in `.env.local`:

```sh
# A Google Maps Platform key with the Map Tiles API enabled
VITE_GOOGLE_MAPS_API_KEY=...
# or a Cesium ion token (Google's tiles through Cesium ion)
VITE_CESIUM_ION_TOKEN=...
```

The keys end up in the JavaScript bundle, where anyone can read them, so
restrict them before you host the page: limit the Google key to the Map
Tiles API and to your site's address (HTTP referrers), and give the Cesium
ion token only the `assets:read` scope and your site's URL.

The aircraft starts on the ground under the 3D tiles: the page samples their
height at the start point and passes it to SITL as the home altitude.

### Start somewhere else

`?lat=..&lon=..&heading=..` picks the start point and the heading the aircraft
faces (default: Fiskebäck, Gothenburg, facing west-southwest out over the
water). Pick somewhere with a clear way ahead for the launch: it's thrown,
so it starts low.

## Controls

| | |
|---|---|
| Takeoff | Takeoff mode, arm, and throw it (SITL's hand-launch, on servo 7). Climbs to `TKOFF_ALT` (60 m) and circles there. |
| Arm / Disarm | Shift-click Disarm to force it in flight. |
| Modes | FBWA, LOITER, CIRCLE, RTL, GUIDED, MANUAL. |
| Targets | In GUIDED, LOITER, CIRCLE, RTL and TAKEOFF: the altitude (above ground), airspeed and loiter radius to fly. Type a value or step it with −/+. A mode change starts from that mode's own altitude; airspeed (`AIRSPEED_CRUISE`) and radius (`WP_LOITER_RAD`) apply to all of these modes until the page is reloaded. CIRCLE has no radius: it holds a bank angle. |
| Click the big view (tap on touch screens) | **Goto**: fly there at the target altitude. Only in GUIDED, the one mode that takes a target; it doesn't switch modes. |
| Right-click the big view (long-press on touch screens) | **Look**: point the gimbal there, in any mode. |
| Small windows | Click one to make its view (chase, gimbal or map) the big one. |
| Map | North up, following the aircraft, with its track over the last minute. Drag it to look elsewhere: it stays there until you press the follow button, above +. +/- or the scroll wheel zoom. |
| Gimbal | Arrows tilt and pan it 5° a click; the centre button returns it to rest (20° down) and clears the ROI. +/− zoom the gimbal camera (narrower field of view); click the level to reset it. |
| Settings → MAVLink Inspector | Every message type ArduPlane sends, per system and component, with its rate and count; select one for its latest fields. |
| Settings → Parameters | All parameters by group, searchable, with ArduPilot's descriptions, units, ranges, named values and bitmasks. Changed values are kept in the browser and applied at every start (so reload the page for ones that need a reboot); Reset changes forgets them, as does opening the page with `?reset`. |
| Settings → Lua Scripts | Scripts kept in the browser; the ticked ones run. **Run** (Ctrl/Cmd+Enter) writes them into ArduPlane's `scripts` directory and restarts scripting, **Stop** stops them. Ticked scripts also load at every start, like a flight controller's SD card. **Add an example…** adds one of this app's examples (`src/lua/`, such as `figure-eight.lua`: press GUIDED in flight to fly a figure of eight) or of ArduPilot's (unticked: many are for other vehicles or hardware). |
| Keyboard | ←/→ roll, ↑/↓ pitch (↑ = nose down), W/S throttle, sent as RC overrides. They fly the aircraft in FBWA and MANUAL. Their help (and the on-screen sticks on touch screens) is hidden in the modes where the autopilot flies. |

## Hosting

`npm run build` writes a static site to `dist/` that any static host can
serve, as long as it's over HTTPS (or localhost). It expects to be at the
root of its site; to serve it from any path, such as GitHub Pages'
`/web-sitl/`, build it with relative URLs: `npm run build -- --base=./`.
(An absolute base like `--base=/web-sitl/` doesn't work: vite-plugin-cesium
then copies Cesium's files to the wrong place.) If your host lets you set headers,
send `Cache-Control: no-cache` for everything but `assets/` (whose file
names change with their contents), as `docker/nginx.conf` does, so that
browsers don't mix old and new files after an update.

The page needs `SharedArrayBuffer` for SITL's threads, so it must be
[cross-origin isolated](https://web.dev/articles/cross-origin-isolation-guide),
which normally takes two response headers. Most static hosts can't set
them, so a service worker (`public/coi-sw.js`, registered by
`src/isolation.ts`) adds them instead:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

It only takes effect from the next load, so the first visit reloads once.
It also has the browser check with the server for a newer version of every
file outside `assets/` (whose names change with their contents), so after
an update hosts that let browsers cache files for a while, like GitHub
Pages, never serve an old `index.html` or `arduplane.js` alongside new files.
It needs a browser that allows service workers (not private browsing in
some) and supports `credentialless`: Chrome, Edge and Firefox do, Safari
doesn't yet.

## How it works

```
 main thread                                    Web Worker threads
┌──────────────────────────────────────┐       ┌───────────────────────────┐
│ CesiumJS view ◄── ardupilot_web_state ├───────┤ ArduPlane SITL            │
│                    (pose, gimbal)     │ wasm  │  ├ flight code            │
│ GCS (vehicle.ts) ◄─► SERIAL0 ring     │ memory│  ├ plane physics model    │
│   MAVLink 2 codec   buffers           │       │  └ SERIAL0 = "wasm"       │
└──────────────────────────────────────┘       └───────────────────────────┘
```

- `src/sitl.ts` starts ArduPlane (`--serial0 wasm`), writes `src/sitl.parm`
  into its in-memory filesystem as extra defaults, moves MAVLink bytes
  through SERIAL0's ring buffers and reads the simulated vehicle each frame.
- `ardupilot/web-state.patch` adds that last part to ArduPilot:
  `ardupilot_web_state()` returns the physics model's true position and
  attitude and the gimbal angles, so the cameras move every frame rather
  than at MAVLink stream rates.
- `src/vehicle.ts` is the ground station: it keeps the vehicle's status from
  MAVLink, asks for the streams it needs, and sends commands and RC
  overrides.
- `src/mavlink/` is a minimal MAVLink 2 codec. `messages.ts` is generated
  from MAVLink's XML definitions by `scripts/gen_mavlink.py` (which
  `build:ardupilot` reruns), typed, for the messages the GCS uses;
  `all-messages.ts` has the whole dialect for the inspector (`src/inspector.ts`),
  loaded when it first opens.
- `src/params.ts` is the parameter editor; its metadata (`apm.pdef.json`) is
  generated from ArduPilot's source by `build:ardupilot`, like ArduPilot's
  docs and ground stations get it.
- `src/scripts.ts` keeps the Lua scripts, and `src/script-editor.ts` (a
  CodeMirror editor, loaded when it first opens) runs them: it writes them
  into SITL's in-memory filesystem (`/scripts`, where its scripting looks)
  and sends `MAV_CMD_SCRIPTING` to restart scripting. `src/sitl.parm` turns
  scripting on (`SCR_ENABLE`), and `build:ardupilot` copies ArduPilot's
  example scripts to `public/ardupilot/scripts/`. This app's own examples,
  `src/lua/*.lua`, are bundled into the editor.
- `src/view.ts` draws the aircraft (`src/model.ts`: a flying wing with a
  fuselage pod, winglets and a pusher propeller, as big as SITL's plane
  model at 1.88 m span, a glTF made in code), the targets and the cameras. It runs its own render loop: the cameras in the
  small windows take turns rendering the scene, copied into their canvases,
  before the big view renders, so all views share one set of tiles.
  `src/minimap.ts` draws the map from OpenStreetMap tiles on a canvas;
  `src/hud.ts` draws the attitude indicator.
- `src/terrain.ts` reads heights from the AWS Terrain Tiles, which
  `src/vehicle.ts` sends ArduPilot when it asks for terrain data.

### Limits

- A Lua script that crashes ArduPilot stops it like a reboot does; the page
  then offers to disable the scripts and reload. Errors and scripts that
  run too long (`SCR_VM_I_COUNT`) only stop that script, as on hardware.
  Scripts for hardware SITL doesn't simulate here (CAN, I2C, serial
  devices, LEDs) have nothing to talk to.
- ArduPilot can't reboot in a browser (it would `exec` itself): a reboot, for
  example after some parameter changes, stops it. Reload the page.
- SITL's ground follows the terrain data (bare earth, ~30 m grid) while the
  3D tiles also have buildings and trees, so the two differ in places.
- A servo gimbal's stabilisation is ArduPilot's small-angle approximation, so
  in steep banks the gimbal camera points off its target by 10-20 degrees.
- A hidden tab slows its timers, and the GCS with it; SITL keeps flying.

## ArduPilot version

`scripts/build-ardupilot.sh` builds ArduPilot master at the commit in
`ARDUPILOT_REF` (no release has the wasm board yet) with Emscripten
`EMSCRIPTEN_VERSION`; set either to build another (`ARDUPILOT_REF` can be a
commit, branch or tag). Patches in `ardupilot/`
are applied on top.

Each new build on main is also a [release](https://github.com/remote-aerospace/web-sitl/releases)
(`ardupilot-<date>-<hash of what it's built from>`) with `arduplane-wasm.tar.gz`:
ArduPlane, its licence, its patches and where its source is. To use ArduPlane
in another project, pin one of those: GitHub Pages only has the latest.

## Licence

Copyright (c) 2026 Remote Aero AB. `web-sitl` is released under the MIT
License: see [LICENSE](LICENSE). Apart from that:

- `ardupilot/*.patch` are changes to ArduPilot and, like ArduPilot, are
  licensed under the GNU GPL version 3 or later.
- The built ArduPilot (`public/ardupilot/arduplane.js` and `arduplane.wasm`,
  and the example Lua scripts copied to `public/ardupilot/scripts/`,
  made by `npm run build:ardupilot` and not part of this repository) is
  GPL v3 or later too. If you host it, offer its source as well: ArduPilot
  at `ARDUPILOT_REF` with `ardupilot/*.patch` applied. The build puts
  ArduPilot's licence (`COPYING.txt`), the patches and a `SOURCE.txt` saying
  where the rest is next to it in `public/ardupilot/`, and the page links to
  them in its credits and in Settings → About.
- CesiumJS is Apache 2.0 licensed; the build puts its licence (with those of
  the libraries it includes) in `licenses/cesium.txt`, next to web-sitl's own
  in `licenses/web-sitl.txt`, and About links to both.
- `src/mavlink/messages.ts` and `all-messages.ts` are generated from the
  [MAVLink](https://github.com/mavlink/mavlink) message definitions;
  MAVLink's generated code is MIT licensed.
- The map and terrain data are their providers', under their terms, and are
  credited on the page: Google Photorealistic 3D Tiles (Google Maps Platform
  terms), OpenStreetMap (© OpenStreetMap contributors, ODbL) and the
  [AWS Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
