#!/usr/bin/env node
// test/router.test.js — the route table's pins (Phase 3, the router
// revolution, Dec 20). The router was built to be pinned: resolveRoute is
// PURE, so every guard × state combination is asserted without a DOM.
// The four router promises (ruled Dec 20, R5) live here:
//   1. deep-links land truthfully (guards demand what screens need)
//   2. unknown hashes fall back per the chain, never blank
//   3. cancel's fallback case is defined (goBack with no history)
//   4. a guard cycle is a shape bug and THROWS (never an infinite loop)
// Run: node --test script-js/test/router.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
// Load the module source and eval-shim the single import (obslog) — the
// resolver under test is pure; the import is for navigate()'s logging.
const src = readFileSync(join(here, "../src/router/router.js"), "utf8")
  .replace('import { obslog } from "../core/obs.js";', "const obslog = async () => {};")
  .replace(/^export /gm, ""); // raw-source eval: strip exports (bundle keeps them)
const module = new Function(`${src}; return { resolveRoute, FALLBACK_CHAIN, ROUTES, hashOf };`)();

const { resolveRoute, FALLBACK_CHAIN, ROUTES } = module;

// State fixtures — the pre-read truths, named as the guard law spells them.
const STATES = {
  virgin:      { rpcGate: false, keystore: false, unlocked: false, walletOfRecord: null, scheduleMined: false, deployed: false },
  rpcOnly:     { rpcGate: true,  keystore: false, unlocked: false, walletOfRecord: null, scheduleMined: false, deployed: false },
  mining:      { rpcGate: true,  keystore: false, unlocked: false, walletOfRecord: null, scheduleMined: true,  deployed: false },
  deployed:    { rpcGate: true,  keystore: true,  unlocked: true,  walletOfRecord: "0xD4E5", scheduleMined: true, deployed: true },
  locked:      { rpcGate: true,  keystore: true,  unlocked: false, walletOfRecord: "0xD4E5", scheduleMined: true, deployed: true },
  recordless:  { rpcGate: true,  keystore: true,  unlocked: true,  walletOfRecord: null, scheduleMined: true, deployed: false },
};

test("every route in the table has a guard, and every guard names a real route", () => {
  for (const [name, def] of Object.entries(ROUTES)) {
    assert.equal(typeof def.guard, "function", `${name} has a guard fn`);
    // Exercise the guard against every state; any demanded route must exist.
    for (const ctx of Object.values(STATES)) {
      const demand = def.guard(ctx);
      if (demand) assert.ok(demand in ROUTES, `${name} demanded "${demand}" — not a route`);
    }
  }
});

test("the fallback chain's members are real routes, ordered rpc-first", () => {
  assert.deepEqual(FALLBACK_CHAIN, ["rpc", "warning"]);
  for (const r of FALLBACK_CHAIN) assert.ok(r in ROUTES);
});

