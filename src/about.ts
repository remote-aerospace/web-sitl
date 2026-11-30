// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// The About dialog: what this is, where its source is, and the licences and
// credits of what it's built from.

import { Dialog } from "./dialog";

const REPO = "https://github.com/remote-aerospace/web-sitl";

export class About {
  private dialog = new Dialog("About", "about");

  constructor() {
    const base = new URL(import.meta.env.BASE_URL, location.href);
    const local = (path: string) => new URL(path, base).href;
    const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
    const version = __COMMIT__
      ? `Built from commit ${link(`${REPO}/tree/${__COMMIT__}`, `<code>${__COMMIT__.slice(0, 7)}</code>`)}.`
      : "";

    const body = document.createElement("div");
    body.className = "about";
    body.innerHTML = `
      <p class="lead"><strong>web-sitl</strong>: ArduPlane's software-in-the-loop
        simulator, a 3D view and a basic ground station, all running in your browser.
        It's a simulator, for trying things out: not for planning real flights.</p>
      <p>${link(REPO, "Source code on GitHub")} · ${link(`${REPO}/issues`, "Report a problem")}</p>
      <p>Copyright © 2026 Remote Aero AB. web-sitl is free software under the
        ${link(local("licenses/web-sitl.txt"), "MIT License")}, provided as is,
        without warranty of any kind. ${version}</p>

      <h3>Built with</h3>
      <ul>
        <li>${link("https://ardupilot.org", "ArduPilot")}'s ArduPlane, compiled to
          WebAssembly, with a few patches. ArduPilot is free software under the
          ${link(local("ardupilot/COPYING.txt"), "GNU GPL version 3 or later")};
          ${link(local("ardupilot/SOURCE.txt"), "where to get the source")} of the
          build used here.</li>
        <li>${link("https://cesium.com/platform/cesiumjs/", "CesiumJS")}, under the
          ${link(local("licenses/cesium.txt"), "Apache License 2.0")} (with the
          licences of the libraries it includes).</li>
        <li>${link("https://codemirror.net", "CodeMirror")}, for the Lua script editor,
          under the ${link(local("licenses/codemirror.txt"), "MIT License")}.</li>
        <li>Code generated from the ${link("https://mavlink.io", "MAVLink")} message
          definitions, under the
          ${link("https://github.com/mavlink/mavlink/blob/master/COPYING", "MIT License")}.</li>
      </ul>

      <h3>Map data</h3>
      <ul>
        <li>3D view: Google Photorealistic 3D Tiles (${link(
          "https://cloud.google.com/maps-platform/terms",
          "Google Maps Platform terms",
        )}), through ${link("https://cesium.com/platform/cesium-ion/", "Cesium ion")} when
          that's how the page is set up; otherwise OpenStreetMap.</li>
        <li>2D map: © ${link("https://www.openstreetmap.org/copyright", "OpenStreetMap contributors")},
          under the Open Database License.</li>
        <li>Terrain heights: ${link(
          "https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
          "AWS Terrain Tiles",
        )} and their sources.</li>
      </ul>
      <p class="note">The 3D view's own credits are along its bottom edge.</p>
    `;
    this.dialog.body.append(body);
  }

  toggle(): void {
    if (this.dialog.isOpen) this.dialog.close();
    else this.dialog.open();
  }
}
