// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

import { About } from "./about";
import { drawHud } from "./hud";
import { Inspector } from "./inspector";
import { ensureIsolated } from "./isolation";
import { Minimap } from "./minimap";
import { clearSavedParams, ParamEditor, savedParams, savedParamsFile } from "./params";
import { disableAllScripts, startupScriptFiles } from "./scripts";
import { startSitl, type Home, type Sitl } from "./sitl";
import { Terrain } from "./terrain";
import { StateInterpolator } from "./interpolate";
import { TouchSticks } from "./sticks";
import { Targets } from "./targets";
import { AUTOPILOT_MODES, MODE, Vehicle, type LogLevel } from "./vehicle";

/** Messages kept for the script editor's console until it is first opened. */
const SCRIPT_BACKLOG = 200;
import { View, type CameraMode, type CameraWindow } from "./view";

// Fiskebäck, Gothenburg, facing out over the water. Override with
// ?lat=..&lon=..&heading=..
const DEFAULT_HOME = { lat: 57.64333, lon: 11.863096, heading: 250 };
// SITL puts its ground at the home altitude, and rests the aircraft with its
// centre 10 cm above that; start this much above the terrain so the model
// clears the bumps in the 3D tiles' ground, which can sit well above the
// height sampled at the start point.
const GROUND_CLEARANCE_M = 1;
const MODE_BUTTONS = ["FBWA", "LOITER", "CIRCLE", "RTL", "GUIDED", "MANUAL"];

// Touch screens and small windows get the compact layout: a status bar, the
// panel as a drawer, a minimal HUD and on-screen sticks. The same query is in
// style.css.
const COMPACT = matchMedia("(pointer: coarse), (max-width: 760px), (max-height: 520px)");

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $<HTMLDivElement>("overlay");
const logList = $<HTMLOListElement>("log");

function log(text: string, level: LogLevel = "info"): void {
  const li = document.createElement("li");
  li.className = level;
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString();
  li.append(time, text);
  logList.append(li);
  while (logList.children.length > 200) logList.firstChild?.remove();
  logList.scrollTop = logList.scrollHeight;
}

function homeFromUrl(): Omit<Home, "alt"> {
  const q = new URLSearchParams(location.search);
  /** A number from the URL in [min, max], else the default (with a warning). */
  const num = (k: string, d: number, min: number, max: number) => {
    if (!q.has(k)) return d;
    const v = Number(q.get(k));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
    log(`Ignoring ${k}=${q.get(k)}: not a number from ${min} to ${max}`, "warn");
    return d;
  };
  return {
    // Web Mercator (the map and terrain tiles) stops at about 85 degrees.
    lat: num("lat", DEFAULT_HOME.lat, -85, 85),
    lon: num("lon", DEFAULT_HOME.lon, -180, 180),
    heading: num("heading", DEFAULT_HOME.heading, 0, 360),
  };
}

/**
 * The terrain row: Loading (with ArduPilot's terrain blocks as a percentage)
 * or Loaded, and any tile download errors; the details are in its tooltip.
 */
function terrainStatus(vehicle: Vehicle, terrain: Terrain | null): HTMLElement {
  const s = vehicle.status;
  const dd = document.createElement("dd");
  if (terrain === null) {
    dd.className = "warn";
    dd.textContent = "no data: flat ground";
    return dd;
  }
  // One line, so the rows below don't move while it loads.
  const total = s.terrainLoaded + s.terrainPending;
  if (total === 0) dd.textContent = s.connected ? "Waiting for ArduPlane" : "-";
  else if (s.terrainPending > 0) dd.textContent = `Loading ${Math.floor((100 * s.terrainLoaded) / total)}%`;
  else if (terrain.downloading > 0) dd.textContent = "Loading";
  else dd.textContent = "Loaded";
  dd.title =
    `ArduPlane: ${s.terrainLoaded} blocks loaded, ${s.terrainPending} pending. ` +
    `This page: ${s.terrainSent} blocks sent, ${terrain.downloading} tiles downloading, ` +
    `${terrain.downloaded} downloaded` +
    (terrain.failures ? `, ${terrain.failures} failed (${terrain.lastError})` : "");
  if (terrain.failures > 0) {
    const err = document.createElement("span");
    err.className = "warn";
    err.textContent = `, ${terrain.failures} failed`;
    dd.append(err);
  }
  return dd;
}

