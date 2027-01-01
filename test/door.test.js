#!/usr/bin/env node
// test/door.test.js — the door log's pins (Dec 20 morning, the boundary
// law). A door is a wrapped exit from our ownership; the door log is a
// request/answer PAIR sharing an id, so the gap is visible.
//
// The pins:
//   1. door(fn) emits in then out with the SAME id (the pair)
//   2. a throw emits err with that id and RE-THROWS (the door never
//      swallows — observability is not error handling)
//   3. quiet: true skips the success pair but still logs the err
//   4. two doors never share an id; args/out are bounded (the ring)
//   5. the door log rides the same sink (chrome.storage.local.swlog)
//
// obs.js has no imports to shim; we eval it raw with a tiny chrome shim.
// Run: node --test script-js/test/door.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "../src/core/obs.js"), "utf8");

// chrome shim: one storage.local object, async get/set.
let store = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, store[k]])),
      set: async (obj) => Object.assign(store, obj),
    },
  },
};

// eval raw source, keep exports (strip ESM `export` keywords, same as router.test.js)
const exported = new Function(src.replace(/^export /gm, "") + "; return { obslog, door, roomDoor };")();
const { door, roomDoor, obslog } = exported;

const lines = () => (store.swlog || []).slice();
const clear = () => { store = {}; };

test("door emits an in/out pair with the same id; returns the function's value", async () => {
  clear();
  const d = door("echo", async (a, b) => a + b);
  const v = await d(2, 3);
  assert.equal(v, 5);
  await obslog("t", "flush"); // let the serialized chain settle (door awaits its own chain)
  const arr = lines();
  const ins = arr.filter((l) => l.includes("echo.in"));
  const outs = arr.filter((l) => l.includes("echo.out"));
  assert.equal(ins.length, 1, "one in line");
  assert.equal(outs.length, 1, "one out line");
  const idIn = JSON.parse(ins[0].slice(ins[0].indexOf("{"))).id;
  const outRec = JSON.parse(outs[0].slice(outs[0].indexOf("{")));
  assert.equal(outRec.id, idIn, "the pair shares its id");
  assert.equal(outRec.ok, true);
  assert.match(outRec.out, /5/);
});

test("door re-throws and still logs an err with the id", async () => {
  clear();
  const d = door("boom", async () => { throw new Error("kaboom"); });
  await assert.rejects(() => d(), /kaboom/);
  await obslog("t", "flush");
  const errs = lines().filter((l) => l.includes("boom.err"));
  assert.equal(errs.length, 1);
  assert.match(errs[0], /kaboom/);
  assert.equal(JSON.parse(errs[0].slice(errs[0].indexOf("{"))).ok, false);
});

test("quiet door skips the success pair but logs errors", async () => {
  clear();
  const ok = door("poll", async () => 1, { quiet: true });
  await ok();
  await obslog("t", "flush");
  assert.equal(lines().filter((l) => l.includes("poll.in")).length, 0);
  assert.equal(lines().filter((l) => l.includes("poll.out")).length, 0);
  const bad = door("poll", async () => { throw new Error("nope"); }, { quiet: true });
  await assert.rejects(() => bad());
  await obslog("t", "flush");
  assert.equal(lines().filter((l) => l.includes("poll.err")).length, 1);
});

test("ids are distinct across doors and calls", async () => {
  clear();
  const a = door("a", async () => 1);
  const b = door("b", async () => 2);
  await a(); await a(); await b();
  await obslog("t", "flush");
  const ids = lines().filter((l) => l.includes(".in")).map((l) => JSON.parse(l.slice(l.indexOf("{"))).id);
  assert.equal(new Set(ids).size, ids.length, "no id reuse");
});

test("args and outs are bounded (the ring must survive big payloads)", async () => {
  clear();
  const huge = "x".repeat(5000);
  const d = door("big", async (s) => s + s);
  await d(huge);
  await obslog("t", "flush");
  for (const l of lines()) {
    assert.ok(l.length < 2000, "line bounded: " + l.length);
  }
});

test("roomDoor logs the sendResponse payload as the out line (async contract: one out, not an early '(async)')", async () => {
  clear();
  // async-contract room: returns true, answers later through sendResponse
  const room = roomDoor("ledgerStem", (msg, sender, sendResponse) => {
    setTimeout(() => sendResponse({ result: { address: "0xabc" } }), 10);
    return true;
  });
  let got;
  const ret = room({ kind: "ledgerStem" }, { id: "x" }, (p) => { got = p; });
  assert.equal(ret, true, "the async contract return is preserved");
  await new Promise((r) => setTimeout(r, 30));
  await obslog("t", "flush");
  assert.deepEqual(got, { result: { address: "0xabc" } });
  const outs = lines().filter((l) => l.includes("room:ledgerStem.out"));
  assert.equal(outs.length, 1, "exactly one out line (the payload), no early '(async)' line");
  assert.match(outs[0], /0xabc/);
  const ins = lines().filter((l) => l.includes("room:ledgerStem.in"));
  assert.equal(ins.length, 1);
  const idIn = JSON.parse(ins[0].slice(ins[0].indexOf("{"))).id;
  assert.equal(JSON.parse(outs[0].slice(outs[0].indexOf("{"))).id, idIn, "the pair shares its id");
});

test("roomDoor fire-and-forget room closes its pair (no response)", async () => {
  clear();
  const room = roomDoor("window-stage", (msg) => false);
  room({ kind: "window-stage" }, { id: "x" }, () => {});
  await obslog("t", "flush");
  assert.equal(lines().filter((l) => l.includes("room:window-stage.out")).length, 1);
});
