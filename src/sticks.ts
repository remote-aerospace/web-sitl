// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// On-screen sticks for touch screens (mode 2): the left one is the
// throttle, which stays where it's left; the right one is roll and pitch,
// which springs back to the centre when let go.

/** The right stick while a finger is on it, else null. */
export interface StickInput {
  roll: number;
  pitch: number;
}

/** Keeps a finger's moves coming to the stick when it slides off it. */
function capture(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Not an active pointer (a synthetic event): moves still arrive while over it.
  }
}

/** A bit of expo: finer near the centre, full deflection at the edge. */
const expo = (v: number) => v * (0.4 + 0.6 * Math.abs(v));
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export class TouchSticks {
  /** Roll and pitch (-1 to 1) while the right stick is held, else null. */
  attitude: StickInput | null = null;
  /** The throttle (0 to 1) the left stick was dragged to, until read. */
  private throttleSet: number | null = null;
  private throttleShown = 0;
  private leftKnob: HTMLElement;
  private rightKnob: HTMLElement;
  private label: HTMLElement;

  constructor(left: HTMLElement, right: HTMLElement) {
    this.leftKnob = left.querySelector(".knob") as HTMLElement;
    this.rightKnob = right.querySelector(".knob") as HTMLElement;
    this.label = left.querySelector(".value") as HTMLElement;
    this.bindThrottle(left);
    this.bindAttitude(right);
  }

  /** The throttle dragged to since the last call, or null if untouched. */
  takeThrottle(): number | null {
    const t = this.throttleSet;
    this.throttleSet = null;
    return t;
  }

  /** Shows the throttle (which the keyboard may also have moved). */
  showThrottle(t: number): void {
    if (t === this.throttleShown && this.label.textContent) return;
    this.throttleShown = t;
    const travel = this.travel(this.leftKnob);
    this.leftKnob.style.transform = `translate(-50%, -50%) translateY(${(1 - 2 * t) * travel}px)`;
    this.label.textContent = `${Math.round(t * 100)}%`;
  }

  /** How far a knob's centre can move from its base's centre, px. */
  private travel(knob: HTMLElement): number {
    return (knob.parentElement!.clientHeight - knob.offsetHeight) / 2;
  }

  /** Drags move the throttle from where it was (up is more). */
  private bindThrottle(base: HTMLElement): void {
    let start: { id: number; y: number; t: number } | null = null;
    base.addEventListener("pointerdown", (e) => {
      if (start) return;
      capture(base, e.pointerId);
      start = { id: e.pointerId, y: e.clientY, t: this.throttleShown };
      base.classList.add("held");
      e.preventDefault();
    });
    base.addEventListener("pointermove", (e) => {
      if (start?.id !== e.pointerId) return;
      const t = clamp(start.t - (e.clientY - start.y) / (2 * this.travel(this.leftKnob)), 0, 1);
      this.throttleSet = t;
      this.showThrottle(t);
    });
    const end = (e: PointerEvent) => {
      if (start?.id !== e.pointerId) return;
      start = null;
      base.classList.remove("held");
    };
    base.addEventListener("pointerup", end);
    base.addEventListener("pointercancel", end);
  }

  /** Deflection is from where the finger went down, so it never jumps. */
  private bindAttitude(base: HTMLElement): void {
    let start: { id: number; x: number; y: number } | null = null;
    const show = (x: number, y: number) => {
      const travel = this.travel(this.rightKnob);
      this.rightKnob.style.transform = `translate(-50%, -50%) translate(${x * travel}px, ${y * travel}px)`;
    };
    base.addEventListener("pointerdown", (e) => {
      if (start) return;
      capture(base, e.pointerId);
      start = { id: e.pointerId, x: e.clientX, y: e.clientY };
      this.attitude = { roll: 0, pitch: 0 };
      base.classList.add("held");
      e.preventDefault();
    });
    base.addEventListener("pointermove", (e) => {
      if (start?.id !== e.pointerId) return;
      const travel = this.travel(this.rightKnob);
      let x = (e.clientX - start.x) / travel;
      let y = (e.clientY - start.y) / travel;
      const len = Math.hypot(x, y);
      if (len > 1) {
        x /= len;
        y /= len;
      }
      show(x, y);
      // Stick forward (up the screen) is nose down: negative pitch.
      this.attitude = { roll: expo(x), pitch: expo(y) };
    });
    const end = (e: PointerEvent) => {
      if (start?.id !== e.pointerId) return;
      start = null;
      this.attitude = null;
      base.classList.remove("held");
      show(0, 0);
    };
    base.addEventListener("pointerup", end);
    base.addEventListener("pointercancel", end);
  }
}
