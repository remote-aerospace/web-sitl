// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// A flying wing (swept, tapered, with a fuselage pod, winglets and a pusher
// propeller) the size of SITL's plane model, as an in-memory glTF, in the vehicle's body frame (x forward, y right, z down, metres), so
// no model file is needed and the model matrix is just the vehicle's pose.

type Vec3 = [number, number, number];

const MATERIALS = [
  [0.9, 0.9, 0.92, 1], // foam
  [1.0, 0.45, 0.08, 1], // winglets
  [0.12, 0.14, 0.17, 1], // canopy
  [0.15, 0.15, 0.15, 0.45], // propeller disc
];
const FOAM = 0;
const WINGLET = 1;
const CANOPY = 2;
const PROP = 3;

// Drawn at the span of SITL's plane model (SIM_Plane.h: b = 1.88 m); the
// shapes below are laid out at 0.8 m.
const WINGSPAN = 1.88;

// Wing planform.
const HALF_SPAN = 0.4;
const ROOT_LE_X = 0.12;
const ROOT_CHORD = 0.3;
const TIP_CHORD = 0.16;
const SWEEP_DEG = 28;
// The pusher propeller turns in a notch cut into the trailing edge.
const NOTCH_HALF_WIDTH = 0.085;
const NOTCH_TE_X = -0.1;
const PROP_X = -0.12;
const PROP_RADIUS = 0.07;

/** Triangles per material, flat-shaded. */
class Mesh {
  readonly triangles: Vec3[][] = MATERIALS.map(() => []);

  tri(material: number, a: Vec3, b: Vec3, c: Vec3): void {
    this.triangles[material].push(a, b, c);
  }

  quad(material: number, a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
    this.tri(material, a, b, c);
    this.tri(material, a, c, d);
  }

  /** Joins rings of points (each the same length, closed loops) into a tube, capping both ends. */
  loft(material: number, rings: Vec3[][]): void {
    const n = rings[0].length;
    for (let r = 0; r + 1 < rings.length; r++) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.quad(material, rings[r][i], rings[r][j], rings[r + 1][j], rings[r + 1][i]);
      }
    }
    for (const ring of [rings[0], rings[rings.length - 1]]) {
      const c = ring.reduce<Vec3>((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n, s[2] + p[2] / n], [0, 0, 0]);
      for (let i = 0; i < n; i++) this.tri(material, c, ring[i], ring[(i + 1) % n]);
    }
  }
}

/** NACA four-digit half-thickness at chord fraction u, for thickness ratio t. */
function halfThickness(u: number, t: number): number {
  return 5 * t * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1015 * u ** 4);
}

/**
 * An airfoil section at span position y: a closed loop from the trailing
 * edge over the top and back. In the propeller notch the section is cut
 * short at NOTCH_TE_X.
 */
function wingSection(y: number, notched: boolean): Vec3[] {
  const f = Math.abs(y) / HALF_SPAN;
  const le = ROOT_LE_X - Math.abs(y) * Math.tan((SWEEP_DEG * Math.PI) / 180);
  const fullChord = ROOT_CHORD + (TIP_CHORD - ROOT_CHORD) * f;
  const chord = notched ? Math.min(fullChord, le - NOTCH_TE_X) : fullChord;
  const t = 0.11 - 0.03 * f;
  const us = [1, 0.88, 0.7, 0.5, 0.32, 0.18, 0.08, 0.02, 0];
  const upper = us.map((u): Vec3 => [le - u * chord, y, -halfThickness(u, t) * chord]);
  // A flatter underside.
  const lower = us
    .slice(1, -1)
    .reverse()
    .map((u): Vec3 => [le - u * chord, y, 0.5 * halfThickness(u, t) * chord]);
  return [...upper, ...lower];
}

/** An elliptical cross-section around (x, 0, z). */
function ellipse(x: number, z: number, ry: number, rz: number, segments = 12): Vec3[] {
  return Array.from({ length: segments }, (_, i): Vec3 => {
    const a = (i / segments) * 2 * Math.PI;
    return [x, ry * Math.cos(a), z + rz * Math.sin(a)];
  });
}

