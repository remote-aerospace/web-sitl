// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Lua script editor: ArduPilot's own scripting, running inside ArduPlane.
// Run writes the enabled scripts into SITL's scripts directory and restarts
// scripting to load them, with no reboot. Their messages (gcs:send_text,
// and Lua's errors) arrive as STATUSTEXT and show in the console under the
// editor. Loaded when first opened: CodeMirror is most of its size.

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, StreamLanguage } from "@codemirror/language";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { Dialog } from "./dialog";
import { API_DOCS, enabledScriptFiles, savedScripts, saveScripts, type Script } from "./scripts";
import type { Sitl } from "./sitl";
import type { LogLevel, Vehicle } from "./vehicle";

const MAX_CONSOLE_LINES = 500;

/** A file name ArduPilot will load: no directories, ending in .lua. */
function cleanName(name: string): string | null {
  let n = name.trim().replace(/[\\/:*?"<>|\s]+/g, "_");
  if (!n) return null;
  if (!n.toLowerCase().endsWith(".lua")) n += ".lua";
  return n;
}

const base = () => new URL(import.meta.env.BASE_URL, location.href);

/** This app's own example scripts (src/lua), by file name. */
const OWN_EXAMPLES: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>("./lua/*.lua", { query: "?raw", import: "default", eager: true }),
  ).map(([path, source]) => [path.slice(path.lastIndexOf("/") + 1), source]),
);

export class ScriptEditor {
  private dialog = new Dialog("Lua Scripts", "scripts");
  private scripts = savedScripts();
  private selected = 0;
  private list: HTMLUListElement;
  private console: HTMLOListElement;
  private status: HTMLElement;
  private examples: HTMLSelectElement;
  private editor: EditorView;
  /** Whether the scripts changed since they were last written to SITL. */
  private dirty = false;
  private saveTimer = 0;

  /** backlog: messages that arrived before the editor was loaded. */
  constructor(
    private vehicle: Vehicle,
    private sitl: Sitl,
    backlog: [string, LogLevel, Date][] = [],
  ) {
    const run = document.createElement("button");
    run.className = "primary";
    run.textContent = "Run";
    run.title = "Load the enabled scripts into ArduPlane and restart scripting (Ctrl/Cmd+Enter)";
    run.onclick = () => this.run();
    const stop = document.createElement("button");
    stop.textContent = "Stop";
    stop.title = "Stop all scripts";
    stop.onclick = () => {
      this.vehicle.stopScripts();
      this.print("Stopping scripts", "info");
    };
    this.status = document.createElement("span");
    this.status.className = "progress";
    const docs = document.createElement("a");
    docs.href = API_DOCS;
    docs.target = "_blank";
    docs.rel = "noopener";
    docs.textContent = "API docs";
    this.dialog.toolbar.append(this.status, docs, stop, run);

    // Left: the scripts, with buttons to add, rename and delete them, and
    // ArduPilot's examples.
    const side = document.createElement("div");
    side.className = "script-side";
    this.list = document.createElement("ul");
    this.list.className = "script-list";
    const buttons = document.createElement("div");
    buttons.className = "script-buttons";
    const add = document.createElement("button");
    add.textContent = "New";
    add.onclick = () => this.add("script.lua", "-- \n\nfunction update()\n  return update, 1000\nend\n\nreturn update, 1000\n");
    const rename = document.createElement("button");
    rename.textContent = "Rename";
    rename.onclick = () => this.rename();
    const remove = document.createElement("button");
    remove.textContent = "Delete";
    remove.onclick = () => this.remove();
    buttons.append(add, rename, remove);
    this.examples = document.createElement("select");
    this.examples.title = "Example scripts: this app's, and ArduPilot's (libraries/AP_Scripting/examples)";
    this.examples.onchange = () => void this.addExample(this.examples.value);
    this.resetExamples();
    const own = document.createElement("optgroup");
    own.label = "For this plane";
    for (const n of Object.keys(OWN_EXAMPLES)) {
      const o = document.createElement("option");
      o.value = o.textContent = n;
      own.append(o);
    }
    this.ardupilotExamples.label = "ArduPilot's examples";
    this.examples.append(own, this.ardupilotExamples);
    side.append(this.list, buttons, this.examples);

    // Right: the editor over the console.
    const main = document.createElement("div");
    main.className = "script-main";
    const editorWrap = document.createElement("div");
    editorWrap.className = "script-editor";
    this.editor = new EditorView({
      parent: editorWrap,
      state: this.state(this.current?.source ?? ""),
    });
    this.console = document.createElement("ol");
    this.console.className = "script-console";
    main.append(editorWrap, this.console);
    this.dialog.body.append(side, main);

    this.dialog.onOpen = () => {
      void this.loadExampleIndex();
      this.render();
      this.editor.focus();
    };
    this.dialog.onClose = () => this.flushSave();
    // Always, so that messages from scripts loaded at start are there to read.
    for (const [text, level, time] of backlog) this.print(text, level, time);
    this.vehicle.textListeners.add((text, level) => this.print(text, level));
  }

  toggle(): void {
    if (this.dialog.isOpen) this.dialog.close();
    else this.dialog.open();
  }

  private get current(): Script | undefined {
    return this.scripts[this.selected];
  }