test("PROMISE 1: deep-links land truthfully — the matrix", () => {
  // Virgin (no RPC): the gated routes land at rpc; warning rests for
  // anyone (guard emptied, Dec 21); the wallet-life routes demand a
  // wallet of record and devolve to warning; ledgerUSB rests for all.
  const VIRGIN_LANDS = {
    rpc: "rpc", warning: "warning", choice: "rpc",
    softwareGenesis: "rpc", softwareFunding: "rpc", "software-tx": "rpc",
    softwareBalance: "warning", softwareYouSureAboutThat: "warning", softwareScrape: "warning",
    softwareSend: "warning", "software-included": "warning",
    softwareStipend: "warning",
    softwareDeployed: "rpc", ledgerGenesis: "rpc", ledgerUSB: "ledgerUSB",
    ledgerDeployed: "rpc",
    ledgerBalance: "warning", ledgerYouSureAboutThat: "warning", ledgerScrape: "warning",
    ledgerSend: "warning", "ledger-included": "warning",
    ledgerStipend: "warning",
  };
  for (const r of Object.keys(ROUTES)) {
    const expected = VIRGIN_LANDS[r];
    assert.ok(expected, `virgin expectation missing for ${r}`);
    const { route } = resolveRoute(`#/${r}`, STATES.virgin);
    assert.equal(route, expected, `virgin + #/${r} -> ${expected}`);
  }
  // RPC passed, no wallet: funnel start; money routes bounce to warning.
  assert.equal(resolveRoute("#/warning", STATES.rpcOnly).route, "warning");
  assert.equal(resolveRoute("#/choice", STATES.rpcOnly).route, "choice");
  assert.equal(resolveRoute("#/softwareGenesis", STATES.rpcOnly).route, "softwareGenesis");
  assert.equal(resolveRoute("#/ledgerGenesis", STATES.rpcOnly).route, "ledgerGenesis");
  assert.equal(resolveRoute("#/softwareBalance", STATES.rpcOnly).route, "warning", "no wallet of record -> warning");
  assert.equal(resolveRoute("#/ledgerBalance", STATES.rpcOnly).route, "warning", "no wallet of record -> warning");
  assert.equal(resolveRoute("#/softwareSend", STATES.rpcOnly).route, "warning", "no wallet of record -> warning");
  assert.equal(resolveRoute("#/ledgerSend", STATES.rpcOnly).route, "warning", "no wallet of record -> warning");
  // Funding demanded without a mined schedule: bounced to the lane's genesis.
  assert.equal(resolveRoute("#/softwareFunding", STATES.rpcOnly).route, "softwareGenesis");
  assert.equal(resolveRoute("#/software-tx", STATES.rpcOnly).route, "softwareGenesis");
  // CRY HAVOC (Dec 21): softwareFunding/software-tx and their ledger twins
  // are DISSOLVED — handlers gone, guards herd strays, and the deleted
  // ledger hashes fall through the unknown-hash chain (now rpc-first).
  assert.ok(!("ledgerFunding" in ROUTES) && !("ledger-tx" in ROUTES), "ledger funding/tx stations are dissolved");
  assert.equal(resolveRoute("#/ledgerFunding", STATES.rpcOnly).route, "rpc");
  assert.equal(resolveRoute("#/ledger-tx", STATES.rpcOnly).route, "rpc");
  // softwareFunding is a HERDER now: any arrival lands at genesis.
  assert.equal(resolveRoute("#/softwareFunding", STATES.mining).route, "softwareGenesis");
  // Balance with a wallet of record: honored — no lock asked (no-lock era).
  assert.equal(resolveRoute("#/softwareBalance", STATES.deployed).route, "softwareBalance");
  assert.equal(resolveRoute("#/ledgerBalance", STATES.deployed).route, "ledgerBalance");
  // SURGICAL REMOVALS (Dec 21): phrase and softwareUnlock are DELETED from
  // the table — their hashes are unknown strays and walk to rpc.
  assert.ok(!("phrase" in ROUTES) && !("softwareUnlock" in ROUTES) && !("software" in ROUTES),
    "phrase, softwareUnlock and software are deleted from the table");
  assert.equal(resolveRoute("#/phrase", STATES.rpcOnly).route, "rpc");
  assert.equal(resolveRoute("#/phrase", { ...STATES.rpcOnly, justCreated: true }).route, "rpc");
  assert.equal(resolveRoute("#/softwareUnlock", STATES.locked).route, "rpc");
  assert.equal(resolveRoute("#/softwareUnlock", STATES.deployed).route, "rpc");
  // The lock-era clause is gone: a record holder rests at balance, never at
  // an unlock prompt.
  assert.equal(resolveRoute("#/softwareBalance", STATES.locked).route, "softwareBalance");
  // THE LANE SPLIT (Dec 21): `deployed` is gone; softwareDeployed and
  // ledgerDeployed carry the same guard shape — a fresh mine, an in-flight
  // package, or a finished handoff admits; a clean state is refused to choice.
  assert.ok(!("deployed" in ROUTES), "the shared deployed route is deleted");
  assert.equal(resolveRoute("#/softwareDeployed", STATES.rpcOnly).route, "choice");
  assert.equal(resolveRoute("#/ledgerDeployed", STATES.rpcOnly).route, "choice");
  assert.equal(resolveRoute("#/softwareDeployed", STATES.mining).route, "softwareDeployed");
  assert.equal(resolveRoute("#/ledgerDeployed", STATES.mining).route, "ledgerDeployed");
  assert.equal(resolveRoute("#/softwareDeployed", STATES.deployed).route, "softwareDeployed");
  assert.equal(resolveRoute("#/ledgerDeployed", STATES.deployed).route, "ledgerDeployed");
  assert.equal(resolveRoute("#/softwareDeployed", STATES.virgin).route, "rpc");
  assert.equal(resolveRoute("#/ledgerDeployed", STATES.virgin).route, "rpc");
  // The dissolved software-tx herder points at the SOFTWARE lane's deployed.
  assert.equal(resolveRoute("#/software-tx", STATES.mining).route, "softwareDeployed");
  // warning is pre-choice and knows no lane: it rests for anyone.
  assert.equal(resolveRoute("#/warning", STATES.virgin).route, "warning");
  assert.equal(resolveRoute("#/warning", { ...STATES.deployed, awaitingDeployment: true }).route, "warning");
  // THE SCRAPE LANE (Dec 21): the doubt page split per lane and the scrape
  // step joined both lanes; the shared youSureAboutThat is gone.
  assert.ok(!("youSureAboutThat" in ROUTES), "the shared doubt page is deleted");
  for (const r of ["softwareYouSureAboutThat", "softwareScrape", "ledgerYouSureAboutThat", "ledgerScrape"]) {
    assert.ok(r in ROUTES, `${r} is in the table`);
    assert.equal(resolveRoute(`#/${r}`, STATES.rpcOnly).route, "warning", `#/${r} without a wallet -> warning`);
    assert.equal(resolveRoute(`#/${r}`, STATES.deployed).route, r, `#/${r} with a wallet rests`);
  }
  // the doubt page's seat is the lane's own: a pending deployment refuses.
  assert.equal(resolveRoute("#/softwareYouSureAboutThat", { ...STATES.deployed, awaitingDeployment: true }).route, "warning");
  assert.equal(resolveRoute("#/softwareScrape", { ...STATES.deployed, awaitingDeployment: true }).route, "warning");
});

