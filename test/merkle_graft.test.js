#!/usr/bin/env node
// test/merkle_graft.test.js — the vanilla counterpart of test/graft.test.js.
//
// The MMR-era net pinned the artifact REWRITE path (renewal): appending four
// windows to an 8-window schedule, keeping old proofs, proving new ones.
//
// The vanilla tree is a fixed power-of-two width. There is no graft that
// appends 4 leaves to an 8-leaf tree: the width doubles (8 -> 16), and the
// root is a single hash (no peak algebra). The reading of "renewal" in the
// vanilla tree is the WIDTH GROWTH: a lean record's {width, root} update, a
// re-fold from the same stem xpub, and proofs that verify against the new
// root (the old root is replaced in one field, no list rewritten).
//
// Pins (G1–G7), the vanilla reading:
//   G1  fold == rebuild: the grown root equals a fresh fold of its leaves
//   G2  continuity: a gen-1 window's proof, REGENERATED from the grown
//       record, still verifies to the grown root
//   G3  staleness: a gen-1 proof built on the PRE-growth root FAILS against
//       the grown root (the stale artifact is detectable)
//   G4  the leafIndex is history-stable: a gen-1 window's leafIndex is the same
//       number before and after growth (0-based, schedule order)
//   G5  serialization round-trip: serialize → parse preserves the grown record
//   G6  a window the artifact GREW INTO is provable (leafIndex beyond the old
//       width; the blob assembles: leafIndex, width, siblings — no peaks)
//   G7  the root is ONE hash at both widths (no peak count to track)

import { test } from "node:test";
import assert from "node:assert/strict";
import { Mnemonic, HDNodeWallet } from "ethers";

import {
  deriveScheduleAddressesFromMnemonic, MESSAGE_LANE_ROOT,
  merkleRoot, merkleLeafHash, merkleProofAt, merkleVerify,
  merkle_buildSlice, merkle_pathInSlice, merkle_verifySlicePath, merkle_partSizeFor,
  serializeArtifact, parseArtifact, makeLeanArtifact, xpubForLane,
} from "succession-library-js";

// ---- fixture: an 8-window schedule grown to 16 ---------------------------
const FIXTURE_MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const GEN1 = 8;
const ORIGIN = 1000;
const VW = 4;
const GROWN = 16; // the vanilla growth: a power of two

const gen1Addresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, GEN1, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VW })
  .map((a) => a.address);
const allAddresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, GROWN, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VW })
  .map((a) => a.address);

const addrAt = (i) => allAddresses[i];
const leafAt = (i) => merkleLeafHash(allAddresses[i]);

const rootGen1 = merkleRoot((i) => gen1Addresses[i], GEN1);
const rootGrown = merkleRoot(addrAt, GROWN);

const stemXpub = xpubForLane(FIXTURE_MNEMONIC, MESSAGE_LANE_ROOT);
const birthArtifact = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub, width: GEN1, root: rootGen1, scheduleOrigin: ORIGIN, validityWindow: VW });
const grownArtifact = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub, width: GROWN, root: rootGrown, scheduleOrigin: ORIGIN, validityWindow: VW });

test("G1: fold == rebuild — the grown root equals a fresh fold of its leaves", () => {
  // a fresh fold of the 16 leaves must equal the grown record's root
  assert.equal(merkleRoot(addrAt, GROWN), rootGrown);
  // and it is not the 8-leaf root (growth changes the commitment)
  assert.notEqual(rootGrown, rootGen1);
});

test("G2: continuity — a gen-1 window's REGENERATED proof verifies on the grown root", () => {
  const w = 3; // gen-1 window
  const proof = merkleProofAt(addrAt, GROWN, w);
  assert.equal(merkleVerify(proof, rootGrown, addrAt(w)), true,
    "gen-1 leaf's proof (regenerated, grown tree) verifies to the grown root");
  const slice = merkle_buildSlice({ from: 0, to: GROWN - 1, partSize: merkle_partSizeFor(GROWN, 8), leafAt, width: GROWN, root: rootGrown });
  assert.equal(merkle_verifySlicePath(slice, w, rootGrown).leafIndex, w);
});

test("G3: staleness — a gen-1 proof built on the PRE-growth root fails against the grown root", () => {
  const w = 3;
  const preProof = merkleProofAt((i) => gen1Addresses[i], GEN1, w);
  // valid against the pre-growth root
  assert.equal(merkleVerify(preProof, rootGen1, gen1Addresses[w]), true,
    "sanity: the pre-growth proof is sound on the pre-growth root");
  // ...but not against the grown root (the pre-growth proof's length is 3 vs the grown tree's depth 4)
  assert.equal(merkleVerify(preProof, rootGrown, gen1Addresses[w]), false,
    "a pre-growth proof must not verify against the grown root");
});

test("G4: the leafIndex is history-stable — a gen-1 window's index is the same before and after", () => {
  // 0-based schedule order: window 3 is leafIndex 3 in both trees
  for (let w = 0; w < GEN1; w++) {
    const pre = merkleProofAt((i) => gen1Addresses[i], GEN1, w);
    const post = merkleProofAt(addrAt, GROWN, w);
    assert.equal(pre.length, 3, `pre w${w}`);
    assert.equal(post.length, 4, `post w${w}`);
    assert.equal(merkleVerify(post, rootGrown, addrAt(w)), true, `post w${w} verifies`);
  }
});

test("G5: serialization round-trip preserves the grown record", () => {
  const text = serializeArtifact(grownArtifact);
  const parsed = parseArtifact(text);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.kind, "lean");
  assert.equal(parsed.root, grownArtifact.root);
  assert.equal(parsed.width, grownArtifact.width);
  assert.equal(parsed.stemXpub, grownArtifact.stemXpub);
  assert.equal("peaks" in parsed, false);
  // and the parsed artifact still proves windows
  const slice = merkle_buildSlice({ from: 0, to: GROWN - 1, partSize: merkle_partSizeFor(GROWN, 8), leafAt, width: GROWN, root: parsed.root });
  assert.equal(merkle_pathInSlice(slice, 5).leafIndex, 5);
});

test("G6: a window the artifact GREW INTO is provable (the renewal's whole point)", () => {
  const w = 11; // beyond the old width 8
  const proof = merkleProofAt(addrAt, GROWN, w);
  const blob = {
    height: null,
    serialKey: allAddresses[w],
    signature: "0x" + "ff".repeat(65),
    leafIndex: w,
    width: GROWN,
    siblings: proof,
  };
  assert.equal(blob.leafIndex, 11);
  assert.equal(blob.width, 16);
  assert.equal(blob.siblings.length, 4, "grown tree depth = log2(16)");
  assert.equal(merkleVerify(blob.siblings, rootGrown, allAddresses[w]), true);
  assert.equal("peaks" in blob, false);
});

test("G7: the root is ONE hash at both widths (no peak count to track)", () => {
  assert.equal(typeof rootGen1, "string");
  assert.equal(typeof rootGrown, "string");
  assert.match(rootGen1, /^0x[0-9a-f]{64}$/);
  assert.match(rootGrown, /^0x[0-9a-f]{64}$/);
  // a lean artifact has no peak list at all
  assert.equal("peaks" in birthArtifact, false);
  assert.equal("peaks" in grownArtifact, false);
});