function renderStatus(vehicle: Vehicle, terrain: Terrain | null): void {
  const s = vehicle.status;
  const rows: [string, string, string?][] = [
    ["Link", s.connected ? "connected" : "waiting…"],
    ["Mode", s.mode],
    ["State", s.armed ? "ARMED" : "disarmed", s.armed ? "armed" : undefined],
    ["GPS", `${s.gps}, ${s.satellites} sats`],
    ["Battery", s.batteryVolts === null ? "-" : `${s.batteryVolts.toFixed(1)} V`],
    ["Altitude", `${s.altitudeRel.toFixed(1)} m above home`],
    ["AGL", s.agl === null ? "-" : `${s.agl.toFixed(1)} m`],
    ["Airspeed", `${s.airspeed.toFixed(1)} m/s`],
    ["Groundspeed", `${s.groundspeed.toFixed(1)} m/s`],
    ["Climb", `${s.climb.toFixed(1)} m/s`],
    ["Throttle", `${s.throttle} %`],
    ["To target", s.waypointDistance === null ? "-" : `${s.waypointDistance} m`],
  ];
  const dl = $<HTMLDListElement>("status");
  const items = rows.flatMap(([k, v, cls]) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    if (cls) dd.className = cls;
    return [dt, dd];
  });
  // After AGL.
  const terrainLabel = document.createElement("dt");
  terrainLabel.textContent = "Terrain";
  const agl = rows.findIndex(([k]) => k === "AGL");
  items.splice((agl + 1) * 2, 0, terrainLabel, terrainStatus(vehicle, terrain));
  dl.replaceChildren(...items);

  // The compact layout's one line: what's not fine, then mode and state.
  const bar: [string, string?][] = [];
  if (!s.connected) bar.push(["waiting…", "warn"]);
  bar.push([s.mode], s.armed ? ["ARMED", "armed"] : ["disarmed"]);
  bar.push([`${s.satellites} sats`, ["3D fix", "DGPS", "RTK float", "RTK fixed"].includes(s.gps) ? undefined : "warn"]);
  if (s.batteryVolts !== null) bar.push([`${s.batteryVolts.toFixed(1)} V`]);
  if (s.waypointDistance !== null) bar.push([`→ ${s.waypointDistance} m`]);
  $("bar-status").replaceChildren(
    ...bar.map(([text, cls]) => {
      const span = document.createElement("span");
      span.textContent = text;
      if (cls) span.className = cls;
      return span;
    }),
  );
  $("bar-takeoff").hidden = s.armed || !s.connected;

  // Takeoff is for the ground: hidden once armed (flying, or being thrown).
  // Arm and Disarm only when they'd do something; the current mode lit up.
  $("takeoff").hidden = s.armed;
  $<HTMLButtonElement>("arm").disabled = !s.connected || s.armed;
  $<HTMLButtonElement>("disarm").disabled = !s.armed;
  // The sticks and their help only in the modes flown by hand.
  document.body.classList.toggle("autopilot", AUTOPILOT_MODES.includes(s.mode));
  for (const b of $("modes").querySelectorAll<HTMLButtonElement>("button")) {
    b.classList.toggle("active", b.dataset.mode === s.mode);
  }
}

