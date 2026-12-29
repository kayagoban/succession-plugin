#!/usr/bin/env node
// test/merkle_mmr.test.js — the vanilla counterpart of test/mmr.test.js.
//
// The MMR-era net pinned partialMountain/peakBagging/climbUpFromLeaf against
// forge vectors from deps/solidity-mmr. The vanilla tree replaces all of it:
// the root is one hash, the proof is log2(width) siblings in index order.
//
// Pins (M1–M8), each the vanilla reading of the MMR-era claim:
//   M1  fixture sanity: the pinned vanilla vectors exist at the OZ widths
//       (1, 2, 4, 8, 16, 2048).
//   M2  the dialect: merkle_leafHash is the double keccak; merkle_nodeHash
//       sorts its pair.
//   M3  the root matches the pinned OZ vectors at every width.
//   M4  merkle_proofAt reproduces the pinned OZ proofs, every leaf.
//   M5  every proof climbs back to the stored root (the verify walk).
//   M6  the leaf index is 0-based and the window binding is leafIndex == w.
//   M7  a corrupt root is refused instead of emitting a doomed blob.
//   M8  a leafIndex beyond the schedule throws.
//
// The oracle is test/merkle-vectors.json — generated from
// @openzeppelin/merkle-tree (the audited package), the same vectors the
// library suite pins T1–T3. The plugin does not import OZ directly: the
// vectors are the contract with the oracle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

import { merkleRoot, merkleProofAt, merkleLeafHash, merkleNodeHash, merkleVerify } from "succession-library-js";

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, "merkle-vectors.json"), "utf8"));

// the address with value n (0x…01, 0x…02, …) — the pinned vectors' leaf values
const addrOf = (n) => "0x" + n.toString(16).padStart(40, "0");
// the vanilla tree's leafAt is 0-based: leafIndex i -> address n = i+1
const leafAt = (i) => addrOf(i + 1);

test("M1: fixture sanity — the pinned vanilla vectors exist at the OZ widths", () => {
  assert.deepEqual(vectors.map((v) => v.width), [1, 2, 4, 8, 16, 2048]);
});

test("M2: the dialect — merkle_leafHash is the double keccak; merkle_nodeHash sorts", () => {
  assert.equal(merkleLeafHash(addrOf(1)),
    "0xb5d9d894133a730aa651ef62d26b0ffa846233c74177a591a4a896adfda97d22");
  const a = "0x" + "11".repeat(32), b = "0x" + "22".repeat(32);
  assert.equal(merkleNodeHash(a, b), merkleNodeHash(b, a)); // sorted pair
});

test("M3: the root matches the pinned OZ vectors at every width", () => {
  for (const v of vectors) {
    assert.equal(merkleRoot(leafAt, v.width), v.root, `width ${v.width}`);
  }
});

test("M4: merkle_proofAt reproduces the pinned OZ proof at every leaf", () => {
  for (const v of vectors) {
    if (!v.proofs) continue; // 2048 pins the root only (the proof is long)
    for (let i = 0; i < v.width; i++) {
      assert.deepEqual(merkleProofAt(leafAt, v.width, i), v.proofs[i],
        `width ${v.width} leaf ${i}`);
    }
  }
});

test("M5: every proof climbs back to the stored root (the verify walk)", () => {
  for (const v of vectors) {
    if (!v.proofs) continue;
    for (let i = 0; i < v.width; i++) {
      assert.equal(merkleVerify(v.proofs[i], v.root, leafAt(i)), true,
        `width ${v.width} leaf ${i} climbs to root`);
    }
  }
});

test("M6: the leaf index is 0-based — the window binding is leafIndex == w", () => {
  const v = vectors.find((x) => x.width === 8);
  assert.deepEqual(merkleProofAt(leafAt, 8, 0), v.proofs[0]);
  assert.equal(merkleVerify(v.proofs[0], v.root, leafAt(0)), true);
  assert.equal(merkleVerify(v.proofs[0], v.root, leafAt(1)), false);
});

test("M7: a corrupt root is refused instead of emitting a doomed blob", () => {
  const v = vectors.find((x) => x.width === 8);
  const zeros = "0x" + "00".repeat(32);
  assert.equal(merkleVerify(v.proofs[0], zeros, leafAt(0)), false,
    "a proof against a wrong root must not verify");
});

test("M8: merkle_proofAt refuses a leafIndex beyond the schedule", () => {
  assert.throws(() => merkleProofAt(leafAt, 8, 8), /outside width/);
  assert.throws(() => merkleProofAt(leafAt, 8, -1), /outside width/);
});
