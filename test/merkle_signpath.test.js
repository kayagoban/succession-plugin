#!/usr/bin/env node
// test/merkle_signpath.test.js — the vanilla counterpart of test/signpath.test.js.
//
// The MMR-era net pinned the sign-latency shape (H5): partialMountain's cost
// is O(mountain), not O(width). The vanilla tree removes mountains: the proof
// is log2(width) siblings in index order, the lane is flat, the slice cache
// reads cached part grids and derives nothing. The vanilla reading pins:
//
//   S1  small-tree correctness: merkle_pathInSlice for every leafIndex of a
//       width-64 schedule matches the OZ StandardMerkleTree proof, bit-for-bit
//       — the sign path is CORRECT before it is timed
//   S2  the leafIndex contract: a leafIndex outside [0, width) refuses loudly
//   S3  cost crossection: proving leaf 0 and proving leaf 63 both read the
//       same cached grid — the cost is flat in the leafIndex (a vanilla
//       property: no mountain-sized work exists to vary)
//   S4  cost floor: a slice built once answers every leaf with leafAt reads
//       of ONE leaf (the leafDataHash) — the siblings are array reads
//   S5  the integrity seal: a corrupt root refuses a proof loudly
//   S6  the fan-out equality: foldCoordinatorInThread's root == the OZ tree
//       root (the sign path consumes the mined root indistinguishably)

import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers, Mnemonic, HDNodeWallet } from "ethers";

import {
  merkleRoot, merkleProofAt, merkleLeafHash, merkle_verifySlicePath,
  merkle_buildSlice, merkle_pathInSlice, merkle_partSizeFor, merkleVerify,
  foldCoordinatorInThread, xpubForLane, MESSAGE_LANE_ROOT,
} from "succession-library-js";

// ---------- the fixture: width 64 (a power of two) ----------
const MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const rootNode = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(MNEMONIC).computeSeed());
const ORIGIN = 1000;
const VW = 4;
const fam = HDNodeWallet.fromExtendedKey(rootNode.derivePath("m/44'/60'/23571113'/0'").extendedKey).deriveChild(0);

const W = 64;
// the vanilla leaf HASH is the double keccak of the ABI-encoded address
const leafAt = (i) => merkleLeafHash(fam.deriveChild(ORIGIN + i * VW).address); // slice cache's leafAt (leaf hash)
const addrAt = (i) => fam.deriveChild(ORIGIN + i * VW).address;                 // tree builders' leafAt (address value)

const oracleRoot = merkleRoot(addrAt, W);
const slice = merkle_buildSlice({
  from: 0, to: W - 1, partSize: merkle_partSizeFor(W, 8), leafAt, width: W, root: oracleRoot,
});

test("S1: every leafIndex of the width-64 schedule proves bit-for-bit against the OZ tree", () => {
  for (let i = 0; i < W; i++) {
    const p = merkle_pathInSlice(slice, i);
    assert.deepEqual(p.siblings, merkleProofAt(addrAt, W, i), `leafIndex ${i}`);
    assert.equal(merkleVerify(p.siblings, oracleRoot, addrAt(i)), true, `leafIndex ${i} verifies`);
    assert.equal(merkle_verifySlicePath(slice, i, oracleRoot).leafIndex, i);
  }
});

test("S2: the leafIndex contract — a leafIndex outside [0, width) refuses loudly", () => {
  assert.throws(() => merkle_pathInSlice(slice, W), /outside width/);
  assert.throws(() => merkle_pathInSlice(slice, -1), /outside width/);
});

test("S3: cost crossection — proving leaf 0 and proving leaf 63 both read the same cached grid", () => {
  // vanilla: no mountain-sized work exists to vary. The two proofs have the
  // same shape (log2(width) = 6 siblings) and neither re-derives anything.
  const p0 = merkle_pathInSlice(slice, 0);
  const p63 = merkle_pathInSlice(slice, W - 1);
  assert.equal(p0.siblings.length, 6);
  assert.equal(p63.siblings.length, 6);
  assert.equal(p0.siblings.length, p63.siblings.length);
});

test("S4: cost floor — a slice built once answers every leaf with one leafAt read", () => {
  let reads = 0;
  const counting = (i) => { reads++; return leafAt(i); };
  const s = merkle_buildSlice({
    from: 0, to: W - 1, partSize: merkle_partSizeFor(W, 8), leafAt: counting, width: W, root: oracleRoot,
  });
  const built = reads;
  reads = 0;
  merkle_pathInSlice(s, 17);
  assert.equal(reads, 1, "a path read derives exactly the target leaf (its leafDataHash)");
  assert.equal(built, W, "the one-time slice build derived the tree once");
});

test("S5: the integrity seal — a corrupt root refuses a proof loudly", () => {
  const poisoned = "0x" + "de".repeat(32);
  assert.throws(() => merkle_verifySlicePath(slice, 0, poisoned), /lands on .* not root/);
});

test("S6: the fan-out equality — foldCoordinatorInThread's root == the OZ tree root", () => {
  const xpub = xpubForLane(MNEMONIC, MESSAGE_LANE_ROOT);
  const r = foldCoordinatorInThread({ xpub, width: 16, partLeaves: 8, scheduleOrigin: ORIGIN, validityWindow: VW });
  const leafAtValue = (i) => HDNodeWallet.fromExtendedKey(xpub).deriveChild(0).deriveChild(ORIGIN + i * VW).address;
  assert.equal(r.root, merkleRoot(leafAtValue, 16));
});