function bindUi(
  vehicle: Vehicle,
  view: View,
  minimap: Minimap,
  groundAt: (lat: number, lon: number) => number,
  currentGimbal: () => { pitch: number; yaw: number } | null,
): void {
  $("takeoff").onclick = () => void vehicle.takeoff();
  $("bar-takeoff").onclick = () => void vehicle.takeoff();
  $("arm").onclick = () => vehicle.arm();
  $("disarm").onclick = (e) => vehicle.disarm((e as MouseEvent).shiftKey);
  const modes = $("modes");
  for (const mode of MODE_BUTTONS) {
    if (MODE[mode] === undefined) continue;
    const b = document.createElement("button");
    b.textContent = mode;
    b.dataset.mode = mode;
    b.onclick = () => vehicle.setMode(mode);
    modes.append(b);
  }

  // Clicking the big view, whichever it is, acts on the place clicked: a
  // left click (or tap) flies there at the target altitude (Goto), if the
  // flight mode takes a target; a right click (or long press) points the
  // gimbal there (Look). Heights are the 3D view's.
  const where = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  const goto = (lat: number, lon: number, height: number) => {
    if (!vehicle.canFlyTo) {
      log(`Can't fly to a place in ${vehicle.status.mode}: switch to GUIDED first`, "warn");
      return;
    }
    vehicle.flyTo(lat, lon);
    view.showTarget(lat, lon, height);
    minimap.target = { lat, lon };
    log(`Flying to ${where({ lat, lon })}`);
  };
  const look = (lat: number, lon: number, height: number) => {
    vehicle.lookAt(lat, lon, height - view.altOffset);
    view.showRoi(lat, lon, height);
    minimap.roi = { lat, lon };
    log(`Pointing the gimbal at ${where({ lat, lon })}`);
  };
  // A tap that closes the drawer doesn't also act (checked before the
  // drawer's own listener closes it).
  let drawerWasOpen = false;
  window.addEventListener(
    "pointerdown",
    () => {
      drawerWasOpen = COMPACT.matches && $("panel").classList.contains("open");
    },
    { capture: true },
  );
  const unlessClosingDrawer = (act: typeof goto) => (lat: number, lon: number, height: number) => {
    if (!drawerWasOpen) act(lat, lon, height);
  };
  const left = unlessClosingDrawer(goto);
  const right = unlessClosingDrawer(look);
  view.onClicks(left, right);
  minimap.onClick = (lat, lon) => left(lat, lon, groundAt(lat, lon));
  minimap.onRightClick = (lat, lon) => right(lat, lon, groundAt(lat, lon));
  // Not also a click on the window around the map (which would swap it).
  $("minimap-in").onclick = (e) => {
    e.stopPropagation();
    minimap.setZoom(minimap.zoom + 1);
  };
  $("minimap-follow").onclick = (e) => {
    e.stopPropagation();
    minimap.follow();
  };
  minimap.onFollowChange = (following) => {
    $("minimap-follow").hidden = following;
  };
  $("minimap-out").onclick = (e) => {
    e.stopPropagation();
    minimap.setZoom(minimap.zoom - 1);
  };

  // Arrows step the gimbal 5 degrees, the centre button
  // returns it to its rest pose (and drops any point of interest), and zoom
  // steps through the gimbal camera's levels.
  const PAN_STEP = 5;
  const ZOOM_STEP = 0.5;
  const ZOOM_MAX = 10;
  const REST = { pitch: -20, yaw: 0 };
  const LIMITS = { pitchMin: -90, pitchMax: 30, yawMin: -180, yawMax: 180 };
  let aim = { ...REST };
  const angles = $("gimbal-angles");
  const showAim = () => {
    angles.innerHTML = `tilt ${aim.pitch}°<br />pan ${aim.yaw}°`;
  };
  const move = (dPitch: number, dYaw: number) => {
    // After pointing at a place, step from where the gimbal is now.
    if (minimap.roi !== null) {
      const g = currentGimbal();
      if (g) aim = { pitch: Math.round(g.pitch), yaw: Math.round(g.yaw) };
    }
    aim = {
      pitch: Math.max(LIMITS.pitchMin, Math.min(LIMITS.pitchMax, aim.pitch + dPitch)),
      yaw: Math.max(LIMITS.yawMin, Math.min(LIMITS.yawMax, aim.yaw + dYaw)),
    };
    view.hideRoi();
    minimap.roi = null;
    vehicle.pointGimbal(aim.pitch, aim.yaw);
    showAim();
  };
  $("gimbal-up").onclick = () => move(PAN_STEP, 0);
  $("gimbal-down").onclick = () => move(-PAN_STEP, 0);
  $("gimbal-left").onclick = () => move(0, -PAN_STEP);
  $("gimbal-right").onclick = () => move(0, PAN_STEP);
  $("gimbal-center").onclick = () => {
    aim = { ...REST };
    view.hideRoi();
    minimap.roi = null;
    vehicle.clearLookAt();
    vehicle.pointGimbal(aim.pitch, aim.yaw);
    showAim();
  };
  showAim();

  const zoomIn = $<HTMLButtonElement>("zoom-in");
  const zoomOut = $<HTMLButtonElement>("zoom-out");
  const zoomLevel = $<HTMLButtonElement>("zoom-level");
  const setZoom = (z: number) => {
    view.zoom = Math.max(1, Math.min(ZOOM_MAX, z));
    zoomLevel.textContent = `${view.zoom.toFixed(1)}×`;
    zoomIn.disabled = view.zoom >= ZOOM_MAX;
    zoomOut.disabled = view.zoom <= 1;
  };
  zoomIn.onclick = () => setZoom(view.zoom + ZOOM_STEP);
  zoomOut.onclick = () => setZoom(view.zoom - ZOOM_STEP);
  zoomLevel.onclick = () => setZoom(1);
  setZoom(1);
}

