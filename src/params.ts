// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Parameter editor, laid out like QGroundControl's: groups on the left,
// a searchable table of names, values, units and descriptions on the right,
// with descriptions, ranges, named values and bitmasks from ArduPilot's
// parameter metadata (apm.pdef.json, made by scripts/build-ardupilot.sh).
//
// ArduPilot can't reboot in a browser, and a reload starts from defaults, so
// changed values are kept in the browser (savedParams) and given to SITL as
// extra defaults on the next start: they survive reloads, and parameters
// that need a reboot take effect after one.

import { Dialog } from "./dialog";
import type { Param, Vehicle } from "./vehicle";

interface ParamMeta {
  DisplayName?: string;
  Description?: string;
  Units?: string;
  Range?: { low: string; high: string };
  Values?: Record<string, string>;
  Bitmask?: Record<string, string>;
  RebootRequired?: string;
  Increment?: string;
}

const STORAGE_KEY = "web-sitl.params";
const CHANGED = "Changed";
const ALL = "All";

/** Values changed in the editor, to apply at the next start. */
export function savedParams(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Forgets the values changed in the editor. */
export function clearSavedParams(): void {
  saveParams({});
}

function saveParams(params: Record<string, number>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(params));
  } catch {
    // Private mode etc.: changes last until the page reloads.
  }
}

/** savedParams() as parameter-file lines. */
export function savedParamsFile(): string {
  return Object.entries(savedParams())
    .map(([name, value]) => `${name} ${value}`)
    .join("\n");
}

let metadata: Promise<Map<string, ParamMeta>> | null = null;

function loadMetadata(): Promise<Map<string, ParamMeta>> {
  metadata ??= fetch(new URL("ardupilot/apm.pdef.json", new URL(import.meta.env.BASE_URL, location.href)))
    .then((r) => (r.ok ? r.json() : {}))
    .then((groups: Record<string, Record<string, ParamMeta>>) => {
      const m = new Map<string, ParamMeta>();
      for (const group of Object.values(groups)) for (const [name, meta] of Object.entries(group)) m.set(name, meta);
      return m;
    })
    .catch(() => new Map());
  return metadata;
}

const isInteger = (p: Param) => p.type !== 9 && p.type !== 10;
const format = (p: Param, v = p.value) => (isInteger(p) ? String(Math.round(v)) : String(Number(v.toPrecision(6))));
const groupOf = (name: string) => (name.includes("_") ? name.slice(0, name.indexOf("_")) : name);

export class ParamEditor {
  private dialog = new Dialog("Parameters", "params");
  private meta = new Map<string, ParamMeta>();
  private group = ALL;
  private search: HTMLInputElement;
  private progress: HTMLElement;
  private banner: HTMLElement;
  private groups: HTMLUListElement;
  private table: HTMLTableSectionElement;
  private rows = new Map<string, { value: HTMLElement; tr: HTMLTableRowElement }>();
  private requested = false;
  private renderTimer = 0;
  private rebootNeeded = new Set<string>();
  private readonly listener = (p: Param) => this.onParam(p);

  constructor(private vehicle: Vehicle) {
    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.placeholder = "Search names and descriptions…";
    this.search.oninput = () => this.render();
    this.progress = document.createElement("span");
    this.progress.className = "progress";
    const refresh = document.createElement("button");
    refresh.textContent = "Refresh";
    refresh.title = "Download all parameters again";
    refresh.onclick = () => {
      this.vehicle.params.clear();
      this.vehicle.requestParams();
      this.render();
    };
    const reset = document.createElement("button");
    reset.textContent = "Reset changes";
    reset.title = "Forget the values changed here; they go back to the defaults at the next reload";
    reset.onclick = () => {
      saveParams({});
      this.showBanner("Changes forgotten: reload the page to start from the defaults again.");
      this.render();
    };
    this.dialog.toolbar.append(this.search, this.progress, refresh, reset);

    this.banner = document.createElement("div");
    this.banner.className = "banner";
    this.banner.hidden = true;
    this.groups = document.createElement("ul");
    this.groups.className = "param-groups";
    const tableWrap = document.createElement("div");
    tableWrap.className = "param-table";
    const table = document.createElement("table");
    table.innerHTML = "<thead><tr><th>Name</th><th>Value</th><th>Units</th><th>Description</th></tr></thead>";
    this.table = document.createElement("tbody");
    table.append(this.table);
    tableWrap.append(this.banner, table);
    this.dialog.body.append(this.groups, tableWrap);

    this.dialog.onOpen = async () => {
      this.vehicle.paramListeners.add(this.listener);
      if (!this.requested) {
        this.requested = true;
        this.vehicle.requestParams();
      }
      this.meta = await loadMetadata();
      this.render();
      this.search.focus();
    };
    this.dialog.onClose = () => this.vehicle.paramListeners.delete(this.listener);
  }

