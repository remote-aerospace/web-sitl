// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// A north-up 2D map centred on the aircraft: OpenStreetMap tiles drawn on a
// canvas, with markers for the aircraft, home and the fly-to and gimbal
// targets, and the aircraft's track over the last minute. Clicking it, when
// it is the big view, flies there.

const TILE_SIZE = 256;
const TILE_URL = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const MIN_ZOOM = 10;
const MAX_ZOOM = 19;
const REDRAW_MS = 100;
/** How long the track behind the aircraft is, and how often it gets a point. */
const TRACK_MS = 60_000;
const TRACK_STEP_MS = 250;

interface LatLon {
  lat: number;
  lon: number;
}

/** Web Mercator pixel coordinates at a zoom level. */
function project(p: LatLon, zoom: number): { x: number; y: number } {
  const world = TILE_SIZE * 2 ** zoom;
  const lat = (Math.max(-85.05, Math.min(85.05, p.lat)) * Math.PI) / 180;
  return {
    x: ((p.lon + 180) / 360) * world,
    y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * world,
  };
}

function unproject(x: number, y: number, zoom: number): LatLon {
  const world = TILE_SIZE * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * y) / world;
  return {
    lat: (180 / Math.PI) * Math.atan(Math.sinh(n)),
    lon: (x / world) * 360 - 180,
  };
}

export class Minimap {
  zoom = 16;
  private tiles = new Map<string, HTMLImageElement>();
  private centre: LatLon | null = null;
  private heading = 0;
  private lastDrawMs = 0;
  /** Where the aircraft was over the last minute, oldest first. */
  private track: (LatLon & { t: number })[] = [];
  home: LatLon | null = null;
  target: LatLon | null = null;
  roi: LatLon | null = null;

  /** Called with the place clicked on the big map. */
  onClick: (lat: number, lon: number) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    const at = (x: number, y: number) => {
      if (this.centre === null) return;
      const rect = canvas.getBoundingClientRect();
      const c = project(this.centre, this.zoom);
      const p = unproject(c.x + x - rect.left - rect.width / 2, c.y + y - rect.top - rect.height / 2, this.zoom);
      this.onClick(p.lat, p.lon);
    };
    // In a small window a click swaps it with the big view instead.
    canvas.addEventListener("click", (e) => {
      if (!canvas.closest(".window")) at(e.clientX, e.clientY);
    });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1));
      },
      { passive: false },
    );
  }

  setZoom(zoom: number): void {
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom)));
    this.draw();
  }

  /** The aircraft's position and heading (degrees from north); redraws at most every 100 ms. */
  update(position: LatLon, heading: number): void {
    this.centre = position;
    this.heading = heading;
    const now = performance.now();
    const last = this.track.at(-1);
    if (!last || now - last.t >= TRACK_STEP_MS) {
      this.track.push({ ...position, t: now });
      while (this.track[0].t < now - TRACK_MS) this.track.shift();
    }
    if (now - this.lastDrawMs >= REDRAW_MS) this.draw();
  }

  private tile(z: number, x: number, y: number): HTMLImageElement | null {
    const n = 2 ** z;
    if (y < 0 || y >= n) return null;
    const wrapped = ((x % n) + n) % n;
    const key = `${z}/${wrapped}/${y}`;
    let img = this.tiles.get(key);
    if (img === undefined) {
      img = new Image();
      img.onload = () => this.draw();
      // Forget a failed tile so that it's fetched again when next drawn.
      img.onerror = () => {
        if (this.tiles.get(key) === img) this.tiles.delete(key);
      };
      img.src = TILE_URL(z, wrapped, y);
      this.tiles.set(key, img);
      if (this.tiles.size > 300) {
        const oldest = this.tiles.keys().next().value;
        if (oldest !== undefined) this.tiles.delete(oldest);
      }
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  private draw(): void {
    this.lastDrawMs = performance.now();
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#d9d6cf";
    ctx.fillRect(0, 0, w, h);
    if (this.centre === null) return;

    const z = this.zoom;
    const c = project(this.centre, z);
    const left = c.x - w / 2;
    const top = c.y - h / 2;
    for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < top + h; ty++) {
      for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < left + w; tx++) {
        const img = this.tile(z, tx, ty);
        if (img) ctx.drawImage(img, tx * TILE_SIZE - left, ty * TILE_SIZE - top, TILE_SIZE, TILE_SIZE);
      }
    }

    const toScreen = (p: LatLon) => {
      const q = project(p, z);
      return { x: q.x - left, y: q.y - top };
    };
    const dot = (p: LatLon | null, fill: string, label?: string) => {
      if (p === null) return;
      const s = toScreen(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, label ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "white";
      ctx.stroke();
      if (label) {
        ctx.fillStyle = "white";
        ctx.font = "bold 9px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, s.x, s.y + 0.5);
      }
    };
    // The track: fading out towards its oldest end, over a white edge so it
    // shows on any map. The last segment runs to the aircraft.
    const now = performance.now();
    const points = [...this.track.map((p) => ({ ...toScreen(p), t: p.t })), { x: w / 2, y: h / 2, t: now }];
    ctx.lineCap = "round";
    for (const [color, width] of [
      ["255,255,255", 5],
      ["255,122,26", 2.5],
    ] as const) {
      ctx.lineWidth = width;
      for (let i = 1; i < points.length; i++) {
        const age = (now - points[i].t) / TRACK_MS;
        ctx.strokeStyle = `rgba(${color},${Math.max(0, 1 - age) * 0.9})`;
        ctx.beginPath();
        ctx.moveTo(points[i - 1].x, points[i - 1].y);
        ctx.lineTo(points[i].x, points[i].y);
        ctx.stroke();
      }
    }

    dot(this.home, "#333", "H");
    dot(this.target, "#2f9bff");
    dot(this.roi, "#ffd21a");

    // The aircraft: an arrow pointing along its heading.
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((this.heading * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fillStyle = "#ff7a1a";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "white";
    ctx.stroke();
    ctx.restore();

    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    const credit = "© OpenStreetMap contributors";
    const tw = ctx.measureText(credit).width;
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fillRect(w - tw - 6, h - 14, tw + 6, 14);
    ctx.fillStyle = "#333";
    ctx.fillText(credit, w - 3, h - 2);
  }
}