type ViewName = CameraMode | "map";
const VIEW_LABELS: Record<ViewName, string> = { chase: "Chase", gimbal: "Gimbal", map: "Map" };

/**
 * Three views (chase camera, gimbal camera and the 2D map): one big, the
 * other two in the small windows. Clicking a window swaps its view with the
 * big one.
 */
class Layout {
  main: ViewName = "chase";
  private windows: { el: HTMLElement; canvas: HTMLCanvasElement; label: HTMLElement; view: ViewName }[];

  constructor(private minimap: Minimap) {
    const views: ViewName[] = ["gimbal", "map"];
    this.windows = ["window-1", "window-2"].map((id, i) => {
      const el = $(id);
      return {
        el,
        canvas: el.querySelector("canvas.copy") as HTMLCanvasElement,
        label: el.querySelector(".label") as HTMLElement,
        view: views[i],
      };
    });
    this.windows.forEach((w, i) => {
      w.el.addEventListener("click", () => this.swap(i));
      w.el.addEventListener("contextmenu", (e) => e.preventDefault());
    });
    this.apply();
  }

  private swap(i: number): void {
    const w = this.windows[i];
    [this.main, w.view] = [w.view, this.main];
    this.apply();
  }

  private apply(): void {
    const mapview = $("mapview");
    const bigmap = $("bigmap");
    bigmap.hidden = this.main !== "map";
    if (this.main === "map") bigmap.append(mapview);
    for (const w of this.windows) {
      w.label.textContent = VIEW_LABELS[w.view];
      w.canvas.hidden = w.view === "map";
      if (w.view === "map") w.el.insertBefore(mapview, w.label);
    }
    this.minimap.setZoom(this.minimap.zoom); // redraw at its new size
  }

  /** The camera in the big view, or null while the map is. */
  get mainCamera(): CameraMode | null {
    return this.main === "map" ? null : this.main;
  }

  get cameraWindows(): CameraWindow[] {
    return this.windows
      .filter((w) => w.view !== "map")
      .map((w) => ({ mode: w.view as CameraMode, canvas: w.canvas }));
  }
}

