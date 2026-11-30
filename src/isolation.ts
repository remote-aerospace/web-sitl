// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// SITL's WebAssembly threads need SharedArrayBuffer, which browsers only
// allow on cross-origin isolated pages: ones served with COOP/COEP headers.
// So that any static host will do, a service worker (public/coi-sw.js) adds
// them; it only applies from the next load on, so the first visit reloads
// once.

const RELOADED = "web-sitl-isolation-reload";

/**
 * Resolves true if the page is cross-origin isolated, false if it can't be
 * (no service workers, e.g. private browsing or not HTTPS; or a browser
 * without COEP credentialless, e.g. Safari), and never if it's reloading.
 */
export async function ensureIsolated(): Promise<boolean> {
  // The dev server sends the headers itself (vite.config.ts): drop a service
  // worker that an earlier version registered here.
  if (import.meta.env.DEV) {
    await unregisterServiceWorker();
    return crossOriginIsolated;
  }
  if (crossOriginIsolated) {
    store((s) => s.removeItem(RELOADED));
    return true;
  }
  // Reloaded with the service worker and still not isolated: give up
  // rather than reload forever.
  if (typeof store((s) => s.getItem(RELOADED)) === "string") {
    store((s) => s.removeItem(RELOADED));
    return false;
  }
  if (!("serviceWorker" in navigator)) return false;
  const base = new URL(import.meta.env.BASE_URL, location.href);
  try {
    await navigator.serviceWorker.register(new URL("coi-sw.js", base), { scope: base.pathname });
    await navigator.serviceWorker.ready;
  } catch (e) {
    console.warn("Service worker:", e);
    return false;
  }
  // Without somewhere to note the reload, it could loop: don't.
  if (store((s) => s.setItem(RELOADED, "1")) === undefined) return false;
  location.reload();
  return new Promise(() => {});
}

async function unregisterServiceWorker(): Promise<void> {
  try {
    for (const r of (await navigator.serviceWorker?.getRegistrations()) ?? []) {
      if (r.active?.scriptURL.endsWith("/coi-sw.js")) await r.unregister();
    }
  } catch {
    // No service workers here: nothing to drop.
  }
}

/** Runs f on sessionStorage; undefined if that's unavailable. */
function store<T>(f: (s: Storage) => T): T | undefined {
  try {
    return f(sessionStorage) ?? (null as T);
  } catch {
    return undefined;
  }
}
