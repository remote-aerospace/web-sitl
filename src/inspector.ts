// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// MAVLink inspector: every message type the autopilot sends, per system and
// component, with its rate and count, and the selected one's latest fields.

import { Dialog } from "./dialog";
import { registerMessageDefs, type MessageDef, type Received } from "./mavlink/codec";
import type { Vehicle } from "./vehicle";

interface Entry {
  key: string;
  name: string;
  systemId: number;
  componentId: number;
  count: number;
  /** Receive times in the last RATE_WINDOW_MS, for the rate. */
  times: number[];
  last: Record<string, unknown>;
}

const RATE_WINDOW_MS = 3000;
const REFRESH_MS = 250;

/** Typed messages have camelCase field names: show them as MAVLink's. */
const snake = (name: string) => name.replace(/([A-Z])/g, "_$1").toLowerCase();

function formatValue(v: unknown): string {
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(7)));
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return `[${v.map(formatValue).join(", ")}]`;
  if (typeof v === "string") return JSON.stringify(v);
  return String(v);
}

let dialectLoaded: Promise<void> | null = null;

/** Teaches the parser every message of the dialect (once, on first open). */
function loadDialect(): Promise<void> {
  dialectLoaded ??= import("./mavlink/all-messages").then(({ allMessages }) => {
    registerMessageDefs(
      allMessages.map(
        ([id, name, crcExtra, minLength, fields]): MessageDef<unknown> => ({
          id,
          name,
          crcExtra,
          minLength,
          fields: fields.map(([n, type, offset, length]) => ({ name: n, type, offset, length })),
        }),
      ),
    );
  });
  return dialectLoaded;
}

export class Inspector {
  private dialog = new Dialog("MAVLink Inspector", "inspector");
  private entries = new Map<string, Entry>();
  private selected: string | null = null;
  private timer = 0;
  private filter: HTMLInputElement;
  private systemSelect: HTMLSelectElement;
  private componentSelect: HTMLSelectElement;
  private list: HTMLUListElement;
  private detail: HTMLElement;
  private readonly tap = (msg: Received) => this.record(msg);

  constructor(private vehicle: Vehicle) {
    const side = document.createElement("div");
    side.className = "inspector-list";
    this.filter = document.createElement("input");
    this.filter.type = "search";
    this.filter.placeholder = "Filter message types…";
    this.filter.oninput = () => this.render();
    const selects = document.createElement("div");
    selects.className = "selects";
    this.systemSelect = document.createElement("select");
    this.componentSelect = document.createElement("select");
    this.systemSelect.setAttribute("aria-label", "Filter by system");
    this.componentSelect.setAttribute("aria-label", "Filter by component");
    this.systemSelect.onchange = () => this.render();
    this.componentSelect.onchange = () => this.render();
    selects.append(this.systemSelect, this.componentSelect);
    this.list = document.createElement("ul");
    side.append(this.filter, selects, this.list);
    this.detail = document.createElement("div");
    this.detail.className = "inspector-detail";
    this.dialog.body.append(side, this.detail);
    this.dialog.onOpen = () => {
      void loadDialect();
      this.vehicle.taps.add(this.tap);
      this.timer = window.setInterval(() => this.render(), REFRESH_MS);
      this.render();
      this.filter.focus();
    };
    this.dialog.onClose = () => {
      this.vehicle.taps.delete(this.tap);
      clearInterval(this.timer);
    };
  }

  toggle(): void {
    if (this.dialog.isOpen) this.dialog.close();
    else this.dialog.open();
  }

  private record(msg: Received): void {
    const key = `${msg.systemId}:${msg.componentId}:${msg.name}`;
    let e = this.entries.get(key);
    if (e === undefined) {
      e = { key, name: msg.name, systemId: msg.systemId, componentId: msg.componentId, count: 0, times: [], last: {} };
      this.entries.set(key, e);
    }
    const now = performance.now();
    e.count++;
    e.times.push(now);
    e.last = msg.message as unknown as Record<string, unknown>;
  }

  private fillSelect(select: HTMLSelectElement, ids: number[], all: string, label: string): void {
    const value = select.value;
    const options = [["", all], ...ids.map((id) => [String(id), `${label} ${id}`])];
    if (select.options.length !== options.length || [...select.options].some((o, i) => o.value !== options[i][0])) {
      select.replaceChildren(
        ...options.map(([v, text]) => {
          const o = document.createElement("option");
          o.value = v;
          o.textContent = text;
          return o;
        }),
      );
      select.value = options.some(([v]) => v === value) ? value : "";
    }
  }

  private render(): void {
    const now = performance.now();
    for (const e of this.entries.values()) {
      while (e.times.length && now - e.times[0] > RATE_WINDOW_MS) e.times.shift();
    }
    const all = [...this.entries.values()];
    const systems = [...new Set(all.map((e) => e.systemId))].sort((a, b) => a - b);
    this.fillSelect(this.systemSelect, systems, "All systems", "System");
    const system = this.systemSelect.value === "" ? null : Number(this.systemSelect.value);
    const components = [
      ...new Set(all.filter((e) => system === null || e.systemId === system).map((e) => e.componentId)),
    ].sort((a, b) => a - b);
    this.fillSelect(this.componentSelect, components, "All components", "Component");
    const component = this.componentSelect.value === "" ? null : Number(this.componentSelect.value);
    const prefix = this.filter.value.trim().toUpperCase();
    const shown = all
      .filter(
        (e) =>
          e.name.startsWith(prefix) &&
          (system === null || e.systemId === system) &&
          (component === null || e.componentId === component),
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.systemId - b.systemId || a.componentId - b.componentId);
    if (!shown.some((e) => e.key === this.selected)) this.selected = shown[0]?.key ?? null;

    const rate = (e: Entry) => (e.times.length / RATE_WINDOW_MS) * 1000;
    const stats = (e: Entry) =>
      `System ${e.systemId} · Component ${e.componentId} · ${rate(e).toFixed(1)} Hz · ${e.count}`;
    if (shown.length === 0) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = all.length === 0 ? "No messages received yet" : "No matching message types";
      this.list.replaceChildren(li);
    } else {
      this.list.replaceChildren(
        ...shown.map((e) => {
          const li = document.createElement("li");
          li.className = e.key === this.selected ? "selected" : "";
          const name = document.createElement("span");
          name.className = "name";
          name.textContent = e.name;
          const s = document.createElement("span");
          s.className = "stats";
          s.textContent = stats(e);
          li.append(name, s);
          li.onclick = () => {
            this.selected = e.key;
            this.render();
          };
          return li;
        }),
      );
    }

    const e = this.selected === null ? undefined : this.entries.get(this.selected);
    if (e === undefined) {
      this.detail.replaceChildren();
      return;
    }
    const title = document.createElement("h3");
    const link = document.createElement("a");
    link.href = `https://mavlink.io/en/messages/ardupilotmega.html#${e.name}`;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = e.name;
    title.append(link);
    const s = document.createElement("p");
    s.className = "stats";
    s.textContent = stats(e);
    const table = document.createElement("table");
    for (const [k, v] of Object.entries(e.last)) {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.textContent = snake(k);
      const td = document.createElement("td");
      td.textContent = formatValue(v);
      tr.append(th, td);
      table.append(tr);
    }
    this.detail.replaceChildren(title, s, table);
  }
}
