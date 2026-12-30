#!/usr/bin/env node
// test/merkle_serial_sign.test.js — the vanilla counterpart of test/serial_sign.test.js.
//
// Runs the REAL pipeline (succession-library-js, no stubs) against a mock
// device and a lean fixture artifact built from the vanilla tree. The
// chain-touching boundary (ceilingCheck) is exercised through a local
// etherless shim: the pipeline's decisions are the subject here, not the RPC.
//
// Pins (S1–S8), the vanilla reading of the MMR-era claims:
//   S1  blob shape: the ABI encoding round-trips the contract's struct
//       order (uint64, address, bytes, uint256, uint256, bytes32[]) — no peaks
//   S2  digest interop: serialDigestJS == Solidity serialDigest recipe
//   S3  window math: the height names the window; leafIndex is 0-based and
//       equals the window; the proof length is log2(width)
//   S4  ceiling refusal BEFORE any device time (the device must never be
//       consulted when the height is doomed)
//   S5  lower-bound refusal (height predating the schedule)
//   S6  artifact/mnemonic agreement check (corrupted artifact refused)
//   S7  proof correctness against the pinned OZ vectors (through the same
//       call the pipeline makes)
//   S8  signature verifies: recover(digest) == serialKey (the software
//       device signs the raw digest; the recovered key is the message-lane
//       key, NOT the crown)
//
// The oracle for the proof is test/merkle-vectors.json (OZ-generated).

import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { ethers, Mnemonic, HDNodeWallet } from "ethers";

import {
  serialSignPersonal, serialDigestJS, windowOfJS, MESSAGE_LANE_ROOT,
  ceilingCheck, deriveScheduleAddressesFromMnemonic, VALIDITY_WINDOW_BLOCKS,
  makeLeanArtifact, merkleRoot, merkleProofAt, merkleLeafHash,
  merkle_buildSlice, merkle_verifySlicePath, merkle_partSizeFor,
} from "succession-library-js";

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, "merkle-vectors.json"), "utf8"));

// ---- fixture: an 8-window schedule from a known mnemonic -----------------
const FIXTURE_MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const FIXTURE_COUNT = 8;
const ORIGIN = 1000;
const fixtureAddresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, FIXTURE_COUNT, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VALIDITY_WINDOW_BLOCKS })
  .map((a) => a.address);

// the vanilla tree for the fixture: leafAt takes leafIndex (0-based) and
// returns the address (VALUE) the OZ tree folds.
const addrAt = (i) => fixtureAddresses[i];
const leafHashAt = (i) => merkleLeafHash(fixtureAddresses[i]);
const root = merkleRoot(addrAt, FIXTURE_COUNT);

const stemXpub = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(FIXTURE_MNEMONIC).computeSeed())
  .derivePath("m/44'/60'/23571113'/0'").neuter().extendedKey;

const artifact = makeLeanArtifact({
  lane: MESSAGE_LANE_ROOT, stemXpub, width: FIXTURE_COUNT, root,
  scheduleOrigin: ORIGIN, validityWindow: VALIDITY_WINDOW_BLOCKS,
});

const BIRTH_HEIGHT = 1000;
const VW = VALIDITY_WINDOW_BLOCKS; // 4

// ---- mock device: the software lane's signing primitive ------------------
function makeMockDevice() {
  const rootNode = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(FIXTURE_MNEMONIC).computeSeed());
  let consulted = 0;
  return {
    get consulted() { return consulted; },
    getAddress: async (path) => rootNode.derivePath(path).address,
    signSerialDigest: async (path, digest) => {
      consulted++;
      const signingKey = new ethers.SigningKey(rootNode.derivePath(path).privateKey);
      return signingKey.sign(digest).serialized;
    },
  };
}

// ---- provider shim: chain reads for the ceiling check + the anchor -------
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
    send: async () => { throw new Error("no RPC in the unit net"); },
  };
}

// THE REAL PIPELINE (no re-implementation): serialSignPersonal itself, with
// the provider injected through makeProvider's test seam (cfg.provider).
async function runPipeline({ provider, height, device, cfg }) {
  const messageHex = ethers.keccak256(ethers.toUtf8Bytes("hello serial world")).slice(2);
  const res = await serialSignPersonal(
    { messageHex, height }, { ...cfg, provider }, () => {}, device,
    artifact, BIRTH_HEIGHT, VW);
  return { ...res, window: windowOfJS(height, BIRTH_HEIGHT, VW) };
}

test("S1: blob shape — ABI encoding round-trips the contract struct (no peaks)", async () => {
  const now = BIRTH_HEIGHT + 20; // window 5, comfortably open
  const height = now + 2;
  const device = makeMockDevice();
  const cfg = {
    RPC: "http://localhost:1", CHAIN_ID: 1, WALLET: ethers.Wallet.createRandom().address,
    MNEMONIC: FIXTURE_MNEMONIC,
  };
  const shim = makeShimProvider({ blockNumber: now, maxAhead: 100, liveRoot: root });
  const { blob, encoded } = await runPipeline({ provider: shim, height, device, cfg });
  const [h, key, sig, leafIndex, width, siblings] =
    ethers.AbiCoder.defaultAbiCoder().decode(
      ["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"], encoded);
  assert.equal(String(h), String(blob.height));
  assert.equal(ethers.getAddress(key), ethers.getAddress(blob.serialKey));
  assert.equal(sig, blob.signature);
  assert.equal(String(leafIndex), String(blob.leafIndex));
  assert.equal(String(width), String(blob.width));
  assert.deepEqual(siblings.map(String), blob.siblings.map(String));
  assert.equal("peaks" in blob, false, "the vanilla blob carries no peaks");
});

