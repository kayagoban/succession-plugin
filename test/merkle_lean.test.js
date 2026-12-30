#!/usr/bin/env node
// test/merkle_lean.test.js — the vanilla counterpart of test/lean.test.js.
//
// The lean shape survives the tree change: the artifact stores the
// DERIVATION, not the derived list — { version, kind:"lean", lane, stemXpub,
// width, root, scheduleOrigin, validityWindow }. Addresses and paths retire; window w =
// stemXpub → deriveChild(0) → deriveChild(w). What changes is the proof:
// one root (not a peak list), a 0-based leafIndex, siblings in index order.
//
// Pins (L1–L8), the vanilla reading of the MMR-era claims:
//   L1  construction: makeLeanArtifact validates (bad xpub, bad width,
//       missing root all refuse)
//   L2  derivation parity: leanLeafAddress(w) == the mnemonic-derived
//       address for every window of the fixture (the whole point)
//   L3  lazy proof == array proof: merkle_pathInSlice through the lazy
//       getter produces BYTE-IDENTICAL siblings/leafIndex to the array path
//   L4  lazy access touches only the leaves the proof needs (counted via a
//       spy) — the slice cache reads the target part's grid, not the tree
//   L5  anchoring: the honest record's root == the live serialRoot — and a
//       tampered root REFUSES (one comparison: root == live)
//   L6  the pipeline signs THROUGH the lean artifact: serialSignPersonal
//       with a lean artifact + anchor-shimmed provider produces the blob
//       (leafIndex 0-based, no peaks, recovered key == serialKey)
//   L7  artifact round-trip: serialize → parse preserves the lean shape
//       exactly (and parse demands stemXpub on a lean record)
//   L8  width growth: a lean record's width+root is a pure field update; the
//       grown record proves post-growth windows (no list ever rewritten)

import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers, Mnemonic, HDNodeWallet } from "ethers";

import {
  makeLeanArtifact, leanLeafAddress, leanLeafHashAt, anchorArtifact,
  serializeArtifact, parseArtifact, serialSignPersonal, ceilingCheck,
  serialDigestJS, windowOfJS, merkleLeafHash, merkleRoot, merkleProofAt,
  merkle_buildSlice, merkle_pathInSlice, merkle_verifySlicePath, merkle_partSizeFor,
  deriveScheduleAddressesFromMnemonic, MESSAGE_LANE_ROOT, VALIDITY_WINDOW_BLOCKS,
} from "succession-library-js";

// ---- fixture: the same 8-window harness mnemonic the other nets use ------
const FIXTURE_MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const GEN1 = 8;
// the block the schedule begins — the block clock names the message leaf
const ORIGIN = 1000;
const VW = VALIDITY_WINDOW_BLOCKS;
const GRAFT = 8; // vanilla widths are powers of two

const gen1Addresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, GEN1, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VW })
  .map((a) => a.address);
const gen2Addresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, GEN1 + GRAFT, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VW })
  .slice(GEN1).map((a) => a.address);

// merkleRoot takes the VALUE callback (addresses); the slice cache takes
// the leaf-HASH callback (the double keccak of the address) — the library's
// two-value convention.
const addrAtOf = (addresses) => (i) => addresses[i];
const leafHashAtOf = (addresses) => (i) => merkleLeafHash(addresses[i]);

const root1 = merkleRoot(addrAtOf(gen1Addresses), GEN1);
const stemXpub = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(FIXTURE_MNEMONIC).computeSeed())
  .derivePath("m/44'/60'/23571113'/0'").neuter().extendedKey;

const leanBirth = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub, width: GEN1, root: root1, scheduleOrigin: ORIGIN, validityWindow: VW });

test("L1: makeLeanArtifact validates its inputs", () => {
  assert.throws(() => makeLeanArtifact({ stemXpub: "nope", width: 8, root: root1 }), /stemXpub required/);
  assert.throws(() => makeLeanArtifact({ stemXpub, width: 0, root: root1 }), /positive integer/);
  assert.throws(() => makeLeanArtifact({ stemXpub, width: 6, root: root1 }), /power of two/);
  assert.throws(() => makeLeanArtifact({ stemXpub, width: 8, root: null }), /root required/);
});

