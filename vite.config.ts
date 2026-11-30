// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

import { defineConfig } from "vite";
import cesium from "vite-plugin-cesium";

// The built site needs no special headers: public/coi-sw.js makes the page
// cross-origin isolated (see src/isolation.ts). The dev server sends them
// itself instead, so that the service worker isn't left on localhost:5173
// for whatever is served there next.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

export default defineConfig({
  plugins: [cesium()],
  server: { headers: isolation },
});