/** The settings button's menu: the MAVLink inspector, the parameter editor, the script editor and About. */
function bindSettings(vehicle: Vehicle, sitl: Sitl): void {
  const button = $("settings");
  const menu = $<HTMLMenuElement>("settings-menu");
  // The script editor loads when first opened; until then keep the
  // messages its console would have shown.
  const backlog: [string, LogLevel, Date][] = [];
  const collect = (text: string, level: LogLevel) => {
    backlog.push([text, level, new Date()]);
    if (backlog.length > SCRIPT_BACKLOG) backlog.shift();
  };
  vehicle.textListeners.add(collect);
  let scripts: Promise<{ toggle(): void }> | null = null;
  const tools: Record<string, { toggle(): void }> = {
    inspector: new Inspector(vehicle),
    params: new ParamEditor(vehicle),
    scripts: {
      toggle() {
        scripts ??= import("./script-editor").then(({ ScriptEditor }) => {
          vehicle.textListeners.delete(collect);
          return new ScriptEditor(vehicle, sitl, backlog);
        });
        scripts.then((editor) => editor.toggle()).catch((e) => {
          scripts = null;
          log(`Couldn't load the script editor: ${e}`, "error");
        });
      },
    },
    about: new About(),
  };
  button.onclick = (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
  };
  menu.onclick = (e) => {
    const tool = (e.target as HTMLElement).closest("button")?.dataset.open;
    if (tool) tools[tool].toggle();
    menu.hidden = true;
  };
  window.addEventListener("pointerdown", (e) => {
    if (!menu.contains(e.target as Node) && e.target !== button && !button.contains(e.target as Node)) menu.hidden = true;
  });
}

/**
 * Flies with the keyboard, or the on-screen sticks on touch screens, through
 * the vehicle's RC overrides.
 */
function bindSticks(vehicle: Vehicle): void {
  const touch = new TouchSticks($("stick-left"), $("stick-right"));
  const held = new Set<string>();
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "w", "s"];
  // Not while typing in a text box (or the script editor) or choosing in a dropdown.
  const typing = (e: KeyboardEvent) =>
    (e.target instanceof HTMLInputElement && e.target.type !== "range" && e.target.type !== "checkbox") ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLTextAreaElement ||
    (e.target instanceof HTMLElement && e.target.isContentEditable);
  window.addEventListener("keydown", (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!keys.includes(k) || typing(e)) return;
    held.add(k);
    e.preventDefault();
  });
  window.addEventListener("keyup", (e) => held.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  window.addEventListener("blur", () => held.clear());
  const throttleLabels = document.querySelectorAll<HTMLElement>(".stick-throttle");
  const dt = 0.05;
  // Sticks move towards the held keys (and back to centre) over ~0.25 s;
  // throttle moves while W/S is held and stays put.
  const towards = (v: number, target: number) => v + Math.max(-dt * 4, Math.min(dt * 4, target - v));
  setInterval(() => {
    const axis = (neg: string, pos: string) => (held.has(pos) ? 1 : 0) - (held.has(neg) ? 1 : 0);
    const s = vehicle.sticks;
    // A finger on the stick wins over the keys.
    if (touch.attitude) {
      s.roll = touch.attitude.roll;
      s.pitch = touch.attitude.pitch;
    } else {
      s.roll = towards(s.roll, axis("ArrowLeft", "ArrowRight"));
      s.pitch = towards(s.pitch, axis("ArrowUp", "ArrowDown"));
    }
    s.throttle = touch.takeThrottle() ?? Math.max(0, Math.min(1, s.throttle + axis("s", "w") * dt * 0.5));
    touch.showThrottle(s.throttle);
    for (const l of throttleLabels) l.textContent = `${Math.round(s.throttle * 100)} %`;
  }, dt * 1000);
  setInterval(() => vehicle.sendSticks(), 100);
}

