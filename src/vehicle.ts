// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// A minimal ground station's view of the vehicle over MAVLink: what it
// reports, and the commands the UI sends.

import { Encoder, Parser, type Received } from "./mavlink/codec";
import type { Messages } from "./mavlink/messages";
import type { Terrain } from "./terrain";

const GCS_SYSTEM_ID = 255;
const GCS_COMPONENT_ID = 190; // MAV_COMP_ID_MISSIONPLANNER
const TARGET_SYSTEM = 1;
const TARGET_COMPONENT = 1;

const MAV_MODE_FLAG_SAFETY_ARMED = 128;
const MAV_MODE_FLAG_CUSTOM_MODE_ENABLED = 1;
const MAV_FRAME_GLOBAL_INT = 5;
const MAV_FRAME_GLOBAL_RELATIVE_ALT_INT = 6;
const MAV_FRAME_GLOBAL_TERRAIN_ALT_INT = 11;
const EARTH_RADIUS = 6378100; // as AP_Terrain and MAVProxy use
const MISSING_PARAMS_BATCH = 10;
/** The servo output that fires SITL's launcher. */
const LAUNCH_SERVO = 7;
const MISSING_PARAMS_TIMEOUT_MS = 500;
/** STATUSTEXT's text length; longer texts come in chunks. */
const STATUSTEXT_CHUNK = 50;

const MAV_CMD = {
  DO_SET_MODE: 176,
  DO_SET_SERVO: 183,
  DO_CHANGE_ALTITUDE: 186,
  DO_REPOSITION: 192,
  DO_SET_ROI_LOCATION: 195,
  DO_SET_ROI_NONE: 197,
  COMPONENT_ARM_DISARM: 400,
  SET_MESSAGE_INTERVAL: 511,
  DO_GIMBAL_MANAGER_PITCHYAW: 1000,
  SCRIPTING: 42701,
} as const;

/** MAV_CMD_SCRIPTING's param1 (SCRIPTING_CMD). */
const SCRIPTING_CMD_STOP = 2;
const SCRIPTING_CMD_STOP_AND_RESTART = 3;

/** ArduPlane flight modes (custom_mode). */
export const PLANE_MODES: Record<number, string> = {
  0: "MANUAL",
  1: "CIRCLE",
  2: "STABILIZE",
  3: "TRAINING",
  4: "ACRO",
  5: "FBWA",
  6: "FBWB",
  7: "CRUISE",
  8: "AUTOTUNE",
  10: "AUTO",
  11: "RTL",
  12: "LOITER",
  13: "TAKEOFF",
  14: "AVOID_ADSB",
  15: "GUIDED",
  24: "THERMAL",
  26: "AUTOLAND",
};
export const MODE = Object.fromEntries(
  Object.entries(PLANE_MODES).map(([k, v]) => [v, Number(k)]),
) as Record<string, number>;

/** The modes in which ArduPilot flies to a target altitude and airspeed by itself. */
export const AUTOPILOT_MODES: readonly string[] = ["GUIDED", "LOITER", "CIRCLE", "RTL", "TAKEOFF"];
/** The lowest height flyTo picks by itself. */
const MIN_FLY_TO_ALT = 30;
/** How long ArduPilot may take to report a target altitude just sent. */
const TARGET_REPORT_MS = 1500;
/** How far the reported target altitude may be off the one sent: its terrain grid is coarser than ours. */
const TARGET_TOLERANCE_M = 5;

const MAV_RESULT = ["ACCEPTED", "TEMPORARILY_REJECTED", "DENIED", "UNSUPPORTED", "FAILED", "IN_PROGRESS", "CANCELLED"];
const COMMAND_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(MAV_CMD).map(([k, v]) => [v, k]),
);

const GPS_FIX = ["no GPS", "no fix", "no fix", "2D fix", "3D fix", "DGPS", "RTK float", "RTK fixed"];

/** Messages to have SITL stream, with rates in Hz. */
const STREAMS: [keyof Messages, number, number][] = [
  ["ATTITUDE", 30, 20],
  ["GLOBAL_POSITION_INT", 33, 10],
  ["VFR_HUD", 74, 5],
  ["SYS_STATUS", 1, 2],
  ["GPS_RAW_INT", 24, 2],
  ["NAV_CONTROLLER_OUTPUT", 62, 4],
  ["HOME_POSITION", 242, 0.5],
  ["POSITION_TARGET_GLOBAL_INT", 87, 2],
  ["GIMBAL_DEVICE_ATTITUDE_STATUS", 285, 5],
  ["TERRAIN_REPORT", 136, 2],
];