  private state(source: string): EditorState {
    return EditorState.create({
      doc: source,
      extensions: [
        lineNumbers(),
        history(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        StreamLanguage.define(lua),
        oneDark,
        EditorState.tabSize.of(2),
        EditorView.editable.of(this.current !== undefined),
        keymap.of([
          { key: "Mod-Enter", run: () => (this.run(), true) },
          { key: "Mod-s", run: () => (this.flushSave(), true), preventDefault: true },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || !this.current) return;
          this.current.source = u.state.doc.toString();
          this.changed();
        }),
      ],
    });
  }

  /** Keeps the scripts (soon) and marks them as not yet loaded. */
  private changed(): void {
    this.dirty = true;
    this.showStatus();
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.flushSave(), 500);
  }

  private flushSave(): void {
    clearTimeout(this.saveTimer);
    saveScripts(this.scripts);
  }

  private showStatus(): void {
    const n = this.scripts.filter((s) => s.enabled).length;
    this.status.textContent =
      `${n} enabled` + (this.dirty ? ": changed, Run to load" : "");
  }

  private select(i: number): void {
    this.selected = i;
    this.editor.setState(this.state(this.current?.source ?? ""));
    this.render();
  }

  private render(): void {
    this.list.replaceChildren(
      ...this.scripts.map((s, i) => {
        const li = document.createElement("li");
        li.className = i === this.selected ? "selected" : "";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = s.enabled;
        check.title = "Load this script when scripts run (and at every start)";
        check.onclick = (e) => e.stopPropagation();
        check.onchange = () => {
          s.enabled = check.checked;
          this.changed();
        };
        const name = document.createElement("span");
        name.textContent = s.name;
        li.append(check, name);
        li.onclick = () => this.select(i);
        return li;
      }),
    );
    if (this.scripts.length === 0) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No scripts: add one";
      this.list.append(li);
    }
    this.showStatus();
  }

  private uniqueName(name: string): string {
    const taken = new Set(this.scripts.map((s) => s.name));
    if (!taken.has(name)) return name;
    const stem = name.replace(/\.lua$/i, "");
    for (let i = 2; ; i++) if (!taken.has(`${stem}_${i}.lua`)) return `${stem}_${i}.lua`;
  }

  private add(name: string, source: string): void {
    this.scripts.push({ name: this.uniqueName(name), source, enabled: true });
    this.changed();
    this.select(this.scripts.length - 1);
    this.editor.focus();
  }

  private rename(): void {
    const s = this.current;
    if (!s) return;
    const answer = prompt("Rename script", s.name);
    if (answer === null) return;
    const name = cleanName(answer);
    if (name === null || name === s.name) return;
    if (this.scripts.some((o) => o.name === name)) {
      alert(`There's already a script called ${name}`);
      return;
    }
    s.name = name;
    this.changed();
    this.render();
  }

  private remove(): void {
    const s = this.current;
    if (!s || !confirm(`Delete ${s.name}? This can't be undone.`)) return;
    this.scripts.splice(this.selected, 1);
    this.changed();
    this.select(Math.min(this.selected, this.scripts.length - 1));
  }

  private examplesLoaded: Promise<void> | null = null;
  private ardupilotExamples = document.createElement("optgroup");

  private resetExamples(): void {
    const o = this.examples.options[0] ?? document.createElement("option");
    o.textContent = "Add an example…";
    o.value = "";
    if (!o.parentElement) this.examples.append(o);
    this.examples.value = "";
  }

  private loadExampleIndex(): Promise<void> {
    this.examplesLoaded ??= fetch(new URL("ardupilot/scripts/index.json", base()))
      .then((r) => (r.ok ? (r.json() as Promise<string[]>) : []))
      .then((names) => {
        for (const n of names) {
          const o = document.createElement("option");
          o.value = o.textContent = n;
          this.ardupilotExamples.append(o);
        }
        if (names.length === 0) throw new Error("no examples");
      })
      .catch(() => {
        this.examplesLoaded = null;
        this.ardupilotExamples.label = "ArduPilot's examples (unavailable)";
      });
    return this.examplesLoaded;
  }

  private async addExample(name: string): Promise<void> {
    this.resetExamples();
    if (!name) return;
    const own = OWN_EXAMPLES[name];
    if (own !== undefined) {
      // Written for this plane: ready to run.
      this.add(name, own);
      return;
    }
    try {
      const r = await fetch(new URL(`ardupilot/scripts/${encodeURIComponent(name)}`, base()));
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
      // Examples start disabled: some are for other vehicles or hardware.
      this.add(name, await r.text());
      this.current!.enabled = false;
      this.render();
    } catch (e) {
      this.print(`Couldn't load the example ${name}: ${e}`, "error");
    }
  }

  /** Writes the enabled scripts into SITL and restarts scripting. */
  private run(): void {
    this.flushSave();
    const files = enabledScriptFiles(this.scripts);
    this.sitl.writeScripts(files);
    this.vehicle.restartScripts();
    this.dirty = false;
    this.showStatus();
    const names = Object.keys(files);
    this.print(names.length ? `Running ${names.join(", ")}` : "No scripts enabled: stopping scripts", "info");
  }

  private print(text: string, level: LogLevel, at = new Date()): void {
    const li = document.createElement("li");
    li.className = level;
    const time = document.createElement("time");
    time.textContent = at.toLocaleTimeString();
    li.append(time, text);
    const atEnd = this.console.scrollTop + this.console.clientHeight >= this.console.scrollHeight - 4;
    this.console.append(li);
    while (this.console.children.length > MAX_CONSOLE_LINES) this.console.firstChild?.remove();
    if (atEnd) this.console.scrollTop = this.console.scrollHeight;
  }
}
