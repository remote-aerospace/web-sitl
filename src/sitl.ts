// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// ArduPlane SITL compiled to WebAssembly (ArduPilot's wasm board, built by
// scripts/build-ardupilot.sh into public/ardupilot/). Its main loop runs in
// a Web Worker thread; this thread talks to it through SERIAL0's in-memory
// ring buffers and reads the simulated vehicle's state for drawing.

import params from "./sitl.parm?raw";

interface ArduPilotModule {
  HEAPU8: Uint8Array;
  FS: {
    writeFile(path: string, data: string): void;
    mkdir(path: string): void;
    readdir(path: string): string[];
    unlink(path: string): void;
    analyzePath(path: string): { exists: boolean };
  };
  cwrap(name: string, ret: string | null, args: string[]): (...args: number[]) => number;
}

type CreateModule = (options: Record<string, unknown>) => Promise<ArduPilotModule>;

export interface Home {
  lat: number;
  lon: number;
  /** Ground altitude, metres. */
  alt: number;
  /** Heading the vehicle starts facing, degrees from north. */
  heading: number;
}

/** The simulated vehicle, straight from the physics model. */
export interface SimState {
  timeBootMs: number;
  lat: number;
  lon: number;
  alt: number;
  /** Vehicle attitude, degrees (NED: roll right, pitch up, yaw from north). */
  roll: number;
  pitch: number;
  yaw: number;
  /** Gimbal angles relative to the vehicle, degrees; null without a gimbal. */
  gimbal: { roll: number; pitch: number; yaw: number } | null;
  airspeed: number;
  velocityNed: [number, number, number];
  throttle: number;
}

const SERIAL = 0;
const STATE_LENGTH = 16;
const BUFFER_SIZE = 16384;
/** Bytes waiting for room in SITL's serial input buffer, at most. */
const MAX_QUEUED = 1 << 20;
/** Where SITL's scripting loads Lua scripts from (SCRIPTING_DIRECTORY, ./scripts, from /). */
const SCRIPTS_DIR = "/scripts";

export interface Sitl {
  /** Bytes SITL sent on its MAVLink port since the last call (and sends queued writes). */
  read(): Uint8Array;
  /**
   * Sends bytes to SITL's MAVLink port. What doesn't fit in its input buffer
   * waits, in order, for the next call or read(): frames arrive late, never
   * cut short. Does nothing once SITL has stopped.
   */
  write(data: Uint8Array): void;
  state(): SimState | null;
  /**
   * Replaces the Lua scripts in SITL's scripts directory with these (file
   * name to source). They load when scripting next (re)starts.
   */
  writeScripts(scripts: Record<string, string>): void;
}

/**
 * Starts SITL at home. ArduPilot aborts its thread to reboot (a browser
 * can't exec), after which read() and state() throw: start a new one.
 */