export interface VehicleStatus {
  connected: boolean;
  armed: boolean;
  mode: string;
  gps: string;
  satellites: number;
  batteryVolts: number | null;
  airspeed: number;
  groundspeed: number;
  altitudeRel: number;
  heading: number;
  throttle: number;
  climb: number;
  waypointDistance: number | null;
  home: { lat: number; lon: number; alt: number } | null;
  /** Where ArduPilot is flying to (altitude above mean sea level). */
  target: { lat: number; lon: number; alt: number } | null;
  /** Height above the terrain under the vehicle, from ArduPilot's terrain data. */
  agl: number | null;
  /** Terrain grid blocks ArduPilot has loaded and is still waiting for. */
  terrainLoaded: number;
  terrainPending: number;
  /** Terrain blocks this GCS has sent ArduPilot. */
  terrainSent: number;
}

export type LogLevel = "info" | "warn" | "error";

/** A parameter as ArduPilot reported it. */
export interface Param {
  name: string;
  value: number;
  /** MAV_PARAM_TYPE (1-8 integers of various sizes, 9 float). */
  type: number;
  index: number;
}

export class Vehicle {
  status: VehicleStatus = {
    connected: false,
    armed: false,
    mode: "-",
    gps: "-",
    satellites: 0,
    batteryVolts: null,
    airspeed: 0,
    groundspeed: 0,
    altitudeRel: 0,
    heading: 0,
    throttle: 0,
    climb: 0,
    waypointDistance: null,
    home: null,
    target: null,
    agl: null,
    terrainLoaded: 0,
    terrainPending: 0,
    terrainSent: 0,
  };
  private parser = new Parser();
  private encoder = new Encoder(GCS_SYSTEM_ID, GCS_COMPONENT_ID);
  private lastHeartbeatMs = 0;
  private streamsRequested = false;
  /** Called with every message received (the MAVLink inspector). */
  readonly taps = new Set<(msg: Received) => void>();
  /** Parameters by name, as ArduPilot last reported them. */
  readonly params = new Map<string, Param>();
  /** How many parameters ArduPilot has (0 until the first PARAM_VALUE). */
  paramCount = 0;
  /** Called with each PARAM_VALUE. */
  readonly paramListeners = new Set<(p: Param) => void>();
  /** Called with each STATUSTEXT, chunks joined (the script editor's console). */
  readonly textListeners = new Set<(text: string, level: LogLevel) => void>();
  /** A long STATUSTEXT's chunks so far. */
  private chunks: { id: number; severity: number; text: string } | null = null;

  constructor(
    private send: (frame: Uint8Array) => void,
    private log: (text: string, level: LogLevel) => void,
    private terrain: Terrain | null = null,
  ) {}

  /** Feed bytes from the autopilot. */
  receive(data: Uint8Array): void {
    for (const msg of this.parser.push(data)) {
      this.handle(msg);
      for (const tap of this.taps) tap(msg);
    }
  }

  /**
   * Sticks, sent as RC overrides on channels 1-3 (roll, pitch, throttle):
   * -1..1, throttle 0..1. Pitch positive is stick back (nose up). There's
   * no rudder (the plane has elevons), so channel 4 is left alone.
   */
  sticks = { roll: 0, pitch: 0, throttle: 0 };

  /** Call about ten times a second: sends the sticks. */
  sendSticks(): void {
    if (!this.status.connected) return;
    const pwm = (v: number) => Math.round(1500 + 500 * Math.max(-1, Math.min(1, v)));
    this.sendMessage("RC_CHANNELS_OVERRIDE", {
      targetSystem: TARGET_SYSTEM,
      targetComponent: TARGET_COMPONENT,
      chan1Raw: pwm(this.sticks.roll),
      // ArduPlane's pitch channel is high for nose up (stick back).
      chan2Raw: pwm(this.sticks.pitch),
      chan3Raw: Math.round(1000 + 1000 * Math.max(0, Math.min(1, this.sticks.throttle))),
      // Channels 4-8 left alone (UINT16_MAX); 9-18 are 0 = ignored.
      chan4Raw: 0xffff,
      chan5Raw: 0xffff,
      chan6Raw: 0xffff,
      chan7Raw: 0xffff,
      chan8Raw: 0xffff,
    });
  }

