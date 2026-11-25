// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Terrain heights (metres above mean sea level) from the AWS Open Data
// Terrain Tiles (https://registry.opendata.aws/terrain-tiles/): Web Mercator
// PNG tiles in "terrarium" encoding, height = R * 256 + G + B / 256 - 32768.
// Served with CORS, so the page needs no server of its own. Zoom 12 has
// ~38 m pixels at the equator (~20 m at 60 degrees), like SRTM1's 30 m.

const TILE_URL = (z: number, x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const ZOOM = 12;
const SIZE = 256;
/** How long a tile that failed to download waits before another try. */
const RETRY_MS = 30_000;

/** Global pixel coordinates at ZOOM. */
function pixel(lat: number, lon: number): { x: number; y: number } {
  const world = SIZE * 2 ** ZOOM;
  const r = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * world,
    y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * world,
  };
}

async function fetchTile(x: number, y: number): Promise<Float32Array> {
  const response = await fetch(TILE_URL(ZOOM, x, y));
  if (!response.ok) throw new Error(`terrain tile ${ZOOM}/${x}/${y}: HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const heights = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < heights.length; i++) {
    const h = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
    // The tiles include sea depths; for flying, the sea is at sea level.
    heights[i] = Math.max(h, 0);
  }
  return heights;
}

export class Terrain {
  private tiles = new Map<string, Float32Array>();
  private loading = new Map<string, Promise<Float32Array>>();
  /** When each failed tile may be tried again. */
  private retryAt = new Map<string, number>();
  /** Tiles that failed to download, and the last error. */
  failures = 0;
  lastError = "";

  /** Tiles downloading now. */
  get downloading(): number {
    return this.loading.size;
  }

  /** Tiles downloaded. */
  get downloaded(): number {
    return this.tiles.size;
  }

  private tile(x: number, y: number): Promise<Float32Array> {
    const n = 2 ** ZOOM;
    x = ((x % n) + n) % n;
    const key = `${x}/${y}`;
    const done = this.tiles.get(key);
    if (done) return Promise.resolve(done);
    let p = this.loading.get(key);
    if (p === undefined) {
      // Not again right after a failure (callers ask every frame).
      if (performance.now() < (this.retryAt.get(key) ?? 0)) {
        return Promise.reject(new Error(`terrain tile ${ZOOM}/${key}: ${this.lastError}`));
      }
      p = fetchTile(x, y).then(
        (t) => {
          this.tiles.set(key, t);
          this.loading.delete(key);
          this.retryAt.delete(key);
          return t;
        },
        (e) => {
          this.loading.delete(key);
          this.retryAt.set(key, performance.now() + RETRY_MS);
          this.failures++;
          this.lastError = String(e);
          throw e;
        },
      );
      this.loading.set(key, p);
    }
    return p;
  }

  /** The four pixels around a place, as [tile x, tile y, pixel index] each, and the weights. */
  private corners(lat: number, lon: number) {
    const p = pixel(lat, lon);
    // Pixel centres are at +0.5.
    const x0 = Math.floor(p.x - 0.5);
    const y0 = Math.floor(p.y - 0.5);
    const fx = p.x - 0.5 - x0;
    const fy = p.y - 0.5 - y0;
    const at = (gx: number, gy: number) => ({
      tx: Math.floor(gx / SIZE),
      ty: Math.floor(gy / SIZE),
      i: (((gy % SIZE) + SIZE) % SIZE) * SIZE + (((gx % SIZE) + SIZE) % SIZE),
    });
    return {
      points: [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)],
      weights: [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy],
    };
  }

  /** Height at a place if its tiles are loaded (else starts loading them and returns undefined). */
  elevation(lat: number, lon: number): number | undefined {
    const { points, weights } = this.corners(lat, lon);
    let h = 0;
    let missing = false;
    points.forEach((pt, k) => {
      const n = 2 ** ZOOM;
      const t = this.tiles.get(`${((pt.tx % n) + n) % n}/${pt.ty}`);
      if (t === undefined) {
        missing = true;
        this.tile(pt.tx, pt.ty).catch(() => {});
      } else {
        h += t[pt.i] * weights[k];
      }
    });
    return missing ? undefined : h;
  }

  /** Height at a place, loading its tiles first; rejects if they can't be fetched. */
  async elevationAsync(lat: number, lon: number): Promise<number> {
    const { points } = this.corners(lat, lon);
    await Promise.all(points.map((pt) => this.tile(pt.tx, pt.ty)));
    return this.elevation(lat, lon)!;
  }
}