  toggle(): void {
    if (this.dialog.isOpen) this.dialog.close();
    else this.dialog.open();
  }

  private onParam(p: Param): void {
    const row = this.rows.get(p.name);
    if (row && !row.tr.contains(document.activeElement)) this.setCell(row.value, p);
    // While downloading, redraw now and then (not on every one of ~1000).
    if (!this.renderTimer) {
      this.renderTimer = window.setTimeout(() => {
        this.renderTimer = 0;
        const loading = this.vehicle.params.size < this.vehicle.paramCount;
        if (row === undefined || loading || this.vehicle.params.size === this.vehicle.paramCount) this.render();
      }, 500);
    }
  }

  private showBanner(text: string, reload = false): void {
    this.banner.replaceChildren(text);
    if (reload) {
      const b = document.createElement("button");
      b.textContent = "Reload";
      b.onclick = () => location.reload();
      this.banner.append(" ", b);
    }
    this.banner.hidden = false;
  }

  private render(): void {
    // Don't pull the table out from under someone typing in it.
    if (this.table.contains(document.activeElement)) return;
    const params = [...this.vehicle.params.values()].sort((a, b) => a.name.localeCompare(b.name));
    const total = this.vehicle.paramCount;
    this.progress.textContent = total === 0 ? "Loading…" : `${params.length} / ${total}`;
    if (total > 0 && params.length < total && params.length > 0) {
      // Fill in any that got lost on the way, once the stream has died down.
      clearTimeout(this.missingTimer);
      this.missingTimer = window.setTimeout(() => void this.vehicle.requestMissingParams(), 3000);
    }

    const saved = savedParams();
    const counts = new Map<string, number>();
    for (const p of params) counts.set(groupOf(p.name), (counts.get(groupOf(p.name)) ?? 0) + 1);
    const groupNames = [ALL, CHANGED, ...[...counts.keys()].sort()];
    this.groups.replaceChildren(
      ...groupNames.map((g) => {
        const li = document.createElement("li");
        const n = g === ALL ? params.length : g === CHANGED ? Object.keys(saved).length : counts.get(g)!;
        li.textContent = `${g} `;
        const count = document.createElement("span");
        count.className = "count";
        count.textContent = String(n);
        li.append(count);
        li.className = g === this.group ? "selected" : "";
        li.onclick = () => {
          this.group = g;
          this.render();
        };
        return li;
      }),
    );

    const q = this.search.value.trim().toLowerCase();
    const shown = params.filter((p) => {
      if (q) {
        const m = this.meta.get(p.name);
        return (
          p.name.toLowerCase().includes(q) ||
          (m?.DisplayName ?? "").toLowerCase().includes(q) ||
          (m?.Description ?? "").toLowerCase().includes(q)
        );
      }
      if (this.group === ALL) return true;
      if (this.group === CHANGED) return p.name in saved;
      return groupOf(p.name) === this.group;
    });
    this.rows.clear();
    this.table.replaceChildren(...shown.map((p) => this.row(p, p.name in saved)));
  }

  private missingTimer = 0;

