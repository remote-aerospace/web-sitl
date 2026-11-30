// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

import { defineConfig } from "vite";
import cesium from "vite-plugin-cesium";

// No special headers: public/coi-sw.js makes the page cross-origin isolated
// (see src/isolation.ts).
export default defineConfig({
  plugins: [cesium()],
});
