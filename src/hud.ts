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
}

const PX_PER_DEG = 3;

export function drawHud(canvas: HTMLCanvasElement, d: HudData): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== w * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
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