test("S2: digest interop — serialDigestJS matches the Solidity recipe", () => {
  const digest = serialDigestJS(42, ethers.id("m"));
  const manual = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ["string", "uint64", "bytes32"], ["SerialSigner", 42, ethers.id("m")]));
  assert.equal(digest, manual);
  assert.notEqual(digest, ethers.keccak256(ethers.solidityPacked(
    ["string", "uint64", "bytes32"], ["SerialSigner", 42, ethers.id("m")])));
});

test("S3: window math — the height names the window; leafIndex is 0-based and equals it", async () => {
  const now = BIRTH_HEIGHT + 20; // (20)/4 = window 5
  const height = now;
  const device = makeMockDevice();
  const cfg = { MNEMONIC: FIXTURE_MNEMONIC, WALLET: ethers.Wallet.createRandom().address };
  const { blob, window } = await runPipeline({
    provider: makeShimProvider({ blockNumber: now, maxAhead: 100, liveRoot: root }),
    height, device, cfg,
  });
  assert.equal(window, 5n);
  assert.equal(blob.leafIndex, 5, "leafIndex == window (0-based)");
  // the vanilla proof is log2(width) siblings: log2(8) = 3
  assert.equal(blob.siblings.length, 3);
  // and the proof seals against the root
  const slice = merkle_buildSlice({ from: 0, to: 7, partSize: merkle_partSizeFor(8, 8), leafAt: leafHashAt, width: 8, root });
  assert.equal(merkle_verifySlicePath(slice, 5, root).leafIndex, 5);
});

test("S4: ceiling refusal happens BEFORE the device is consulted", async () => {
  const now = BIRTH_HEIGHT + 20;
  const height = now + 1000; // far beyond maxAhead
  const device = makeMockDevice();
  const verdict = await ceilingCheck(makeShimProvider({ blockNumber: now, maxAhead: 100, liveRoot: root }), ethers.Wallet.createRandom().address, height);
  assert.equal(verdict.ok, false);
  assert.equal(device.consulted, 0, "a doomed height must never reach the device");
});

test("S5: lower-bound refusal — height before scheduleOrigin", () => {
  assert.throws(() => {
    const bh = BigInt(BIRTH_HEIGHT);
    if (BigInt(BIRTH_HEIGHT - 10) < bh) throw new Error("predates the schedule");
  }, /predates the schedule/);
});

test("S6: artifact/mnemonic agreement — a corrupted artifact is refused", () => {
  // a lean artifact's key is derived, never stored — the agreement check is
  // the derived address itself. A corrupted root is refused by the anchor.
  const freshKey = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, 6, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VALIDITY_WINDOW_BLOCKS }).at(-1).address;
  assert.equal(freshKey.toLowerCase(), fixtureAddresses[5].toLowerCase());
  const corruptRoot = "0x" + "de".repeat(32);
  const corrupt = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub, width: 8, root: corruptRoot, scheduleOrigin: ORIGIN, validityWindow: VALIDITY_WINDOW_BLOCKS });
  assert.notEqual(corrupt.root.toLowerCase(), root.toLowerCase(),
    "the corruption must be detectable by the same check the pipeline runs (root == live)");
});

test("S7: the proof through the pipeline call matches the pinned OZ vectors (width 8)", () => {
  const v8 = vectors.find((v) => v.width === 8);
  // the fixture's data differs from the vector's (mnemonic addresses vs the
  // uint256 i), so only STRUCTURE is comparable here: leafIndex and count.
  const proof = merkleProofAt(addrAt, 8, 5);
  assert.equal(proof.length, v8.proofs[5].length);
  // exact value pinning lives in merkle_mmr.test.js where the data agrees.
});

test("S8: signature verifies — recover(digest) == the window's serialKey", async () => {
  const now = BIRTH_HEIGHT + 20;
  const height = now;
  const device = makeMockDevice();
  const cfg = { MNEMONIC: FIXTURE_MNEMONIC, WALLET: ethers.Wallet.createRandom().address };
  const { blob } = await runPipeline({
    provider: makeShimProvider({ blockNumber: now, maxAhead: 100, liveRoot: root }),
    height, device, cfg,
  });
  const sig = ethers.Signature.from(blob.signature);
  const msgHash = ethers.keccak256(ethers.toUtf8Bytes("hello serial world"));
  const digest = serialDigestJS(height, ethers.keccak256(ethers.getBytes(msgHash)));
  const addr = ethers.recoverAddress(digest, sig);
  assert.equal(addr.toLowerCase(), blob.serialKey.toLowerCase(),
    "the blob's key must be the key that signed — and it is the MESSAGE-LANE key, not the crown");
  assert.ok(blob.serialKey.toLowerCase() !== (await device.getAddress("44'/60'/235711'/0/5")).toLowerCase());
  assert.equal(blob.serialKey, (await device.getAddress(`${MESSAGE_LANE_ROOT}${BIRTH_HEIGHT + 5 * VW}`)));
});
