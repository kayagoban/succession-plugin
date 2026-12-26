#!/usr/bin/env node
// test/router-integration.test.js — smoke_router (Phase 5, the router
// revolution, Dec 20). The four router promises pinned against the REAL
// bundle (esbuild, one module instance) with the real hash plumbing
// (jsdom's native location.hash + hashchange). router.test.js pinned the
// pure resolver; this pins the promises END TO END.
//
// Scope note (honest, per the net's design): the setup host (setup.js)
// boots itself on load and cannot run under the bundle — its RENDER table
// is exercised by hand on the rig. What this net CAN pin, it pins hard:
// the resolver against the SHIPPED ROUTES table, the drawing's completeness,
// goBack's fallback contract, the hash event machinery, and the one
// torch-pass law's primitive form.
// Run: node --test script-js/test/router-integration.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

// ---- environment: jsdom as the one true DOM (same shape as screens.test) ---
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "chrome-extension://test/setup.html" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
// Bare globals the bundle's router touches directly (goBack reads `history`,
// navigate reads `location`): in a browser these ARE the window's, in node
// with jsdom they must be spliced in by hand (same law as navigator below).
Object.defineProperty(globalThis, "history", { get: () => dom.window.history, configurable: true });
Object.defineProperty(globalThis, "location", { get: () => dom.window.location, configurable: true });
Object.defineProperty(dom.window.navigator, "usb", {
  value: { getDevices: async () => globalThis.__usbDevices || [] },
  configurable: true,
});
Object.defineProperty(globalThis, "navigator", { get: () => dom.window.navigator, configurable: true });
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const session = new Map();
const local = new Map([["currentWallet", "0xD4E5425c755293bfa772D9E1Aa797BB34ed54E36"]]);
const messages = [];
globalThis.chrome = {
  runtime: {
    sendMessage: async (m) => { messages.push(m); return { result: "0xstubhash" }; },
    onMessage: { addListener: () => {} },
    lastError: null,
    getURL: (p) => "chrome-extension://test/" + p,
  },
  storage: {
    session: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, session.get(k)])),
      set: async (obj) => { for (const [k, v] of Object.entries(obj)) session.set(k, v); },
      remove: async (keys) => { for (const k of (Array.isArray(keys) ? keys : [keys])) session.delete(k); },
      clear: async () => session.clear(),
    },
    local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, local.get(k)])),
      set: async (obj) => { for (const [k, v] of Object.entries(obj)) local.set(k, v); },
      remove: async (keys) => { for (const k of (Array.isArray(keys) ? keys : [keys])) local.delete(k); },
    },
  },
  tabs: { create: async (opts) => { messages.push({ tabCreate: opts.url }); return { id: 1 }; } },
  windows: { getCurrent: async () => ({ id: 1 }), update: async () => ({}) },
};

// ---- the REAL bundle, one instance (must be fresh — stale tests old code) --
import "./bundle-fresh.mjs";
await import("../test-bundle/test-entry.mjs");
const kit = await import("../test-bundle/test-entry.mjs");
const { resolveRoute, goBack, hashOf, ROUTES } = kit;

const deepLink = (hash) =>
  new Promise((resolve) => {
    const h = () => { dom.window.removeEventListener("hashchange", h); resolve(); };
    dom.window.addEventListener("hashchange", h);
    dom.window.location.hash = hash;
  });

// R5.1 — deep-links land truthfully (shipped table, recordless state)
test("R5.1: a recordless deep-link to #/softwareBalance lands at #/warning — the wheel refuses", async () => {
  await deepLink("#/balance");
  assert.equal(resolveRoute("#/softwareBalance", { rpcGate: true, walletOfRecord: null }).route, "warning");
  // NO-LOCK ERA (Dec 21): a wallet-of-record IS the seat — the unlock clause
  // is gone, the password prompt deleted. A record-holder rests at balance
  // whatever the keystore/unlocked flags say.
  assert.equal(resolveRoute("#/softwareBalance", { rpcGate: true, walletOfRecord: "0xD4E5", keystore: true }).route, "softwareBalance");
  assert.equal(resolveRoute("#/softwareBalance", { rpcGate: true, walletOfRecord: "0xD4E5", unlocked: true }).route, "softwareBalance");
  assert.equal(resolveRoute("#/softwareBalance", { rpcGate: false, walletOfRecord: null }).route, "warning");
  // `#/softwareUnlock` is DELETED from the table: a stray walks the
  // unknown-hash chain to the ground floor (rpc always rests now).
  assert.equal(resolveRoute("#/softwareUnlock", { rpcGate: true, walletOfRecord: "0xD4E5" }).route, "rpc");
  // THE STATION LAW (colleague ruling, Dec 21): warning is a ROOM — a
  // record-holder (locked or unlocked) rests there; no password anywhere.
  assert.equal(resolveRoute("#/warning", { rpcGate: true, walletOfRecord: "0xD4E5", unlocked: false }).route, "warning");
  assert.equal(resolveRoute("#/warning", { rpcGate: true, walletOfRecord: "0xD4E5", unlocked: true }).route, "warning");
});