  /** Call about once a second: GCS heartbeat and link timeout. */
  tick(): void {
    this.sendMessage("HEARTBEAT", { type: 6, autopilot: 8, baseMode: 0, mavlinkVersion: 3 });
    if (this.status.connected && performance.now() - this.lastHeartbeatMs > 3000) {
      this.status.connected = false;
      this.log("Lost link to the autopilot", "warn");
    }
  }

  private handle(msg: Received): void {
    if (msg.systemId !== TARGET_SYSTEM) return;
    const s = this.status;
    switch (msg.name) {
      case "HEARTBEAT": {
        const m = msg.message as Messages["HEARTBEAT"];
        if (msg.componentId !== TARGET_COMPONENT) return;
        this.lastHeartbeatMs = performance.now();
        if (!s.connected) {
          s.connected = true;
          this.log("Connected to ArduPlane", "info");
        }
        if (!this.streamsRequested) {
          this.streamsRequested = true;
          for (const [, id, hz] of STREAMS) {
            this.command(MAV_CMD.SET_MESSAGE_INTERVAL, [id, 1e6 / hz]);
          }
        }
        const armed = (m.baseMode & MAV_MODE_FLAG_SAFETY_ARMED) !== 0;
        if (armed !== s.armed) this.log(armed ? "Armed" : "Disarmed", "info");
        s.armed = armed;
        const mode = PLANE_MODES[m.customMode] ?? `MODE ${m.customMode}`;
        if (mode !== s.mode) {
          if (s.mode !== "-") this.log(`Mode ${mode}`, "info");
          s.target = null;
          if (this.sentAltitude?.mode !== mode) this.sentAltitude = null;
        }
        s.mode = mode;
        break;
      }
      case "SYS_STATUS": {
        const m = msg.message as Messages["SYS_STATUS"];
        s.batteryVolts = m.voltageBattery === 0xffff ? null : m.voltageBattery / 1000;
        break;
      }
      case "GPS_RAW_INT": {
        const m = msg.message as Messages["GPS_RAW_INT"];
        s.gps = GPS_FIX[m.fixType] ?? `fix ${m.fixType}`;
        s.satellites = m.satellitesVisible;
        break;
      }
      case "GLOBAL_POSITION_INT": {
        const m = msg.message as Messages["GLOBAL_POSITION_INT"];
        s.altitudeRel = m.relativeAlt / 1000;
        if (m.hdg !== 0xffff) s.heading = m.hdg / 100;
        break;
      }
      case "VFR_HUD": {
        const m = msg.message as Messages["VFR_HUD"];
        s.airspeed = m.airspeed;
        s.groundspeed = m.groundspeed;
        s.throttle = m.throttle;
        s.climb = m.climb;
        break;
      }
      case "NAV_CONTROLLER_OUTPUT": {
        const m = msg.message as Messages["NAV_CONTROLLER_OUTPUT"];
        s.waypointDistance = m.wpDist;
        break;
      }
      case "HOME_POSITION": {
        const m = msg.message as Messages["HOME_POSITION"];
        s.home = { lat: m.latitude / 1e7, lon: m.longitude / 1e7, alt: m.altitude / 1000 };
        break;
      }
      case "POSITION_TARGET_GLOBAL_INT": {
        const m = msg.message as Messages["POSITION_TARGET_GLOBAL_INT"];
        s.target = { lat: m.latInt / 1e7, lon: m.lonInt / 1e7, alt: m.alt };
        break;
      }
      case "TERRAIN_REQUEST": {
        void this.sendTerrain(msg.message as Messages["TERRAIN_REQUEST"]);
        break;
      }
      case "TERRAIN_REPORT": {
        const m = msg.message as Messages["TERRAIN_REPORT"];
        // spacing 0: no terrain data under the vehicle yet.
        s.agl = m.spacing === 0 ? null : m.currentHeight;
        s.terrainLoaded = m.loaded;
        s.terrainPending = m.pending;
        break;
      }
      case "PARAM_VALUE": {
        const m = msg.message as Messages["PARAM_VALUE"];
        const p: Param = { name: m.paramId, value: m.paramValue, type: m.paramType, index: m.paramIndex };
        this.params.set(p.name, p);
        this.paramCount = m.paramCount;
        for (const l of this.paramListeners) l(p);
        break;
      }
      case "STATUSTEXT": {
        const m = msg.message as Messages["STATUSTEXT"];
        // Texts longer than one message come in 50-character chunks with
        // the same nonzero id; the last is shorter (maybe empty).
        if (this.chunks !== null && this.chunks.id !== m.id) this.flushText();
        if (m.id === 0) {
          this.showText(m.text, m.severity);
        } else {
          this.chunks ??= { id: m.id, severity: m.severity, text: "" };
          this.chunks.text += m.text;
          if (m.text.length < STATUSTEXT_CHUNK) this.flushText();
        }
        break;
      }
      case "COMMAND_ACK": {
        const m = msg.message as Messages["COMMAND_ACK"];
        const name = COMMAND_NAMES[m.command];
        if (name === undefined || (m.command === MAV_CMD.SET_MESSAGE_INTERVAL && m.result === 0)) return;
        const result = MAV_RESULT[m.result] ?? String(m.result);
        this.log(`${name}: ${result}`, m.result === 0 ? "info" : "warn");
        break;
      }
    }
  }