/**
 * Under the overlay's message: if parameters changed in the editor or Lua
 * scripts are applied at start (and so might be why ArduPlane stopped),
 * buttons that forget the parameters or disable the scripts and reload,
 * since the overlay covers the editors.
 */
function offerParamReset(): void {
  const changed = Object.keys(savedParams()).length;
  if (changed) {
    const button = document.createElement("button");
    button.textContent = `Forget ${changed} changed parameter${changed === 1 ? "" : "s"} and reload`;
    button.onclick = () => {
      clearSavedParams();
      location.reload();
    };
    overlay.append(button);
  }
  const scripts = Object.keys(startupScriptFiles()).length;
  if (scripts) {
    const button = document.createElement("button");
    button.textContent = `Disable ${scripts} Lua script${scripts === 1 ? "" : "s"} and reload`;
    button.onclick = () => {
      disableAllScripts();
      location.reload();
    };
    overlay.append(button);
  }
}

/**
 * In the compact layout the panel is a drawer: the bar's menu button opens
 * it, and its close button or a tap outside it closes it.
 */
function bindDrawer(): void {
  const panel = $("panel");
  const open = $("bar-open");
  const setOpen = (o: boolean) => {
    panel.classList.toggle("open", o);
    open.setAttribute("aria-expanded", String(o));
  };
  open.onclick = () => setOpen(!panel.classList.contains("open"));
  $("panel-close").onclick = () => setOpen(false);
  window.addEventListener("pointerdown", (e) => {
    const t = e.target as Node;
    // Not when tapping a dialog the panel opened.
    if (!COMPACT.matches || panel.contains(t) || open.contains(t)) return;
    if ((t as Element).closest?.(".dialog")) return;
    setOpen(false);
  });
  setOpen(false);
}

/** The controls help stays open or closed across reloads. */
function rememberControlsOpen(): void {
  const help = $<HTMLDetailsElement>("controls");
  try {
    if (localStorage.getItem("controls-closed") === "1") help.open = false;
  } catch {}
  help.addEventListener("toggle", () => {
    try {
      localStorage.setItem("controls-closed", help.open ? "0" : "1");
    } catch {}
  });
}

