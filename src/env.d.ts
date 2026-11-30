// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google Maps Platform key with the Map Tiles API, for 3D tiles. */
  readonly VITE_GOOGLE_MAPS_API_KEY?: string;
  /** Or a Cesium ion token, for Google's 3D tiles through Cesium ion. */
  readonly VITE_CESIUM_ION_TOKEN?: string;
}

declare module "*.parm?raw" {
  const content: string;
  export default content;
}

/** The git commit the site was built from, or "" if unknown. */
declare const __COMMIT__: string;
