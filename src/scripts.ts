// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Lua scripts for ArduPilot's own scripting, running inside ArduPlane, as
// kept in the browser. Enabled ones are loaded at every start, like scripts
// on a flight controller's SD card; the editor (script-editor.ts, loaded
// when first opened) runs them without a reboot.

export interface Script {
  name: string;
  source: string;
  enabled: boolean;
}

const STORAGE_KEY = "web-sitl.scripts";
export const API_DOCS = "https://ardupilot.org/plane/docs/common-lua-scripts.html";

const STARTER: Script = {
  name: "hello.lua",
  enabled: true,
  source: `-- A Lua script running inside ArduPlane, as on a flight controller.
-- Edit it, then press Run (Ctrl/Cmd+Enter) to load it.
-- The API: ${API_DOCS}
-- More examples (a figure 8, and ArduPilot's own) are under
-- "Add an example…", bottom left.

local INTERVAL_MS = 5000

-- Severity 6 is info; 0-3 show as errors, 4 as warnings.
gcs:send_text(6, "hello.lua loaded")

-- Called every INTERVAL_MS (it says when to call it next).
function update()
  local loc = ahrs:get_location()
  if loc then
    gcs:send_text(6, string.format("Hello from Lua: %.1f m, %s",
      loc:alt() / 100, arming:is_armed() and "armed" or "disarmed"))
  end
  return update, INTERVAL_MS
end

return update, INTERVAL_MS
`,
};

/** The scripts kept in the browser (a starter script the first time). */
export function savedScripts(): Script[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [{ ...STARTER }];
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (s): s is Script =>
        s && typeof s.name === "string" && typeof s.source === "string" && typeof s.enabled === "boolean",
    );
  } catch {
    return [];
  }
}

export function saveScripts(scripts: Script[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scripts));
  } catch {
    // Private mode etc.: scripts last until the page reloads.
  }
}

/** The enabled scripts, as files for SITL's scripts directory. */
export function enabledScriptFiles(scripts = savedScripts()): Record<string, string> {
  return Object.fromEntries(scripts.filter((s) => s.enabled).map((s) => [s.name, s.source]));
}

/**
 * The enabled scripts to load at start: none until scripts have been saved,
 * so the starter script only runs once someone runs it.
 */
export function startupScriptFiles(): Record<string, string> {
  try {
    if (localStorage.getItem(STORAGE_KEY) === null) return {};
  } catch {
    return {};
  }
  return enabledScriptFiles();
}

/** Disables every script (they stay in the browser). */
export function disableAllScripts(): void {
  saveScripts(savedScripts().map((s) => ({ ...s, enabled: false })));
}
