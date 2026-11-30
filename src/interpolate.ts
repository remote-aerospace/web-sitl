// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Smooth motion for drawing. The simulation runs in its own threads and
// gets ahead of the page and behind it again by tens of milliseconds, so
// from one animation frame to the next the aircraft may move half as far as
// it should, or twice: a judder that shows most in the gimbal camera (which
// turns with the aircraft, and zoom magnifies it). Instead, draw a moment a
// little in the past on a steady clock, interpolated between the states read
// either side of it.

import type { SimState } from "./sitl";

/** How far behind the simulation to draw, ms: more than it gets behind the page. */
const DELAY_MS = 50;
/** States kept to interpolate between, ms. */
const KEEP_MS = 500;
/** Further behind than this (the simulation stalled, or the tab slept), start over, ms. */
const RESYNC_MS = 250;

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
/** Interpolates angles in degrees the short way round. */
const lerpAngle = (a: number, b: number, f: number) => a + (((((b - a) % 360) + 540) % 360) - 180) * f;

function mix(a: SimState, b: SimState, f: number): SimState {
  return {
    ...b,
    timeBootMs: lerp(a.timeBootMs, b.timeBootMs, f),
    lat: lerp(a.lat, b.lat, f),
    lon: lerp(a.lon, b.lon, f),
    alt: lerp(a.alt, b.alt, f),
    roll: lerpAngle(a.roll, b.roll, f),
    pitch: lerp(a.pitch, b.pitch, f),
    yaw: lerpAngle(a.yaw, b.yaw, f),
    gimbal:
      a.gimbal && b.gimbal
        ? {
            roll: lerpAngle(a.gimbal.roll, b.gimbal.roll, f),
            pitch: lerp(a.gimbal.pitch, b.gimbal.pitch, f),
            yaw: lerpAngle(a.gimbal.yaw, b.gimbal.yaw, f),
          }
        : b.gimbal,
    airspeed: lerp(a.airspeed, b.airspeed, f),
  };
}

export class StateInterpolator {
  private states: SimState[] = [];
  /** Page time minus simulation time when the simulation is furthest ahead, ms. */
  private offset: number | null = null;

  /** Takes the latest state read and returns the one to draw at page time `now` (ms). */
  next(latest: SimState, now: number): SimState {
    const last = this.states.at(-1);
    if (last && latest.timeBootMs < last.timeBootMs) this.states = []; // restarted
    if (!last || latest.timeBootMs > last.timeBootMs) this.states.push(latest);
    const newest = this.states.at(-1)!;
    while (this.states.length > 2 && this.states[0].timeBootMs < newest.timeBootMs - KEEP_MS) this.states.shift();

    // Follow the simulation's clock: at once when it gets further ahead,
    // slowly when it falls behind (running a little slow), and start over
    // if it falls far behind.
    const seen = now - newest.timeBootMs;
    if (this.offset === null || seen < this.offset || seen > this.offset + RESYNC_MS) this.offset = seen;
    else this.offset += (seen - this.offset) * 0.002;

    const t = now - this.offset - DELAY_MS;
    const i = this.states.findIndex((s) => s.timeBootMs > t);
    if (i === -1) return newest;
    if (i === 0) return this.states[0];
    const a = this.states[i - 1];
    const b = this.states[i];
    return mix(a, b, (t - a.timeBootMs) / (b.timeBootMs - a.timeBootMs));
  }
}