function build(): Mesh {
  const m = new Mesh();

  // Wing, tip to tip, with the propeller notch between the two stations
  // just inside NOTCH_HALF_WIDTH (cut short) and just outside it (full).
  const n = NOTCH_HALF_WIDTH;
  const stations: [number, boolean][] = [
    ...[-1, -0.75, -0.5, -0.25].map((f): [number, boolean] => [f * HALF_SPAN, false]),
    [-n - 0.001, false],
    [-n + 0.001, true],
    [0, true],
    [n - 0.001, true],
    [n + 0.001, false],
    ...[0.25, 0.5, 0.75, 1].map((f): [number, boolean] => [f * HALF_SPAN, false]),
  ];
  m.loft(FOAM, stations.map(([y, notched]) => wingSection(y, notched)));

  // Fuselage pod on top of the centre section, and its canopy.
  const pod: [number, number, number][] = [
    // x, half-width, half-height
    [0.17, 0.004, 0.004],
    [0.14, 0.024, 0.018],
    [0.08, 0.034, 0.028],
    [0.0, 0.035, 0.03],
    [-0.06, 0.03, 0.024],
    // The motor at the back, just ahead of the propeller.
    [-0.11, 0.012, 0.011],
  ];
  m.loft(FOAM, pod.map(([x, ry, rz]) => ellipse(x, -0.012, ry, rz)));
  const canopy: [number, number, number][] = [
    [0.13, 0.008, 0.006],
    [0.1, 0.02, 0.014],
    [0.04, 0.024, 0.017],
    [-0.02, 0.014, 0.008],
  ];
  m.loft(CANOPY, canopy.map(([x, ry, rz]) => ellipse(x, -0.03, ry, rz)));

  // Winglets: swept-back fins standing up from the tips.
  const tipLe = ROOT_LE_X - HALF_SPAN * Math.tan((SWEEP_DEG * Math.PI) / 180);
  const tipTe = tipLe - TIP_CHORD;
  const fin: [number, number][] = [
    // x, z (up is negative)
    [tipLe - 0.01, 0],
    [tipTe, 0],
    [tipTe - 0.035, -0.09],
    [tipTe + 0.03, -0.09],
  ];
  for (const side of [-1, 1]) {
    const y = side * HALF_SPAN;
    const outline = (dy: number) => fin.map(([x, z]): Vec3 => [x, y + dy, z]);
    m.loft(WINGLET, [outline(-0.003), outline(0.003)]);
  }

  // Pusher propeller disc in the notch, behind the motor.
  const prop = ellipse(PROP_X, -0.012, PROP_RADIUS, PROP_RADIUS, 20);
  const hub: Vec3 = [PROP_X, 0, -0.012];
  for (let i = 0; i < prop.length; i++) m.tri(PROP, hub, prop[i], prop[(i + 1) % prop.length]);

  return m;
}

/** The aircraft as a glTF 2.0 JSON object with an embedded buffer. */
export function aircraftGltf(): object {
  const scale = WINGSPAN / (2 * HALF_SPAN);
  // Vertices are shared between triangles: scale copies, not in place.
  const triangles = build().triangles.map((verts) => verts.map((p): Vec3 => [p[0] * scale, p[1] * scale, p[2] * scale]));
  const chunks: Uint8Array[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const primitives: object[] = [];
  let offset = 0;
  const addView = (data: Float32Array) => {
    chunks.push(new Uint8Array(data.buffer));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target: 34962 });
    offset += data.byteLength;
    return bufferViews.length - 1;
  };
  triangles.forEach((verts, material) => {
    if (verts.length === 0) return;
    const positions = new Float32Array(verts.flat());
    const normals = new Float32Array(verts.length * 3);
    for (let i = 0; i < verts.length; i += 3) {
      const [a, b, c] = [verts[i], verts[i + 1], verts[i + 2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const len = Math.hypot(n[0], n[1], n[2]) || 1;
      n = n.map((x) => x / len);
      for (let k = 0; k < 3; k++) normals.set(n, (i + k) * 3);
    }
    const min = [0, 1, 2].map((a) => Math.min(...verts.map((p) => p[a])));
    const max = [0, 1, 2].map((a) => Math.max(...verts.map((p) => p[a])));
    accessors.push({ bufferView: addView(positions), componentType: 5126, count: verts.length, type: "VEC3", min, max });
    accessors.push({ bufferView: addView(normals), componentType: 5126, count: verts.length, type: "VEC3" });
    primitives.push({
      attributes: { POSITION: accessors.length - 2, NORMAL: accessors.length - 1 },
      material,
    });
  });
  const all = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  let binary = "";
  for (const b of all) binary += String.fromCharCode(b);
  return {
    asset: { version: "2.0", generator: "web-sitl" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives }],
    materials: MATERIALS.map((c) => ({
      pbrMetallicRoughness: { baseColorFactor: c, metallicFactor: 0.05, roughnessFactor: 0.7 },
      alphaMode: c[3] < 1 ? "BLEND" : "OPAQUE",
      // Faces aren't consistently wound: draw both sides.
      doubleSided: true,
    })),
    buffers: [{ byteLength: offset, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
    bufferViews,
    accessors,
  };
}
