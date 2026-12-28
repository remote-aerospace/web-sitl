// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Left and right clicks on a view. On touch screens a tap is a left click
// and a long press a right click (browsers disagree on whether a long press
// is a contextmenu event, so it's timed here).

const LONG_PRESS_MS = 500;
/** A press that moves this far is a drag, not a click or a long press, px. */
export const DRAG_PX = 5;

type ClickHandler = (clientX: number, clientY: number) => void;

export function bindClicks(el: HTMLElement, left: ClickHandler, right: ClickHandler): void {
  let touch = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start = { id: -1, x: 0, y: 0 };
  // The press was a long one or became a drag: no click when it's let go.
  let handled = false;
  const cancel = () => clearTimeout(timer);

  el.addEventListener("pointerdown", (e) => {
    cancel();
    touch = e.pointerType === "touch";
    // A second finger is a gesture, not a press.
    handled = !e.isPrimary;
    if (handled) return;
    start = { id: e.pointerId, x: e.clientX, y: e.clientY };
    if (!touch) return;
    timer = setTimeout(() => {
      handled = true;
      right(start.x, start.y);
    }, LONG_PRESS_MS);
  });
  el.addEventListener("pointermove", (e) => {
    if (e.buttons === 0 || e.pointerId !== start.id) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_PX) return;
    cancel();
    handled = true;
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
    el.addEventListener(type, (e) => {
      if ((e as PointerEvent).pointerId === start.id) cancel();
    });
  }
  el.addEventListener("click", (e) => {
    if (!handled) left(e.clientX, e.clientY);
  });
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!touch) right(e.clientX, e.clientY);
  });
}