  /**
   * Answers ArduPilot's request for a terrain grid: 8x7 blocks of 4x4 heights
   * at grid_spacing metres from its south-west corner, one TERRAIN_DATA per
   * block the mask asks for (as MAVProxy's terrain module does).
   */
  private async sendTerrain(req: Messages["TERRAIN_REQUEST"]): Promise<void> {
    const terrain = this.terrain;
    if (terrain === null) return;
    const lat0 = req.lat * 1e-7;
    const lon0 = req.lon * 1e-7;
    const offset = (lat: number, lon: number, north: number, east: number) => ({
      lat: lat + (north / EARTH_RADIUS) * (180 / Math.PI),
      lon: lon + (east / (EARTH_RADIUS * Math.cos((lat * Math.PI) / 180))) * (180 / Math.PI),
    });
    for (let bit = 0; bit < 56; bit++) {
      if ((req.mask & (1n << BigInt(bit))) === 0n) continue;
      const blockSpacing = req.gridSpacing * 4;
      const block = offset(lat0, lon0, blockSpacing * Math.floor(bit / 8), blockSpacing * (bit % 8));
      const data: number[] = [];
      try {
        for (let i = 0; i < 16; i++) {
          const p = offset(block.lat, block.lon, req.gridSpacing * Math.floor(i / 4), req.gridSpacing * (i % 4));
          data.push(Math.round(await terrain.elevationAsync(p.lat, p.lon)));
        }
      } catch (e) {
        this.log(`No terrain data: ${e}`, "warn");
        return;
      }
      this.sendMessage("TERRAIN_DATA", {
        lat: req.lat,
        lon: req.lon,
        gridSpacing: req.gridSpacing,
        gridbit: bit,
        data,
      });
      this.status.terrainSent++;
    }
  }

  private flushText(): void {
    if (this.chunks === null) return;
    const { text, severity } = this.chunks;
    this.chunks = null;
    this.showText(text, severity);
  }

  private showText(text: string, severity: number): void {
    // MAV_SEVERITY: 0-3 error, 4 warning, 5+ info.
    const level: LogLevel = severity <= 3 ? "error" : severity === 4 ? "warn" : "info";
    this.log(text, level);
    for (const l of this.textListeners) l(text, level);
  }

  private sendMessage<N extends keyof Messages>(name: N, message: Partial<Messages[N]>): void {
    this.send(this.encoder.encode(name, message));
  }

  private command(cmd: number, params: number[]): void {
    const p = [...params, 0, 0, 0, 0, 0, 0, 0];
    this.sendMessage("COMMAND_LONG", {
      targetSystem: TARGET_SYSTEM,
      targetComponent: TARGET_COMPONENT,
      command: cmd,
      confirmation: 0,
      param1: p[0],
      param2: p[1],
      param3: p[2],
      param4: p[3],
      param5: p[4],
      param6: p[5],
      param7: p[6],
    });
  }

  private commandInt(
    cmd: number,
    frame: number,
    params: [number, number, number, number],
    lat: number,
    lon: number,
    alt: number,
  ): void {
    this.sendMessage("COMMAND_INT", {
      targetSystem: TARGET_SYSTEM,
      targetComponent: TARGET_COMPONENT,
      command: cmd,
      frame,
      current: 0,
      autocontinue: 0,
      param1: params[0],
      param2: params[1],
      param3: params[2],
      param4: params[3],
      x: Math.round(lat * 1e7),
      y: Math.round(lon * 1e7),
      z: alt,
    });
  }

