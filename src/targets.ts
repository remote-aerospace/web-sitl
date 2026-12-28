// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// The panel's Targets: the altitude, airspeed and loiter radius the autopilot
// flies to, in the modes where it does. Each has a number box and -/+ buttons.

import { AUTOPILOT_MODES, type Vehicle } from "./vehicle";

/** How long after the last -/+ click its value is sent. */
const STEP_DELAY_MS = 500;
/** How often to ask again for a parameter that hasn't arrived. */
const PARAM_RETRY_MS = 2000;
/** Modes that circle a point (CIRCLE itself just holds a bank angle). */
const RADIUS_MODES = AUTOPILOT_MODES.filter((m) => m !== "CIRCLE");

interface Target {
  label: string;
  title: string;
  step: number;
  unit(): string;
  range(): [number, number];
  /** The value ArduPilot has now, or null if not known (yet). */
  get(): number | null;
  /** Where -/+ start from while the value isn't known. */
  fallback(): number | null;
  set(value: number): void | Promise<unknown>;
  modes: readonly string[];
}

class Row {
  readonly el = document.createElement("div");
  private input = document.createElement("input");
  private unit = document.createElement("span");
  private buttons: HTMLButtonElement[];
  /** The value being stepped to or sent, shown instead of ArduPilot's. */
  private draft: number | null = null;
  private timer = 0;

  constructor(
    readonly target: Target,
    private log: (text: string, level: "warn") => void,
  ) {
    this.el.className = "target";
    this.el.title = target.title;
    const label = document.createElement("span");
    label.textContent = target.label;
    this.input.type = "number";
    this.input.step = "any";
    this.input.setAttribute("aria-label", `Target ${target.label.toLowerCase()}`);
    this.input.onchange = () => {
      const v = this.input.valueAsNumber;
      if (Number.isFinite(v)) this.commit(v);
    };
    this.input.onkeydown = (e) => {
      if (e.key === "Escape") this.showValue();
      if (e.key === "Enter" || e.key === "Escape") this.input.blur();
    };
    const button = (text: string, name: string, dir: number) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = `${name} by ${target.step}`;
      b.setAttribute("aria-label", `${name} target ${target.label.toLowerCase()}`);
      b.onclick = () => this.stepBy(dir * target.step);
      return b;
    };
    this.buttons = [button("−", "Decrease", -1), button("+", "Increase", 1)];
    this.unit.className = "unit";
    this.el.append(label, this.buttons[0], this.input, this.buttons[1], this.unit);
  }

  private clamp(v: number): number {
    const [min, max] = this.target.range();
    return Math.max(min, Math.min(max, v));
  }

  private stepBy(d: number): void {
    const from = this.draft ?? this.target.get() ?? this.target.fallback();
    if (from === null) return;
    // To the next multiple of the step.
    const s = Math.abs(d);
    this.draft = this.clamp(d > 0 ? (Math.floor(from / s + 1e-6) + 1) * s : (Math.ceil(from / s - 1e-6) - 1) * s);
    this.showValue();
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.draft !== null && this.commit(this.draft), STEP_DELAY_MS);
  }

  private commit(value: number): void {
    clearTimeout(this.timer);
    this.timer = 0;
    const v = this.clamp(value);
    this.draft = v;
    this.showValue();
    void Promise.resolve(this.target.set(v))
      .catch((e) => this.log(e instanceof Error ? e.message : String(e), "warn"))
      .finally(() => {
        // Unless it has been stepped on since.
        if (this.timer === 0 && this.draft === v) this.draft = null;
      });
  }

  /** Drops a value not sent yet (the mode changed under it). */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = 0;
    this.draft = null;
  }

  private showValue(): void {
    const v = this.draft ?? this.target.get();
    this.input.value = v === null ? "" : String(Math.round(v * 10) / 10);
  }

  render(): void {
    if (document.activeElement !== this.input) this.showValue();
    this.unit.textContent = this.target.unit();
    const none = (this.draft ?? this.target.get() ?? this.target.fallback()) === null;
    for (const b of this.buttons) b.disabled = none;
  }
}

export class Targets {
  private rows: Row[];
  private askedAt = new Map<string, number>();
  private mode = "";

  constructor(
    private el: HTMLElement,
    private vehicle: Vehicle,
    log: (text: string, level: "warn") => void,
  ) {
    const param = (name: string) => this.param(name);
    // RTL circles at RTL_RADIUS, if that's set.
    const radiusParam = () => (vehicle.status.mode === "RTL" && param("RTL_RADIUS") ? "RTL_RADIUS" : "WP_LOITER_RAD");
    const targets: Target[] = [
      {
        label: "Altitude",
        title: "The height to fly at: above the ground, or above home without terrain data",
        step: 10,
        unit: () => (vehicle.status.agl === null ? "m" : "m AGL"),
        range: () => [10, 3000],
        get: () => {
          const alt = vehicle.targetAltitude();
          return alt === null ? null : Math.round(alt);
        },
        fallback: () => vehicle.height,
        set: (v) => vehicle.changeAltitude(v),
        modes: AUTOPILOT_MODES,
      },
      {
        label: "Airspeed",
        title: "The airspeed to fly at in every automatic mode (AIRSPEED_CRUISE), within AIRSPEED_MIN and AIRSPEED_MAX",
        step: 1,
        unit: () => "m/s",
        range: () => [param("AIRSPEED_MIN") ?? 10, param("AIRSPEED_MAX") ?? 30],
        get: () => param("AIRSPEED_CRUISE"),
        fallback: () => null,
        set: (v) => vehicle.setParam("AIRSPEED_CRUISE", v),
        modes: AUTOPILOT_MODES,
      },
      {
        label: "Radius",
        title: "The radius to circle at (WP_LOITER_RAD, or RTL_RADIUS in RTL if that's set). At high speed the bank limit can make it wider",
        step: 10,
        unit: () => "m",
        range: () => [20, 5000],
        get: () => {
          const r = param(radiusParam());
          return r === null ? null : Math.abs(r);
        },
        fallback: () => null,
        // Negative is counter-clockwise: keep the direction.
        set: (v) => vehicle.setParam(radiusParam(), Math.round((param(radiusParam()) ?? 0) < 0 ? -v : v)),
        modes: RADIUS_MODES,
      },
    ];
    this.rows = targets.map((t) => new Row(t, log));
    el.append(...this.rows.map((r) => r.el));
  }

  /** A parameter's value, asking ArduPilot for it if it hasn't told us. */
  private param(name: string): number | null {
    const p = this.vehicle.params.get(name);
    if (p) return p.value;
    const now = performance.now();
    if (now - (this.askedAt.get(name) ?? -Infinity) > PARAM_RETRY_MS) {
      this.askedAt.set(name, now);
      this.vehicle.requestParam(name);
    }
    return null;
  }

  /** Call a few times a second. */
  render(): void {
    const { mode, connected } = this.vehicle.status;
    if (mode !== this.mode) {
      this.mode = mode;
      for (const r of this.rows) r.cancel();
    }
    this.el.hidden = !connected || !AUTOPILOT_MODES.includes(mode);
    if (this.el.hidden) return;
    for (const r of this.rows) {
      r.el.hidden = !r.target.modes.includes(mode);
      if (!r.el.hidden) r.render();
    }
  }
}
