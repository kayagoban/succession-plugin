#!/usr/bin/env node
// test/vendor-drift.test.js — THE DRIFT GUARD, after the vendoring went away
// (Dec 26 2026): the plugin no longer keeps a copy of the MMR dialect. It
// reaches the dialect through succession-library-js, which depends on the
// mmr-js package. This net asserts the invariant that replaced the vendored
// copy: (1) the plugin's own source names no mmr-js and no vendored copy,
// (2) the library's public surface still exposes the full dialect.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("the plugin's source carries no mmr-js and no vendored copy", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".js")) continue;
    const s = readFileSync(new URL(f, dir), "utf8");
    // no import of the mmr-js package or the deleted vendored path
    assert.ok(!/from\s+["'][^"']*mmr-js["']/.test(s), `${f} imports mmr-js directly`);
    assert.ok(!/vendored\/serial-mmr/.test(s), `${f} still mentions the vendored copy`);
  }
});

// AND the library's public surface must expose the dialect functions
// (re-export wiring intact — an accidental edit to the barrel's export block
// would silently shadow the dialect with nothing).
import * as lib from "succession-library-js";
test("the library still re-exports the full dialect surface", () => {
  for (const fn of ["heightAt", "getChildren", "isLeaf", "getSize", "getLeafIndex",
    "numOfPeaks", "getPeakIndexes", "hashLeaf", "hashBranch", "peakBagging",
    "partialMountain", "climbUpFromLeaf", "mountainHeight"]) {
    assert.equal(typeof lib[fn], "function", `lib.${fn} missing`);
  }
});