  /** Asks for every parameter (they arrive as PARAM_VALUEs). */
  requestParams(): void {
    this.sendMessage("PARAM_REQUEST_LIST", { targetSystem: TARGET_SYSTEM, targetComponent: TARGET_COMPONENT });
  }

  /** Asks for one parameter (it arrives as a PARAM_VALUE). */
  requestParam(name: string): void {
    this.sendMessage("PARAM_REQUEST_READ", {
      targetSystem: TARGET_SYSTEM,
      targetComponent: TARGET_COMPONENT,
      paramId: name,
      paramIndex: -1,
    });
  }

  private fetchingMissing = false;

  /**
   * Asks for the parameters we haven't got yet, by index, a few at a time,
   * each batch once the last one is answered (or after a timeout): ArduPilot
   * queues only a handful of these requests and drops the rest. Two passes.
   */
  async requestMissingParams(): Promise<void> {
    if (this.fetchingMissing) return;
    this.fetchingMissing = true;
    const have = () => new Set([...this.params.values()].map((p) => p.index));
    try {
      for (let pass = 0; pass < 2; pass++) {
        const got = have();
        const missing = Array.from({ length: this.paramCount }, (_, i) => i).filter((i) => !got.has(i));
        for (let at = 0; at < missing.length; at += MISSING_PARAMS_BATCH) {
          const batch = missing.slice(at, at + MISSING_PARAMS_BATCH);
          for (const i of batch) {
            this.sendMessage("PARAM_REQUEST_READ", {
              targetSystem: TARGET_SYSTEM,
              targetComponent: TARGET_COMPONENT,
              paramId: "",
              paramIndex: i,
            });
          }
          const deadline = performance.now() + MISSING_PARAMS_TIMEOUT_MS;
          while (performance.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
            const now = have();
            if (batch.every((i) => now.has(i))) break;
          }
        }
      }
    } finally {
      this.fetchingMissing = false;
    }
  }

  /**
   * Sets a parameter; resolves with its new value when ArduPilot reports it
   * (a PARAM_VALUE with the value sent: others, e.g. from a parameter
   * download still running, don't count), or rejects after a few tries.
   */
  setParam(name: string, value: number): Promise<number> {
    const type = this.params.get(name)?.type ?? 9;
    // PARAM_VALUE carries a float32: compare at that precision, and integers as integers.
    const sent = type === 9 ? Math.fround(value) : Math.round(value);
    const matches = (v: number) => (type === 9 ? Math.fround(v) === sent : Math.round(v) === sent);
    return new Promise((resolve, reject) => {
      let tries = 0;
      const send = () =>
        this.sendMessage("PARAM_SET", {
          targetSystem: TARGET_SYSTEM,
          targetComponent: TARGET_COMPONENT,
          paramId: name,
          paramValue: value,
          paramType: type,
        });
      const listener = (p: Param) => {
        if (p.name !== name || !matches(p.value)) return;
        clearInterval(timer);
        this.paramListeners.delete(listener);
        resolve(p.value);
      };
      const timer = setInterval(() => {
        if (++tries >= 3) {
          clearInterval(timer);
          this.paramListeners.delete(listener);
          const now = this.params.get(name)?.value;
          reject(new Error(`ArduPilot didn't set ${name} to ${value}${now === undefined ? "" : ` (it has ${now})`}`));
        } else {
          send();
        }
      }, 1000);
      this.paramListeners.add(listener);
      send();
    });
  }

  arm(): void {
    this.command(MAV_CMD.COMPONENT_ARM_DISARM, [1]);
  }

  disarm(force = false): void {
    // 21196 forces a disarm in flight.
    this.command(MAV_CMD.COMPONENT_ARM_DISARM, [0, force ? 21196 : 0]);
  }

  setMode(mode: string): void {
    const number = MODE[mode];
    if (number === undefined) throw new Error(`unknown mode ${mode}`);
    this.sentAltitude = null; // modes start with a target of their own
    this.command(MAV_CMD.DO_SET_MODE, [MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, number]);
  }