test("L2: derivation parity — the lean address IS the mnemonic address, every window", () => {
  for (let w = 0; w < GEN1; w++) {
    assert.equal(leanLeafAddress(leanBirth, w), gen1Addresses[w], `window ${w}`);
  }
  // and post-growth windows derive equally from the same stem
  for (let w = GEN1; w < GEN1 + GRAFT; w++) {
    assert.equal(leanLeafAddress({ ...leanBirth, width: GEN1 + GRAFT }, w),
      gen2Addresses[w - GEN1], `grown window ${w}`);
  }
});

test("L3: lazy proof == array proof, byte-identical, every window", () => {
  const lazy = leanLeafHashAt(leanBirth);
  const partSize = merkle_partSizeFor(GEN1, GEN1);
  const slice = merkle_buildSlice({ from: 0, to: GEN1 - 1, partSize, leafAt: leafHashAtOf(gen1Addresses), width: GEN1, root: root1 });
  const sliceLazy = merkle_buildSlice({ from: 0, to: GEN1 - 1, partSize, leafAt: lazy, width: GEN1, root: root1 });
  for (let w = 0; w < GEN1; w++) {
    const viaArray = merkle_pathInSlice(slice, w);
    const viaLazy = merkle_pathInSlice(sliceLazy, w);
    assert.equal(viaLazy.leafIndex, viaArray.leafIndex, `w${w} leafIndex`);
    assert.deepEqual(viaLazy.siblings, viaArray.siblings, `w${w} siblings`);
    assert.deepEqual(viaArray.siblings, merkleProofAt(addrAtOf(gen1Addresses), GEN1, w), `w${w} == OZ proof`);
  }
});

test("L4: lazy access touches only the leaves the proof needs (spy)", () => {
  const touched = [];
  const lazy = leanLeafHashAt(leanBirth);
  const spied = (i) => { touched.push(i); return lazy(i); };
  const partSize = merkle_partSizeFor(GEN1, GEN1);
  const sliceSpied = merkle_buildSlice({ from: 0, to: GEN1 - 1, partSize, leafAt: spied, width: GEN1, root: root1 });
  // building the slice's one part grid derived all 8 leaves
  assert.equal(touched.length, GEN1, "the slice built its one part grid (8 leaves)");
  // reading a path is array reads — no further derivation
  touched.length = 0;
  merkle_pathInSlice(sliceSpied, 3);
  // the path read calls leafAt once — for the proof's leafDataHash — and
  // nothing else: siblings are array reads off the cached grid.
  assert.deepEqual(touched, [3], "merkle_pathInSlice reads only the target leaf");

});

// ---- anchoring ----
// A minimal provider shim: answers serialRoot() from a knob.
function rootShim(liveRoot) {
  const iface = new ethers.Interface(["function serialRoot() view returns (bytes32)"]);
  return {
    call: async ({ data }) => {
      if (data === iface.encodeFunctionData("serialRoot", [])) {
        return ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [liveRoot]);
      }
      throw new Error("shim: unexpected call");
    },
  };
}

test("L5: anchoring — the honest record anchors; tampering refuses", async () => {
  const { live } = await anchorArtifact(rootShim(root1), ethers.Wallet.createRandom().address, leanBirth);
  assert.equal(live.toLowerCase(), root1.toLowerCase());
  // tampered root (right shape, wrong value)
  const badRoot = { ...leanBirth, root: "0x" + "00".repeat(32) };
  await assert.rejects(() => anchorArtifact(rootShim(root1), ethers.Wallet.createRandom().address, badRoot), /not anchored/);
});

// ---- the pipeline through the lean shape ----
const BIRTH_HEIGHT = 1000;