async function main(): Promise<void> {
  rememberControlsOpen();
  bindDrawer();
  // ?reset forgets the parameters changed in the editor.
  const url = new URL(location.href);
  if (url.searchParams.has("reset")) {
    clearSavedParams();
    url.searchParams.delete("reset");
    history.replaceState(null, "", url);
  }
  if (!(await ensureIsolated())) {
    overlay.textContent =
      "SITL needs SharedArrayBuffer, which needs a cross-origin isolated page, and this " +
      "browser didn't allow it: it needs service workers (not private browsing, and HTTPS or " +
      "localhost) and COEP credentialless (Chrome, Edge or Firefox; not Safari yet).";
    return;
  }
  const home = homeFromUrl();
  const view = new View($("map"));
  if (import.meta.env.DEV) Object.assign(window, { webSitl: { view } });
  overlay.textContent = "Loading the map…";
  const { groundAlt, warning } = await view.load(
    {
      googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
      cesiumIonToken: import.meta.env.VITE_CESIUM_ION_TOKEN,
    },
    home.lat,
    home.lon,
  );
  await view.addAircraft();

  // SITL's altitudes are above mean sea level, from the terrain data (which
  // its simulated ground follows); the 3D view's are its own (3D tiles:
  // above the ellipsoid). Draw SITL shifted so that the start point's
  // terrain height lands on the view's ground there.
  const terrain = new Terrain();
  let terrainHome = 0;
  let terrainOk = true;
  overlay.textContent = "Loading terrain…";
  try {
    terrainHome = await terrain.elevationAsync(home.lat, home.lon);
  } catch (e) {
    terrainOk = false;
    console.warn(e);
  }
  view.altOffset = groundAlt - terrainHome;
  const homeAlt = terrainHome + GROUND_CLEARANCE_M;
  overlay.textContent = "Starting ArduPlane…";
  let sitl: Sitl;
  try {
    sitl = await startSitl(
      { ...home, alt: homeAlt },
      (line) => console.debug("[ardupilot]", line),
      savedParamsFile(),
      startupScriptFiles(),
    );
  } catch (e) {
    overlay.textContent = `ArduPlane failed to start: ${e}`;
    offerParamReset();
    throw e;
  }
  overlay.hidden = true;
  if (warning) log(warning, "warn");
  const changed = Object.keys(savedParams()).length;
  if (changed) log(`${changed} parameter${changed === 1 ? "" : "s"} changed in the editor applied`);
  const scripts = Object.keys(startupScriptFiles());
  if (scripts.length) log(`Lua scripts loaded at start: ${scripts.join(", ")}`);
  if (!terrainOk) log("No terrain data (AWS Terrain Tiles unreachable): flat ground", "warn");
  log(`ArduPlane started at ${home.lat.toFixed(5)}, ${home.lon.toFixed(5)}, ground ${terrainHome.toFixed(1)} m above sea level`);

  const vehicle = new Vehicle((frame) => sitl.write(frame), log, terrainOk ? terrain : null);
  const minimap = new Minimap($("minimap-canvas"));
  minimap.home = home;
  // Terrain height at a place (above sea level); the start's until its tile is in, or without terrain.
  const terrainAt = (lat: number, lon: number) => (terrainOk ? terrain.elevation(lat, lon) : undefined) ?? terrainHome;
  // A place's ground in the 3D view's heights, for the minimap (whose places have no height).
  const groundAt = (lat: number, lon: number) => terrainAt(lat, lon) + view.altOffset;
  const layout = new Layout(minimap);
  bindUi(vehicle, view, minimap, groundAt, () => {
    try {
      return sitl.state()?.gimbal ?? null;
    } catch {
      return null;
    }
  });
  bindSticks(vehicle);
  bindSettings(vehicle, sitl);
  if (import.meta.env.DEV) Object.assign(window, { webSitl: { view, vehicle, sitl } });

  let alive = true;
  const stop = (e: unknown) => {
    if (!alive) return;
    alive = false;
    console.error(e);
    overlay.textContent = "ArduPlane stopped (it can't reboot in a browser). Reload the page to restart it.";
    offerParamReset();
    overlay.hidden = false;
  };
  setInterval(() => {
    if (!alive) return;
    try {
      vehicle.receive(sitl.read());
    } catch (e) {
      stop(e);
    }
  }, 10);
  setInterval(() => alive && vehicle.tick(), 1000);
  const targets = new Targets($("targets"), vehicle, log);
  setInterval(() => {
    renderStatus(vehicle, terrainOk ? terrain : null);
    targets.render();
  }, 250);

  const hud = $<HTMLCanvasElement>("hud");
  // Our own render loop from here on: View.render draws the big view and
  // the small windows' cameras from the same scene.
  view.viewer.useDefaultRenderLoop = false;
  // Even motion from frame to frame (see interpolate.ts).
  const smooth = new StateInterpolator();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    let state = null;
    if (alive) {
      try {
        state = sitl.state();
      } catch (e) {
        stop(e);
      }
    }
    if (state !== null) state = smooth.next(state, now);
    view.render(state, layout.mainCamera, layout.cameraWindows);
    if (state === null) return;
    minimap.update({ lat: state.lat, lon: state.lon }, state.yaw);
    drawHud(hud, {
      roll: state.roll,
      pitch: state.pitch,
      heading: state.yaw,
      airspeed: state.airspeed,
      altitude: state.alt - terrainAt(state.lat, state.lon),
      minimal: COMPACT.matches,
    });
  };
  requestAnimationFrame(frame);
}

void main();