  /**
   * Takeoff mode, arm, then throw it (SITL's -throw launcher, on servo 7):
   * it climbs out to TKOFF_ALT and loiters there.
   */
  async takeoff(): Promise<void> {
    this.setMode("TAKEOFF");
    this.arm();
    const deadline = performance.now() + 3000;
    while (!this.status.armed && performance.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (!this.status.armed) {
      this.log("Not armed: not throwing it", "warn");
      return;
    }
    this.log("Throwing it", "info");
    this.command(MAV_CMD.DO_SET_SERVO, [LAUNCH_SERVO, 2000]);
    await new Promise((r) => setTimeout(r, 1000));
    this.command(MAV_CMD.DO_SET_SERVO, [LAUNCH_SERVO, 1000]);
  }

  /** The target altitude last sent, and the mode it's for. */
  private sentAltitude: { alt: number; mode: string; at: number } | null = null;

  /** Height above the terrain, or above home without terrain data. Target altitudes are the same. */
  get height(): number {
    return this.status.agl ?? this.status.altitudeRel;
  }

  private get altitudeFrame(): number {
    return this.status.agl !== null ? MAV_FRAME_GLOBAL_TERRAIN_ALT_INT : MAV_FRAME_GLOBAL_RELATIVE_ALT_INT;
  }

  /** The altitude ArduPilot is flying to, as `height`; null if there's none or it isn't known. */
  targetAltitude(): number | null {
    const { target, agl, home, mode } = this.status;
    if (!AUTOPILOT_MODES.includes(mode)) return null;
    const sent = this.sentAltitude?.mode === mode ? this.sentAltitude : null;
    if (sent && performance.now() - sent.at < TARGET_REPORT_MS) return sent.alt;
    if (target === null) return null;
    const ground = agl !== null ? this.terrain?.elevation(target.lat, target.lon) : home?.alt;
    if (ground === undefined) return sent?.alt ?? null;
    const reported = target.alt - ground;
    return sent && Math.abs(sent.alt - reported) < TARGET_TOLERANCE_M ? sent.alt : reported;
  }

  /** Changes the altitude ArduPilot is flying to in the current mode (as `height`). */
  changeAltitude(alt: number): void {
    this.sentAltitude = { alt, mode: this.status.mode, at: performance.now() };
    this.commandInt(MAV_CMD.DO_CHANGE_ALTITUDE, this.altitudeFrame, [alt, this.altitudeFrame, 0, 0], 0, 0, 0);
  }

  /** Whether the current mode takes a place to fly to (ArduPlane: only guided does). */
  get canFlyTo(): boolean {
    return this.status.mode === "GUIDED";
  }

  /**
   * Fly to a point (in guided mode only, see canFlyTo), at the target altitude if there is one,
   * else at the current height but at least 30 m.
   */
  flyTo(lat: number, lon: number): void {
    const sent = this.sentAltitude?.mode === this.status.mode;
    const target = this.targetAltitude() ?? this.height;
    // Lower only if asked for.
    const alt = sent ? target : Math.max(target, MIN_FLY_TO_ALT);
    this.sentAltitude = { alt, mode: "GUIDED", at: performance.now() };
    const frame = this.altitudeFrame;
    // param2 0: don't switch to guided; in other modes ArduPlane refuses.
    this.commandInt(MAV_CMD.DO_REPOSITION, frame, [-1, 0, 0, NaN], lat, lon, alt);
  }

  /** Point the gimbal at a location (altitude above mean sea level). */
  lookAt(lat: number, lon: number, alt: number): void {
    this.commandInt(MAV_CMD.DO_SET_ROI_LOCATION, MAV_FRAME_GLOBAL_INT, [0, 0, 0, 0], lat, lon, alt);
  }

  clearLookAt(): void {
    this.command(MAV_CMD.DO_SET_ROI_NONE, [0]);
  }

  /** Gimbal pitch (up positive) and yaw (right positive, from the nose), degrees. */
  pointGimbal(pitch: number, yaw: number): void {
    this.command(MAV_CMD.DO_GIMBAL_MANAGER_PITCHYAW, [pitch, yaw, NaN, NaN, 0, 0, 0]);
  }

  /** Stops all Lua scripts and loads them again from the scripts directory. */
  restartScripts(): void {
    this.command(MAV_CMD.SCRIPTING, [SCRIPTING_CMD_STOP_AND_RESTART]);
  }

  /** Stops all Lua scripts (until restartScripts). */
  stopScripts(): void {
    this.command(MAV_CMD.SCRIPTING, [SCRIPTING_CMD_STOP]);
  }
}