function makeMockDevice() {
  const root = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(FIXTURE_MNEMONIC).computeSeed());
  let consulted = 0;
  return {
    get consulted() { return consulted; },
    getAddress: async (path) => root.derivePath(path).address,
    signSerialDigest: async (path, digest) => {
      consulted++;
      const signingKey = new ethers.SigningKey(root.derivePath(path).privateKey);
      return signingKey.sign(digest).serialized;
    },
  };
}
function makeShimProvider({ blockNumber, maxAhead, liveRoot }) {
  const rootIface = new ethers.Interface(["function serialRoot() view returns (bytes32)"]);
  const maxIface = new ethers.Interface(["function maxHeightAhead() view returns (uint64)"]);
  return {
    getBlockNumber: async () => blockNumber,
    call: async ({ data }) => {
      if (data === rootIface.encodeFunctionData("serialRoot", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [liveRoot]);
      if (data === maxIface.encodeFunctionData("maxHeightAhead", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["uint64"], [maxAhead]);
      throw new Error("shim: unexpected call " + String(data).slice(0, 10));
    },
  };
}

test("L6: the pipeline proves THROUGH the lean artifact (blob: leafIndex, no peaks, key recovers)", async () => {
  const device = makeMockDevice();
  const now = BIRTH_HEIGHT + 20; // window 5, open
  const height = now + 2;
  const window = windowOfJS(height, BIRTH_HEIGHT, VW);
  const leanWithBirth = leanBirth;
  const shim = makeShimProvider({ blockNumber: now, maxAhead: 100, liveRoot: root1 });
  const cfg = { provider: shim, WALLET: ethers.Wallet.createRandom().address, CHAIN_ID: 1, MNEMONIC: FIXTURE_MNEMONIC, onProgress: () => {} };

  const verdict = await ceilingCheck(shim, cfg.WALLET, height);
  assert.ok(verdict.ok);
  await anchorArtifact(shim, cfg.WALLET, leanWithBirth);

  const { blob, encoded } = await serialSignPersonal(
    { messageHex: "68656c6c6f", height }, cfg, () => {}, device, leanWithBirth, BIRTH_HEIGHT, VW);

  assert.equal(blob.leafIndex, Number(window));
  assert.equal("peaks" in blob, false);
  assert.equal(blob.width, GEN1);
  assert.equal(blob.serialKey.toLowerCase(), gen1Addresses[Number(window)].toLowerCase());

  const decoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"], encoded);
  assert.equal(Number(decoded[0]), height);
  assert.equal(decoded[1].toLowerCase(), gen1Addresses[Number(window)].toLowerCase());
  assert.equal(Number(decoded[3]), Number(window)); // leafIndex
  assert.equal(Number(decoded[4]), GEN1);
  assert.deepEqual(Array.from(decoded[5]).map(String), blob.siblings.map(String));

  // the recovered-key guarantee: the signature recovers the window key
  const recovered = ethers.getAddress(ethers.recoverAddress(
    serialDigestJS(height, ethers.keccak256(ethers.getBytes("0x68656c6c6f"))),
    ethers.Signature.from(blob.signature)));
  assert.equal(recovered.toLowerCase(), blob.serialKey.toLowerCase());
  assert.equal(device.consulted, 1, "the device was consulted exactly once");
});

test("L7: round-trip and parse strictness", () => {
  const text = serializeArtifact(leanBirth);
  assert.ok(text.length < 2048, `lean serialization is ${text.length} bytes — should be ~1KB-class`);
  const parsed = parseArtifact(text);
  assert.equal(parsed.kind, "lean");
  assert.equal(parsed.stemXpub, leanBirth.stemXpub);
  assert.equal(parsed.width, leanBirth.width);
  assert.equal(parsed.root, leanBirth.root);
  assert.equal("peaks" in parsed, false);
  // a lean record missing its xpub refuses to parse
  assert.throws(() => parseArtifact(JSON.stringify({ ...leanBirth, stemXpub: undefined })), /missing stemXpub/);
});

test("L8: width growth — the lean record's width+root is a pure field update", () => {
  const all = [...gen1Addresses, ...gen2Addresses];
  const root2 = merkleRoot(addrAtOf(all), GEN1 + GRAFT);
  const leanGrown = { ...leanBirth, width: GEN1 + GRAFT, root: root2 };
  const lazy = leanLeafHashAt(leanGrown);
  const partSize = merkle_partSizeFor(GEN1 + GRAFT, GEN1 + GRAFT);
  const slice = merkle_buildSlice({ from: 0, to: GEN1 + GRAFT - 1, partSize, leafAt: lazy, width: GEN1 + GRAFT, root: root2 });
  for (let w = 0; w < GEN1 + GRAFT; w++) {
    const p = merkle_pathInSlice(slice, w);
    assert.equal(p.leafIndex, w, `grown w${w}`);
    assert.equal(merkle_verifySlicePath(slice, w, root2).leafIndex, w, `grown w${w} seals`);
  }
  assert.ok(serializeArtifact(leanGrown).length < 2048);
});
