// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// A floating window with a title bar and a close button, over the page but
// not blocking it (the simulation keeps flying behind it).

export class Dialog {
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  readonly toolbar: HTMLElement;
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  constructor(title: string, id: string) {
    this.root = document.createElement("section");
    this.root.className = "dialog";
    this.root.id = id;
    this.root.hidden = true;
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", title);
    const header = document.createElement("header");
    const h = document.createElement("h2");
    h.textContent = title;
    this.toolbar = document.createElement("div");
    this.toolbar.className = "toolbar";
    const close = document.createElement("button");
    close.className = "close";
    close.title = "Close";
    close.setAttribute("aria-label", `Close ${title}`);
    close.textContent = "×";
    close.onclick = () => this.close();
    header.append(h, this.toolbar, close);
    this.body = document.createElement("div");
    this.body.className = "dialog-body";
    this.root.append(header, this.body);
    document.body.append(this.root);
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    if (this.isOpen) return;
    this.root.hidden = false;
    this.onOpen();
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.onClose();
  }
}
