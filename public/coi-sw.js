// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Makes the page cross-origin isolated on hosts that can't set headers
// (src/isolation.ts registers it). SITL's WebAssembly threads need
// SharedArrayBuffer, which browsers only allow on cross-origin isolated
// pages, so this adds the two headers that ask for it to every response
// from this origin: the page, its scripts and their workers.
// "credentialless" still lets the page load cross-origin map tiles that
// don't send CORP headers. Cross-origin requests aren't touched.
//
// It also revalidates every file but the content-hashed assets/ with the
// server on each load. Hosts like GitHub Pages let browsers cache files for
// a while without asking, and the page, arduplane.js and arduplane.wasm keep
// their names across builds: after an update, an old one with new others
// would break the page.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  // Can't be fetched from here (a devtools quirk); let the browser do it.
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  e.respondWith(fetchFresh(req).then(isolate));
});

const HASHED = new URL("assets/", self.registration.scope).pathname;

function fetchFresh(req) {
  if (new URL(req.url).pathname.startsWith(HASHED) || req.cache === "no-store" || req.cache === "reload") {
    return fetch(req);
  }
  if (req.mode !== "navigate") return fetch(req, { cache: "no-cache" });
  // A navigation's Request can't be copied with changes: fetch its URL, and
  // hand a redirect (e.g. to add a trailing slash) back to the browser.
  return fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then((res) =>
    res.redirected ? Response.redirect(res.url, 302) : res,
  );
}

function isolate(res) {
  // Opaque responses (e.g. redirects of navigations) can't be rebuilt.
  if (res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