export async function startSitl(
  home: Home,
  log: (line: string) => void,
  extraParams = "",
  scripts: Record<string, string> = {},
): Promise<Sitl> {
  let stopped = false;
  // An abort in SITL's thread doesn't make calls from this one throw (they
  // still read its memory), but Emscripten reports it on SITL's output.
  const output = (line: string) => {
    if (line.startsWith("Aborted(")) stopped = true;
    log(line);
  };
  const url = new URL("ardupilot/arduplane.js", new URL(import.meta.env.BASE_URL, location.href));
  const { default: createModule } = (await import(/* @vite-ignore */ url.href)) as {
    default: CreateModule;
  };
  const module = await createModule({
    arguments: [
      // SITL's plane (1.88 m span) as a flying wing (elevons, no rudder),
      // with a hand-launch "launcher" fired by servo 7 (Vehicle.takeoff).
      "--model",
      "plane-elevon-throw",
      "--speedup",
      "1",
      "--home",
      `${home.lat},${home.lon},${home.alt.toFixed(2)},${home.heading}`,
      "--defaults",
      "@ROMFS/models/plane.parm,/web.parm",
      // The wasm board's SERIAL0 bridge; the other ports default to TCP,
      // which a browser can't listen on.
      "--serial0",
      "wasm",
      "--serial1",
      "none",
      "--serial2",
      "none",
    ],
    preRun: [
      (m: ArduPilotModule) => {
        // Our defaults, then the ones changed in the parameter editor.
        m.FS.writeFile("/web.parm", `${params}\n${extraParams}\n`);
        // Loaded at boot, like scripts on a flight controller's SD card.
        writeScripts(m, scripts);
      },
    ],
    print: output,
    printErr: output,
  });

  const malloc = module.cwrap("ardupilot_malloc", "number", ["number"]);
  const serialRead = module.cwrap("ardupilot_serial_read", "number", ["number", "number", "number"]);
  const serialWrite = module.cwrap("ardupilot_serial_write", "number", [
    "number",
    "number",
    "number",
  ]);
  const webState = module.cwrap("ardupilot_web_state", "number", ["number"]);
  const rx = malloc(BUFFER_SIZE);
  const tx = malloc(BUFFER_SIZE);
  const stateBuf = malloc(STATE_LENGTH * 8);
  const queue: Uint8Array[] = [];
  let queued = 0;

  /** Calls into SITL; once one throws (SITL aborted), every later one does too. */
  const call = <T>(f: () => T): T => {
    if (stopped) throw new Error("ArduPilot has stopped");
    try {
      return f();
    } catch (e) {
      stopped = true;
      throw e;
    }
  };

  const flush = () => {
    while (queue.length > 0) {
      const head = queue[0];
      const part = head.subarray(0, BUFFER_SIZE);
      module.HEAPU8.set(part, tx);
      const n = serialWrite(SERIAL, tx, part.length);
      if (n <= 0) return; // still full: try again later
      queued -= n;
      if (n < head.length) queue[0] = head.subarray(n);
      else queue.shift();
    }
  };

  return {
    read() {
      return call(() => {
        flush();
        return readAll();
      });
    },
    write(data) {
      if (stopped) return;
      if (queued + data.length > MAX_QUEUED) {
        console.warn("SITL isn't reading its MAVLink port: dropping a message");
        return;
      }
      queue.push(data.slice());
      queued += data.length;
      try {
        call(flush);
      } catch {
        // Stopped: read() and state() report it.
      }
    },
    state() {
      return call(readState);
    },
    writeScripts(scripts) {
      // The filesystem lives in this thread, so this works even if SITL has stopped.
      writeScripts(module, scripts);
    },
  };

  function readAll(): Uint8Array {
    const chunks: Uint8Array[] = [];
    for (;;) {
      const n = serialRead(SERIAL, rx, BUFFER_SIZE);
      if (n <= 0) break;
      // HEAPU8 is replaced when memory grows: read it after each call.
      chunks.push(module.HEAPU8.slice(rx, rx + n));
      if (n < BUFFER_SIZE) break;
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  function readState(): SimState | null {
    if (webState(stateBuf) < STATE_LENGTH) return null;
    const s = new Float64Array(module.HEAPU8.buffer, stateBuf, STATE_LENGTH);
    return {
      timeBootMs: s[0],
      lat: s[1],
      lon: s[2],
      alt: s[3],
      roll: s[4],
      pitch: s[5],
      yaw: s[6],
      gimbal: s[10] ? { roll: s[7], pitch: s[8], yaw: s[9] } : null,
      airspeed: s[11],
      velocityNed: [s[12], s[13], s[14]],
      throttle: s[15],
    };
  }
}

function writeScripts(m: ArduPilotModule, scripts: Record<string, string>): void {
  if (!m.FS.analyzePath(SCRIPTS_DIR).exists) m.FS.mkdir(SCRIPTS_DIR);
  for (const name of m.FS.readdir(SCRIPTS_DIR)) {
    if (name.endsWith(".lua")) m.FS.unlink(`${SCRIPTS_DIR}/${name}`);
  }
  for (const [name, source] of Object.entries(scripts)) m.FS.writeFile(`${SCRIPTS_DIR}/${name}`, source);
}