// R5.2 — cancel's ruled fallback: goBack with no history behind it
test("R5.2: goBack with no funnel behind it lands on the ruled destination", async () => {
  // Fresh page: history.length is 1 — nothing behind. goBack("choice") must
  // navigate to #/choice, not history.back() into the void. The +1 here is
  // jsdom's own baseline entry; the DECISION under test is: with nothing
  // behind (length 1), goBack takes the fallback route, not back().
  // (Pin the decision branch directly via a fresh jsdom so no prior entry
  // can flip it — the first deepLink above already added one to this dom.)
  const fresh = new JSDOM("<!doctype html><html><body></body></html>", { url: "chrome-extension://test/setup.html" });
  const realHistory = dom.window.history;
  const realLoc = dom.window.location;
  try {
    Object.defineProperty(globalThis, "history", { get: () => fresh.window.history, configurable: true });
    Object.defineProperty(globalThis, "location", { get: () => fresh.window.location, configurable: true });
    assert.equal(fresh.window.history.length, 1, "nothing behind");
    goBack("choice");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fresh.window.location.hash, "#/choice", "the fallback route is the ruled destination");
  } finally {
    Object.defineProperty(globalThis, "history", { get: () => realHistory, configurable: true });
    Object.defineProperty(globalThis, "location", { get: () => realLoc, configurable: true });
  }
  // With the funnel behind us: back returns to the past entry (whatever it
  // was — the law is "one step back", not a specific destination).
  const hashBefore = dom.window.location.hash;
  await deepLink("#/funding");
  goBack("choice");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(dom.window.location.hash, hashBefore, "history.back returned to the past entry");
});

// R5.3 — the torch-pass's primitive contract: wallet of record -> balance
test("R5.3: the torch-pass primitive — a stored UNLOCKED wallet of record resolves to balance", () => {
  const { route } = resolveRoute(hashOf("softwareBalance"), { rpcGate: true, walletOfRecord: "0xD4E5425c755293bfa772D9E1Aa797BB34ed54E36", unlocked: true });
  assert.equal(route, "softwareBalance");
});

// R5.4 — unknown hashes: the gate's verdict, never a blank route
test("R5.4: unknown hashes resolve per the chain (ground floor rpc rests for everyone)", () => {
  assert.equal(resolveRoute("#/totally-made-up", { rpcGate: false }).route, "rpc");
  // The rpc guard was emptied (guard diet, Dec 21): rpc rests for anyone,
  // and the chain's first link wins for every state.
  assert.equal(resolveRoute("#/totally-made-up", { rpcGate: true, walletOfRecord: null }).route, "rpc");
  assert.equal(resolveRoute("#/totally-made-up", { rpcGate: true, walletOfRecord: "0xD4E5", unlocked: true }).route, "rpc");
  assert.equal(resolveRoute("#/totally-made-up", { rpcGate: true, walletOfRecord: "0xD4E5", unlocked: false }).route, "rpc");
});

// the drawing's completeness: the route table IS the screen-graph
test("the route table is the DRAWING: every screen the colleague named, nothing extra", () => {
  // THE WIZARD TABLE (Dec 21): software/phrase/softwareUnlock deleted, the
  // doubt page added, ledgerConnect renamed ledgerUSB,
  // ledgerFunding/ledger-tx dissolved. THE LANE SPLIT (Dec 21): the shared
  // deployed route is gone — softwareDeployed and ledgerDeployed replace it.
  // THE SCRAPE LANE (Dec 21): the doubt page split per lane
  // (softwareYouSureAboutThat / ledgerYouSureAboutThat) and the scrape step
  // joined both lanes (softwareScrape / ledgerScrape).
  const needed = ["warning", "choice", "rpc",
    "softwareGenesis", "softwareFunding", "software-tx",
    "softwareBalance", "softwareYouSureAboutThat", "softwareScrape",
    "softwareSend", "software-included",
    "softwareDeployed",
    "ledgerGenesis", "ledgerUSB", "ledgerBalance",
    "ledgerYouSureAboutThat", "ledgerScrape",
    "ledgerSend", "ledger-included", "ledgerDeployed"];
  for (const r of needed) assert.ok(r in ROUTES, `route #/${r} exists`);
  assert.deepEqual(Object.keys(ROUTES).filter((r) => !needed.includes(r)), [], "no routes beyond the drawing");
});

// R5.5 — THE DEAD-BUTTON PIN (the first live stoppage, Dec 20). When the URL
// and the rendered screen disagree (hash set, screen stale), navigate() must
// NOT no-op — it must force a render. reconcile() keeps the URL truthful
// after every resolve: the address bar never names a screen that isn't up.
test("R5.5: navigate reconciles a stale screen; the URL never lies", async () => {
  const { navigate: nav, reconcile: rec, markRendered: mark } = kit;
  // Put the URL at #/choice while the SCREEN is believed to be warning.
  await deepLink("#/choice");
  mark("warning"); // the screen flag says: what's up is warning
  // navigate to the same hash: hash-equality alone would no-op here (the
  // dead button). The rendered-route guard must force a hashchange.
  let fired = 0;
  const h = () => fired++;
  dom.window.addEventListener("hashchange", h);
  nav("#/choice");
  await new Promise((r) => setTimeout(r, 100));
  dom.window.removeEventListener("hashchange", h);
  assert.ok(fired >= 1, "a stale screen forces a render, not a silent no-op");
  // reconcile: the resolve landed on a different route than the hash suggests.
  dom.window.location.hash = "#/softwareBalance"; // lies: no wallet of record
  const { route } = resolveRoute("#/softwareBalance", { rpcGate: true, walletOfRecord: null });
  assert.equal(route, "warning");
  const corrected = rec(route);
  assert.equal(corrected, true, "reconcile rewrites the lying hash");
  assert.equal(dom.window.location.hash, "#/warning", "the URL now names the truthful screen");
});
