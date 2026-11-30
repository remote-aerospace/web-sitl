// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// The 3D view: CesiumJS with Google Photorealistic 3D Tiles (given a key)
// or OpenStreetMap on a smooth globe, the simulated aircraft and two
// cameras (chasing it, or through its gimbal).

import {
  Axis,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  Credit,
  createGooglePhotorealistic3DTileset,
  GoogleMaps,
  HeightReference,
  ImageryLayer,
  Ion,
  JulianDate,
  Math as CesiumMath,
  Matrix3,
  Matrix4,
  Model,
  OpenStreetMapImageryProvider,
  PerspectiveFrustum,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Transforms,
  Viewer,
  type Cesium3DTileset,
  type Entity,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { aircraftGltf } from "./model";
import type { SimState } from "./sitl";

export type CameraMode = "chase" | "gimbal";

/** A camera drawn into a canvas of its own (a small window). */
export interface CameraWindow {
  mode: CameraMode;
  canvas: HTMLCanvasElement;
}

export interface MapKeys {
  googleMapsApiKey?: string;
  cesiumIonToken?: string;
}

const GIMBAL_HFOV_DEG = 70;
const CHASE_FOV_DEG = 60;

interface Pose {
  destination: Cartesian3;
  direction: Cartesian3;
  up: Cartesian3;
  fovDeg: number;
  near: number;
}

// Maps a vector in north-east-down to east-north-up.
const NED_TO_ENU = new Matrix3(0, 1, 0, 1, 0, 0, 0, 0, -1);

/** Body (forward-right-down) to Earth-fixed rotation for an attitude at a place. */
function bodyToFixed(position: Cartesian3, roll: number, pitch: number, yaw: number): Matrix3 {
  const enu = Matrix4.getMatrix3(Transforms.eastNorthUpToFixedFrame(position), new Matrix3());
  const r = Matrix3.multiply(enu, NED_TO_ENU, new Matrix3());
  return Matrix3.multiply(r, eulerZYX(roll, pitch, yaw), r);
}

/** Aerospace yaw-pitch-roll (degrees) as a rotation matrix. */
function eulerZYX(roll: number, pitch: number, yaw: number): Matrix3 {
  const m = Matrix3.fromRotationZ(CesiumMath.toRadians(yaw));
  Matrix3.multiply(m, Matrix3.fromRotationY(CesiumMath.toRadians(pitch)), m);
  return Matrix3.multiply(m, Matrix3.fromRotationX(CesiumMath.toRadians(roll)), m);
}

export class View {
  readonly viewer: Viewer;
  /** Gimbal camera zoom factor (1 = widest). */
  zoom = 1;
  private tileset: Cesium3DTileset | null = null;
  private aircraft: Model | null = null;
  /** Heading the chase camera follows, degrees; trails the aircraft's in turns. */
  private chaseYaw: number | null = null;
  private lastFrameMs = 0;
  private frame = 0;
  /** Added to SITL's altitudes (above mean sea level) to draw them in the 3D view's heights. */
  altOffset = 0;
  private target: Entity;
  private roi: Entity;

  constructor(container: HTMLElement) {
    this.viewer = new Viewer(container, {
      baseLayer: new ImageryLayer(
        new OpenStreetMapImageryProvider({
          url: "https://tile.openstreetmap.org/",
          maximumLevel: 19,
        }),
      ),
      baseLayerPicker: false,
      geocoder: false,
      timeline: false,
      animation: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
    });
    const scene = this.viewer.scene;
    scene.globe.depthTestAgainstTerrain = true;
    this.viewer.creditDisplay.addStaticCredit(
      new Credit(
        'Terrain heights: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">AWS Terrain Tiles</a>',
      ),
    );
    // ArduPilot's licence and source, which the build puts next to it.
    const ap = new URL("ardupilot/", new URL(import.meta.env.BASE_URL, location.href)).href;
    this.viewer.creditDisplay.addStaticCredit(
      new Credit(
        `Autopilot: <a href="https://ardupilot.org" target="_blank">ArduPilot</a>, ` +
          `<a href="${ap}COPYING.txt" target="_blank">GPL v3+</a>, ` +
          `<a href="${ap}SOURCE.txt" target="_blank">source</a>`,
      ),
    );
    // The cameras follow the aircraft: no mouse camera control.
    scene.screenSpaceCameraController.enableInputs = false;
    const marker = (color: string) =>
      this.viewer.entities.add({
        show: false,
        position: Cartesian3.ZERO,
        point: {
          pixelSize: 12,
          color: Color.fromCssColorString(color),
          outlineColor: Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          heightReference: HeightReference.NONE,
        },
      });
    this.target = marker("#2f9bff");
    this.roi = marker("#ffd21a");
  }

  /**
   * Loads the 3D tiles (if there's a key) and finds the ground height at a
   * place, falling back to OpenStreetMap on a smooth globe (ground 0 m) if
   * the tiles don't load. Returns the height and a warning, if any.
   */
  async load(
    keys: MapKeys,
    lat: number,
    lon: number,
  ): Promise<{ groundAlt: number; warning?: string }> {
    const scene = this.viewer.scene;
    // Light the aircraft as at midsummer midday there, not by the real sun now.
    const midday = Date.UTC(new Date().getUTCFullYear(), 5, 21, 12) - (lon / 15) * 3600e3;
    this.viewer.clock.currentTime = JulianDate.fromDate(new Date(midday));
    this.viewer.clock.shouldAnimate = false;
    this.viewer.camera.setView({
      destination: Cartesian3.fromDegrees(lon, lat - 0.004, 400),
      orientation: { heading: 0, pitch: CesiumMath.toRadians(-35), roll: 0 },
    });
    if (!keys.googleMapsApiKey && !keys.cesiumIonToken) return { groundAlt: 0 };
    if (keys.googleMapsApiKey) GoogleMaps.defaultApiKey = keys.googleMapsApiKey;
    if (keys.cesiumIonToken) Ion.defaultAccessToken = keys.cesiumIonToken;
    let failures = 0;
    let lastFailure = "";
    try {
      this.tileset = await createGooglePhotorealistic3DTileset({
        onlyUsingWithGoogleGeocoder: true,
      });
    } catch (e) {
      return { groundAlt: 0, warning: `No 3D tiles (${e}): showing OpenStreetMap` };
    }
    this.tileset.tileFailed.addEventListener((e: { message: string }) => {
      failures++;
      lastFailure = e.message;
    });
    scene.primitives.add(this.tileset);
    scene.globe.show = false;

    // The most detailed tiles at the start point can take a while to load.
    const ground = await Promise.race([
      scene
        .clampToHeightMostDetailed([Cartesian3.fromDegrees(lon, lat, 2000)])
        .then(([p]) => (p ? Cartographic.fromCartesian(p).height : undefined)),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 30_000)),
    ]);
    if (ground !== undefined) return { groundAlt: ground };
    // Slow: take the height from whatever tiles are on screen, if any.
    const rough = scene.sampleHeight(Cartographic.fromDegrees(lon, lat));
    if (rough !== undefined && failures === 0) {
      return {
        groundAlt: rough,
        warning: `Ground height at the start from coarse 3D tiles: ${rough.toFixed(1)} m`,
      };
    }
    scene.primitives.remove(this.tileset);
    this.tileset = null;
    scene.globe.show = true;
    const why = failures > 0 ? `${failures} errors, e.g. "${lastFailure}"` : "timed out";
    return { groundAlt: 0, warning: `3D tiles didn't load (${why}): showing OpenStreetMap` };
  }

  async addAircraft(): Promise<void> {
    this.aircraft = await Model.fromGltfAsync({
      url: `data:model/gltf+json,${encodeURIComponent(JSON.stringify(aircraftGltf()))}`,
      // Already in the body frame: no glTF y-up conversion.
      upAxis: Axis.Z,
      forwardAxis: Axis.X,
      minimumPixelSize: 48,
    });
    this.viewer.scene.primitives.add(this.aircraft);
  }

  showTarget(lat: number, lon: number, alt: number | null): void {
    this.placeMarker(this.target, lat, lon, alt);
  }

  showRoi(lat: number, lon: number, alt: number | null): void {
    this.placeMarker(this.roi, lat, lon, alt);
  }

  hideRoi(): void {
    this.roi.show = false;
  }

  private placeMarker(e: Entity, lat: number, lon: number, alt: number | null): void {
    e.position = Cartesian3.fromDegrees(lon, lat, alt ?? 0) as never;
    e.show = true;
  }

  /**
   * Calls back with the place right-clicked (lat, lon, height) and where on
   * the page (client x, y), for a context menu.
   */
  onContextMenu(handler: (lat: number, lon: number, height: number, x: number, y: number) => void): void {
    const canvas = this.viewer.scene.canvas;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    const events = new ScreenSpaceEventHandler(canvas);
    events.setInputAction((e: { position: Cartesian2 }) => {
      const scene = this.viewer.scene;
      let picked: Cartesian3 | undefined;
      if (scene.pickPositionSupported) picked = scene.pickPosition(e.position);
      if (picked === undefined) {
        const ray = this.viewer.camera.getPickRay(e.position);
        if (ray) picked = scene.globe.pick(ray, scene);
      }
      if (picked === undefined) return;
      const c = Cartographic.fromCartesian(picked);
      const rect = canvas.getBoundingClientRect();
      handler(
        CesiumMath.toDegrees(c.latitude),
        CesiumMath.toDegrees(c.longitude),
        c.height,
        rect.left + e.position.x,
        rect.top + e.position.y,
      );
    }, ScreenSpaceEventType.RIGHT_CLICK);
  }

  /** A camera pose: where it is, where it looks and its field of view. */
  private pose(destination: Cartesian3, direction: Cartesian3, up: Cartesian3, fovDeg: number, near: number): Pose {
    return { destination, direction, up, fovDeg, near };
  }

  private applyPose(p: Pose): void {
    const camera = this.viewer.camera;
    camera.setView({ destination: p.destination, orientation: { direction: p.direction, up: p.up } });
    const frustum = camera.frustum as PerspectiveFrustum;
    frustum.fov = CesiumMath.toRadians(p.fovDeg);
    frustum.near = p.near;
  }

  /**
   * Draws a frame (call once per animation frame instead of Cesium's own
   * loop): `main` in Cesium's own canvas (null when it's covered, e.g. by
   * the big map) and each of `windows` in its canvas. All views render the
   * one scene, so they share one set of tiles. With a main view, the windows
   * take turns rendering every other frame; without one, one window a frame.
   */
  render(state: SimState | null, main: CameraMode | null, windows: CameraWindow[]): void {
    const viewer = this.viewer;
    viewer.resize();
    if (state === null) {
      viewer.render();
      return;
    }
    const position = Cartesian3.fromDegrees(state.lon, state.lat, state.alt + this.altOffset);
    const body = bodyToFixed(position, state.roll, state.pitch, state.yaw);
    if (this.aircraft) {
      this.aircraft.modelMatrix = Matrix4.fromRotationTranslation(body, position);
    }
    const poses: Record<CameraMode, Pose> = {
      chase: this.chasePose(position, state),
      gimbal: this.gimbalPose(position, body, state),
    };
    const visible = windows.filter((w) => w.canvas.clientWidth > 0);
    const frame = this.frame++;
    const turn = main === null ? frame : frame % 2 === 0 ? frame / 2 : null;
    if (turn !== null && visible.length > 0) {
      const w = visible[turn % visible.length];
      this.applyPose(poses[w.mode]);
      if (this.aircraft) this.aircraft.show = w.mode !== "gimbal";
      viewer.scene.render(viewer.clock.currentTime);
      this.copyTo(w.canvas);
    }
    if (main !== null) {
      this.applyPose(poses[main]);
      if (this.aircraft) this.aircraft.show = main !== "gimbal";
      viewer.render();
    }
  }

  /** Copies the frame just rendered into a canvas, cropped to its shape. */
  private copyTo(dst: HTMLCanvasElement): void {
    const src = this.viewer.scene.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(dst.clientWidth * dpr);
    const h = Math.round(dst.clientHeight * dpr);
    if (dst.width !== w || dst.height !== h) {
      dst.width = w;
      dst.height = h;
    }
    const scale = Math.min(src.width / w, src.height / h);
    const sw = w * scale;
    const sh = h * scale;
    dst.getContext("2d")!.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, w, h);
  }

  private chasePose(position: Cartesian3, state: SimState): Pose {
    // 12 m behind and 3.5 m above, on a heading that follows the
    // aircraft's (not its roll or pitch) with a ~0.6 s lag, so turns show.
    const now = performance.now();
    const dt = Math.min((now - this.lastFrameMs) / 1000, 1);
    this.lastFrameMs = now;
    if (this.chaseYaw === null) {
      this.chaseYaw = state.yaw;
    } else {
      const diff = ((state.yaw - this.chaseYaw + 540) % 360) - 180;
      this.chaseYaw += diff * (1 - Math.exp(-dt / 0.6));
    }
    const level = bodyToFixed(position, 0, 0, this.chaseYaw);
    const offset = Matrix3.multiplyByVector(level, new Cartesian3(-12, 0, -3.5), new Cartesian3());
    const camera = Cartesian3.add(position, offset, new Cartesian3());
    const direction = Cartesian3.normalize(
      Cartesian3.subtract(position, camera, new Cartesian3()),
      new Cartesian3(),
    );
    const up = Cartesian3.normalize(position, new Cartesian3());
    const right = Cartesian3.cross(direction, up, new Cartesian3());
    Cartesian3.normalize(Cartesian3.cross(right, direction, up), up);
    return this.pose(camera, direction, up, CHASE_FOV_DEG, 1);
  }

  private gimbalPose(position: Cartesian3, body: Matrix3, state: SimState): Pose {
    const g = state.gimbal ?? { roll: 0, pitch: 0, yaw: 0 };
    const cam = Matrix3.multiply(body, eulerZYX(g.roll, g.pitch, g.yaw), new Matrix3());
    // Under the nose.
    const mount = Matrix3.multiplyByVector(body, new Cartesian3(0.3, 0, 0.1), new Cartesian3());
    const direction = Matrix3.multiplyByVector(cam, Cartesian3.UNIT_X, new Cartesian3());
    const up = Matrix3.multiplyByVector(cam, new Cartesian3(0, 0, -1), new Cartesian3());
    return this.pose(
      Cartesian3.add(position, mount, new Cartesian3()),
      direction,
      up,
      GIMBAL_HFOV_DEG / this.zoom,
      0.2,
    );
  }
}
