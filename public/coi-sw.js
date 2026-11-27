// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Makes the page cross-origin isolated on hosts that can't set headers
// (src/isolation.ts registers it). SITL's WebAssembly threads need
// SharedArrayBuffer, which browsers only allow on cross-origin isolated
// pages, so this adds the two headers that ask for it to every response
// from this origin: the page, its scripts and their workers.
// "credentialless" still lets the page load cross-origin map tiles that
// don't send CORP headers. Cross-origin requests aren't touched.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  // Can't be fetched from here (a devtools quirk); let the browser do it.
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  e.respondWith(fetch(req).then(isolate));
});

function isolate(res) {
  // Opaque responses (e.g. redirects of navigations) can't be rebuilt.
  if (res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
