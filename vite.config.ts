// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

/// <reference types="node" />

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import cesium from "vite-plugin-cesium";

// The built site needs no special headers: public/coi-sw.js makes the page
// cross-origin isolated (see src/isolation.ts). The dev server sends them
// itself instead, so that the service worker isn't left on localhost:5173
// for whatever is served there next.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

// The licences of what's bundled into the page, served at licenses/ for the
// About dialog. (ArduPilot's is next to it in ardupilot/, from its build.)
// Plain text, so that browsers show them rather than download them.
const LICENSES: Record<string, string> = {
  "licenses/web-sitl.txt": "LICENSE",
  // Apache 2.0, followed by the notices of the libraries Cesium includes.
  "licenses/cesium.txt": "node_modules/cesium/LICENSE.md",
  // MIT. The CodeMirror packages and the small libraries they use share it.
  "licenses/codemirror.txt": "node_modules/@codemirror/view/LICENSE",
};

function licenses(): Plugin {
  return {
    name: "licenses",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = LICENSES[(req.url ?? "").split("?")[0].replace(/^\//, "")];
        if (!file) return next();
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of Object.entries(LICENSES))
        this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
    },
  };
}

/** The commit the site is built from, for the About dialog ("" if unknown). */
function commit(): string {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export default defineConfig({
  plugins: [cesium(), licenses()],
  define: { __COMMIT__: JSON.stringify(commit()) },
  server: { headers: isolation },
});