  private row(p: Param, changed: boolean): HTMLTableRowElement {
    const m = this.meta.get(p.name);
    const tr = document.createElement("tr");
    if (changed) tr.className = "changed";
    const name = document.createElement("td");
    name.className = "name";
    name.textContent = p.name;
    const value = document.createElement("td");
    value.className = "value";
    this.setCell(value, p);
    const units = document.createElement("td");
    units.className = "units";
    units.textContent = m?.Units ?? "";
    const desc = document.createElement("td");
    desc.className = "desc";
    if (m?.DisplayName) {
      const b = document.createElement("strong");
      b.textContent = m.DisplayName;
      desc.append(b);
    }
    const extra: string[] = [];
    if (m?.Range) extra.push(`${m.Range.low} to ${m.Range.high}`);
    if (m?.RebootRequired === "True") extra.push("reboot required");
    if (extra.length) desc.append(` (${extra.join(", ")})`);
    if (m?.Description) {
      const d = document.createElement("div");
      d.textContent = m.Description;
      desc.append(d);
    }
    tr.append(name, value, units, desc);
    this.rows.set(p.name, { value, tr });
    return tr;
  }

  /**
   * The value cell: a dropdown for named values, checkboxes for bitmasks,
   * else a text box. Handlers read the parameter's current value (not `p`,
   * which may be stale by then), and each edit redraws the cell.
   */
  private setCell(cell: HTMLElement, p: Param): void {
    const m = this.meta.get(p.name);
    const current = () => this.vehicle.params.get(p.name) ?? p;
    const commit = async (v: number) => {
      if (!Number.isFinite(v) || v === current().value) {
        this.setCell(cell, current());
        return;
      }
      cell.classList.add("pending");
      try {
        const got = await this.vehicle.setParam(p.name, v);
        const saved = savedParams();
        saved[p.name] = got;
        saveParams(saved);
        if (m?.RebootRequired === "True") {
          this.rebootNeeded.add(p.name);
          this.showBanner(
            `${[...this.rebootNeeded].join(", ")} need${this.rebootNeeded.size === 1 ? "s" : ""} a reboot. ` +
              "ArduPilot can't reboot in a browser: reload the page (changed values are kept).",
            true,
          );
        }
        cell.classList.remove("pending", "error");
      } catch {
        cell.classList.remove("pending");
        cell.classList.add("error");
      }
      this.setCell(cell, current());
      this.render();
    };

    if (m?.Values && isInteger(p)) {
      const select = document.createElement("select");
      const entries = Object.entries(m.Values).sort((a, b) => Number(a[0]) - Number(b[0]));
      if (!entries.some(([k]) => Number(k) === p.value)) entries.unshift([format(p), "(other)"]);
      for (const [k, label] of entries) {
        const o = document.createElement("option");
        o.value = k;
        o.textContent = `${label} (${k})`;
        select.append(o);
      }
      select.value = entries.find(([k]) => Number(k) === p.value)![0];
      select.onchange = () => void commit(Number(select.value));
      cell.replaceChildren(select);
      return;
    }

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.value = format(p);
    input.onkeydown = (e) => {
      if (e.key === "Enter") input.blur();
      if (e.key === "Escape") {
        input.value = format(current());
        input.blur();
        e.stopPropagation();
      }
    };
    input.onchange = () => void commit(Number(input.value));
    cell.replaceChildren(input);

    if (m?.Bitmask && isInteger(p)) {
      const bits = document.createElement("div");
      bits.className = "bits";
      for (const [bit, label] of Object.entries(m.Bitmask).sort((a, b) => Number(a[0]) - Number(b[0]))) {
        const l = document.createElement("label");
        const c = document.createElement("input");
        c.type = "checkbox";
        const mask = 2 ** Number(bit);
        c.checked = Math.floor(p.value / mask) % 2 === 1;
        c.onchange = () => {
          const v = current().value;
          const set = Math.floor(v / mask) % 2 === 1;
          void commit(c.checked === set ? v : c.checked ? v + mask : v - mask);
        };
        l.append(c, ` ${label}`);
        bits.append(l);
      }
      cell.append(bits);
    }
  }
}
