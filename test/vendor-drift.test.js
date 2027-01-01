#!/usr/bin/env node
// test/vendor-drift.test.js — THE DRIFT GUARD, vanilla edition. The plugin is
// on the vanilla tree (the MMR dialect is gone by design), so the invariant
// is inverted: (1) the plugin's own source names no mmr-js and no vendored
// copy, (2) the library exposes the FAST VANILLA surface (the fast pipeline's
// names, an accidental edit to either barrel would shadow them silently).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("the plugin's source carries no mmr-js and no vendored copy", () => {
  const dir = new URL("../src/", import.meta.url);
  // walk src/ recursively (sources live in concern folders)
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(new URL(e.name + "/", d)) : e.name.endsWith(".js") ? [new URL(e.name, d)] : []);
  for (const u of walk(dir)) {
    const f = u.pathname.slice(dir.pathname.length);
    const s = readFileSync(u, "utf8");
    // no import of the mmr-js package or the deleted vendored path
    assert.ok(!/from\s+["'][^"']*mmr-js["']/.test(s), `${f} imports mmr-js directly`);
    assert.ok(!/vendored\/serial-mmr/.test(s), `${f} still mentions the vendored copy`);
  }
});

// AND the library's public surface must expose the fast vanilla pipeline:
// the fast names and their slow twins, both halves of every pair. An
// accidental edit to the barrel's export block would silently drop one.
import * as lib from "succession-library-js";
test("the library still re-exports the full vanilla surface", () => {
  for (const fn of [
    // the fast pipeline
    "mineXpubFast", "makeLeanArtifactFast", "serialProofFast",
    "parallelProofFast", "makeProofBuilderFast", "proofBuilderFast",
    "serialSignPersonalFast", "serialSignTypedDataFast", "clampFineSplit",
    // the slow twins the fast path is pinned against
    "serialProof", "parallelProof", "makeProofBuilder",
    "serialSignPersonal", "serialSignTypedData", "makeLeanArtifact",
    // the tree layer the proofs are sealed against
    "merkleLeafHash", "merkleNodeHash", "merkleRoot", "merkleVerify",
  ]) {
    assert.equal(typeof lib[fn], "function", `lib.${fn} missing`);
  }
  // and nothing of the MMR dialect leaks back in
  for (const fn of ["peakBagging", "partialMountain", "getLeafIndex", "heightAt"]) {
    assert.equal(lib[fn], undefined, `lib.${fn} should be gone (MMR is retired)`);
  }
});