test("PROMISE 2: unknown hashes fall back per the chain, never blank", () => {
  // rpc is the ground floor and always rests (guard emptied, Dec 21): the
  // chain's first member wins for every state.
  assert.equal(resolveRoute("#/nonsense", STATES.virgin).route, "rpc");
  assert.equal(resolveRoute("#/nonsense", STATES.rpcOnly).route, "rpc");
  assert.equal(resolveRoute("#/nonsense", STATES.deployed).route, "rpc");
  assert.equal(resolveRoute("", STATES.rpcOnly).route, "rpc");
  assert.ok(resolveRoute("#/nonsense", STATES.rpcOnly).refused.includes("unknown"));
});

test("PROMISE 3 (resolver half): the refusal chain is witnessed in the return", () => {
  const { refused } = resolveRoute("#/softwareBalance", STATES.rpcOnly);
  assert.match(refused, /softwareBalance->warning/);
});

test("PROMISE 4: a guard cycle throws — a shape bug is loud, never a hang", () => {
  // Simplest honest construction: point softwareBalance's guard at
  // softwareSend's, and softwareSend's at softwareBalance's — a two-node
  // cycle through real table entries.
  const bGuard = ROUTES.softwareBalance.guard;
  const sGuard = ROUTES.softwareSend.guard;
  try {
    ROUTES.softwareBalance.guard = () => "softwareSend";
    ROUTES.softwareSend.guard = () => "softwareBalance";
    assert.throws(() => resolveRoute("#/softwareBalance", { rpcGate: true, walletOfRecord: "0xD4E5" }), /guard cycle/);
  } finally {
    ROUTES.softwareBalance.guard = bGuard;
    ROUTES.softwareSend.guard = sGuard;
  }
});
