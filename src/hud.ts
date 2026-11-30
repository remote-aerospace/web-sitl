// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// An attitude indicator with heading, airspeed and altitude readouts.

export interface HudData {
  roll: number;
  pitch: number;
  heading: number;
  airspeed: number;
  /** Height above the ground, m. */
  altitude: number;
  /**
   * Just lines and numbers on a clear background, to sit over the view in
   * the compact layout.
   */
  minimal?: boolean;
}

const PX_PER_DEG = 3;

/** Sizes the canvas to its element (at the device's pixel ratio); its CSS size. */
function fit(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** Strokes the current path white over a dark outline, to read on any background. */
function outlined(ctx: CanvasRenderingContext2D, color: string, width: number): void {
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  ctx.lineWidth = width + 2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number): void {
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.strokeText(s, x, y);
  ctx.fillText(s, x, y);
}

/** The horizon, a short pitch ladder and the aircraft, then heading, speed and height. */
function drawMinimal(canvas: HTMLCanvasElement, d: HudData): void {
  const { ctx, w, h } = fit(canvas);
  const cx = w / 2;
  // Room below for the speed and height.
  const cy = h / 2 - 6;
  const r = Math.min(w, h) / 2 - 10;
  const pxPerDeg = r / 30;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate((-d.roll * Math.PI) / 180);
  ctx.translate(0, d.pitch * pxPerDeg);
  for (let p = -60; p <= 60; p += 10) {
    const y = -p * pxPerDeg;
    const half = p === 0 ? 2 * r : r * 0.25;
    ctx.beginPath();
    ctx.moveTo(-half, y);
    ctx.lineTo(half, y);
    outlined(ctx, p === 0 ? "white" : "rgba(255,255,255,0.7)", p === 0 ? 2 : 1);
  }
  ctx.restore();

  ctx.beginPath();
  const s = r * 0.35;
  ctx.moveTo(cx - s, cy);
  ctx.lineTo(cx - s / 3, cy);
  ctx.lineTo(cx, cy + s / 4);
  ctx.lineTo(cx + s / 3, cy);
  ctx.lineTo(cx + s, cy);
  outlined(ctx, "#ffd21a", 2.5);

  ctx.fillStyle = "white";
  ctx.font = "600 12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  text(ctx, `${Math.round((d.heading + 360) % 360)}°`, cx, 0);
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  text(ctx, `${d.airspeed.toFixed(0)} m/s`, 0, h);
  ctx.textAlign = "right";
  text(ctx, `${d.altitude.toFixed(0)} m`, w, h);
}

export function drawHud(canvas: HTMLCanvasElement, d: HudData): void {
  if (d.minimal) {
    drawMinimal(canvas, d);
    return;
  }
  const { ctx, w, h } = fit(canvas);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 4;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate((-d.roll * Math.PI) / 180);
  ctx.translate(0, d.pitch * PX_PER_DEG);
  ctx.fillStyle = "#3a7bd5";
  ctx.fillRect(-2 * r, -4 * r, 4 * r, 4 * r);
  ctx.fillStyle = "#8a5a2b";
  ctx.fillRect(-2 * r, 0, 4 * r, 4 * r);
  ctx.strokeStyle = "white";
  ctx.fillStyle = "white";
  ctx.lineWidth = 1.5;
  ctx.font = "10px system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (let p = -60; p <= 60; p += 10) {
    const y = -p * PX_PER_DEG;
    const half = p === 0 ? r : p % 20 === 0 ? 24 : 12;
    ctx.beginPath();
    ctx.moveTo(-half, y);
    ctx.lineTo(half, y);
    ctx.stroke();
    if (p !== 0 && p % 20 === 0) ctx.fillText(String(p), half + 4, y);
  }
  ctx.restore();

  // Aircraft symbol and bezel.
  ctx.strokeStyle = "#ffd21a";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx - 40, cy);
  ctx.lineTo(cx - 12, cy);
  ctx.lineTo(cx, cy + 8);
  ctx.lineTo(cx + 12, cy);
  ctx.lineTo(cx + 40, cy);
  ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "white";
  ctx.font = "600 13px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${Math.round((d.heading + 360) % 360)}°`, cx, 8);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(`${d.airspeed.toFixed(1)} m/s`, 10, cy - 30);
  ctx.textAlign = "right";
  ctx.fillText(`${d.altitude.toFixed(0)} m`, w - 10, cy - 30);
  ctx.font = "10px system-ui, sans-serif";
  ctx.fillText("AGL", w - 10, cy - 15);
}
