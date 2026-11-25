// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

import { defineConfig, type Connect, type Plugin } from "vite";
import cesium from "vite-plugin-cesium";

// SITL's WebAssembly threads need SharedArrayBuffer, which browsers only
// allow on cross-origin isolated pages. "credentialless" still lets the
// page load cross-origin map tiles that don't send CORP headers.
const isolate: Connect.NextHandleFunction = (_req, res, next) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
  next();
};

// On every response, including the Cesium files vite-plugin-cesium serves
// itself (its workers fail without them), so it goes before that plugin.
const crossOriginIsolation: Plugin = {
  name: "cross-origin-isolation",
  configureServer: (server) => void server.middlewares.use(isolate),
  configurePreviewServer: (server) => void server.middlewares.use(isolate),
};

export default defineConfig({
  plugins: [crossOriginIsolation, cesium()],
});
