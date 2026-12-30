#!/usr/bin/env node
// test/merkle_typed_data.test.js — the vanilla counterpart of test/typed_data.test.js.
//
// The typed lane adds ONE piece to the serial pipeline: an EIP-712 digest
// computed by the WALLET from the payload a dapp already sends. Everything
// after it is the serial pipeline — serialDigestJS(height, thatBytes32) is
// message-agnostic. The tree change does not touch this seam; the vanilla
// reading pins it over the vanilla lean artifact (0-based leafIndex, no peaks).
//
//   T1  the seam composes: serialDigestJS(height, TypedDataEncoder.hash(...))
//       equals keccak256(abi.encode("SerialSigner", h, typedHash)).
//   T2  the key that speaks for a typed message is the window's message-lane
//       key (not the crown), recovered from the serial digest.
//   T3  the composition's two halves are distinct: a different EIP-712
//       domain changes the digest; a different height changes the digest.
//   T4  the handler itself: serialSignTypedData over the REAL lean pipeline
//       signs serialDigest(height, EIP-712 hash) — the recovered key is the
//       blob's serialKey (the window's key).
//   T5  the two names, one pipeline: serialSignTypedData and
//       serialSignPersonal at the same height select the same key and the
//       same proof (vanilla: same leafIndex, same siblings).
//
// The typed-data domain and struct are the demo's own (fixed, obvious).

import { test } from "node:test";
import assert from "node:assert/strict";
import { Mnemonic, HDNodeWallet, ethers, SigningKey, TypedDataEncoder } from "ethers";

import {
  serialDigestJS, MESSAGE_LANE_ROOT, VALIDITY_WINDOW_BLOCKS,
  deriveScheduleAddressesFromMnemonic,
  serialSignTypedData, serialSignPersonal,
  xpubForLane, merkleLeafHash, merkleRoot, merkle_partSizeFor, merkle_buildSlice,
  makeLeanArtifact, leanLeafHashAt,
} from "succession-library-js";

// ---- the fixed demo domain + struct --------------------------------------
const DOMAIN = {
  name: "Succession Serial Demo",
  version: "1",
  chainId: 11155111, // Sepolia
  verifyingContract: "0x000000000000000000000000000000000000dEaD",
};
const TYPES = {
  SerialDemo: [
    { name: "holder", type: "address" },
    { name: "message", type: "string" },
    { name: "nonce", type: "uint256" },
  ],
};
const MESSAGE = {
  holder: "0x" + "ab".repeat(20),
  message: "the mortality demo",
  nonce: 1,
};

// ---- fixture: the same mnemonic + lane as merkle_serial_sign.test.js -----
const FIXTURE_MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const ORIGIN = 1000;
const fixtureAddresses = deriveScheduleAddressesFromMnemonic(FIXTURE_MNEMONIC, 8, MESSAGE_LANE_ROOT, { scheduleOrigin: ORIGIN, validityWindow: VALIDITY_WINDOW_BLOCKS })
  .map((a) => a.address);

const HEIGHT = 1020;        // window 5 at deployment 1000, vw 4

test("T1: the seam composes — serialDigestJS over an EIP-712 hash is the contract recipe", () => {
  const typedHash = TypedDataEncoder.hash(DOMAIN, TYPES, MESSAGE);
  const digest = serialDigestJS(HEIGHT, typedHash);
  const manual = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ["string", "uint64", "bytes32"], ["SerialSigner", HEIGHT, typedHash]));
  assert.equal(digest, manual,
    "the typed data's EIP-712 digest plugs into serialDigestJS unchanged");
  const plain = ethers.keccak256(ethers.toUtf8Bytes(MESSAGE.message));
  assert.notEqual(typedHash, plain);
  assert.notEqual(digest, serialDigestJS(HEIGHT, plain));
});

test("T2: the typed message is signed by the window's message-lane key, not the crown", async () => {
  const window = 5; // (1020 - 1000) / 4
  const windowKeyPath = `${MESSAGE_LANE_ROOT}${HEIGHT}`; // the leaf is the window's block height (1020 = 1000 + 5*4)
  const rootNode = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(FIXTURE_MNEMONIC).computeSeed());
  const typedHash = TypedDataEncoder.hash(DOMAIN, TYPES, MESSAGE);
  const digest = serialDigestJS(HEIGHT, typedHash);
  const sig = new SigningKey(rootNode.derivePath(windowKeyPath).privateKey).sign(digest);

  const recovered = ethers.recoverAddress(digest, ethers.Signature.from(sig.serialized));
  const windowKey = fixtureAddresses[window];
  assert.equal(recovered.toLowerCase(), windowKey.toLowerCase(),
    "recovery over the serial digest returns the window's message-lane key");
  const crownKey = rootNode.derivePath(`44'/60'/235711'/0/${window}`).address;
  assert.notEqual(recovered.toLowerCase(), crownKey.toLowerCase(),
    "the crown key never speaks for a typed message");
  const bare = ethers.recoverAddress(typedHash, ethers.Signature.from(sig.serialized));
  assert.notEqual(bare.toLowerCase(), recovered.toLowerCase(),
    "the signature is over serialDigest(height, typedHash), not the typed hash alone");
});

test("T3: domain and height are distinct layers of the digest", () => {
  const typedHash = TypedDataEncoder.hash(DOMAIN, TYPES, MESSAGE);
  const otherDomain = { ...DOMAIN, verifyingContract: "0x000000000000000000000000000000000000bEEF" };
  const otherTypedHash = TypedDataEncoder.hash(otherDomain, TYPES, MESSAGE);
  assert.notEqual(otherTypedHash, typedHash, "the EIP-712 domain is part of the typed hash");
  assert.notEqual(serialDigestJS(HEIGHT, otherTypedHash), serialDigestJS(HEIGHT, typedHash),
    "the domain is inside the signed bytes");
  assert.notEqual(serialDigestJS(HEIGHT + 1, typedHash), serialDigestJS(HEIGHT, typedHash),
    "the height is the outer layer of the digest");
  assert.equal(serialDigestJS(HEIGHT + 1, typedHash),
    ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
      ["string", "uint64", "bytes32"], ["SerialSigner", HEIGHT + 1, typedHash])));
});

// ---- T4/T5: the function itself, through the REAL vanilla pipeline -------
const LN = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const LEAN_ROOT = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(LN).computeSeed());
const ORIGIN_TD = 1000;
const VW_TD = 4;
const LEAN_FAM = HDNodeWallet.fromExtendedKey(
  LEAN_ROOT.derivePath("m/44'/60'/23571113'/0'").extendedKey).deriveChild(0);
const LEAN_W = 32;

const leanLeafAt = (i) => merkleLeafHash(LEAN_FAM.deriveChild(ORIGIN_TD + i * VW_TD).address);
const leanRoot = merkleRoot((i) => LEAN_FAM.deriveChild(ORIGIN_TD + i * VW_TD).address, LEAN_W);

const LEAN_ARTIFACT = makeLeanArtifact({
  lane: MESSAGE_LANE_ROOT, stemXpub: xpubForLane(LN, MESSAGE_LANE_ROOT),
  width: LEAN_W, root: leanRoot,
  scheduleOrigin: ORIGIN_TD, validityWindow: VW_TD,
});

function leanShim(blockNumber, maxAhead) {
  const rootIface = new ethers.Interface(["function serialRoot() view returns (bytes32)"]);
  const maxIface = new ethers.Interface(["function maxHeightAhead() view returns (uint64)"]);
  return {
    getBlockNumber: async () => blockNumber,
    call: async ({ data }) => {
      if (data === rootIface.encodeFunctionData("serialRoot", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [LEAN_ARTIFACT.root]);
      if (data === maxIface.encodeFunctionData("maxHeightAhead", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["uint64"], [maxAhead]);
      throw new Error("typed shim: unexpected call " + String(data).slice(0, 10));
    },
  };
}
function leanDevice() {
  return {
    signSerialDigest: async (path, digest) =>
      new ethers.SigningKey(LEAN_ROOT.derivePath(path).privateKey).sign(digest).serialized,
  };
}
const LEAN_BIRTH = 1000, LEAN_VW = 4;
const LEAN_NOW = LEAN_BIRTH + 20;      // window 5 open
const LEAN_HEIGHT = LEAN_NOW + 2;      // ceiling ok with maxAhead 100
const LEAN_WALLET = ethers.Wallet.createRandom().address;
const leanCfg = { RPC: "http://localhost:1", CHAIN_ID: 1, WALLET: LEAN_WALLET,
  MNEMONIC: LN, provider: leanShim(LEAN_NOW, 100) };

test("T4: the handler's digest equals T1's seam (the pipeline signs the typed digest)", async () => {
  const typedHash = TypedDataEncoder.hash(DOMAIN, TYPES, MESSAGE);
  const expectedDigest = serialDigestJS(LEAN_HEIGHT, typedHash);
  const pc = { typedData: { types: TYPES, primaryType: "SerialDemo", domain: DOMAIN, message: MESSAGE }, height: LEAN_HEIGHT };
  const { blob } = await serialSignTypedData(pc, leanCfg, () => {}, leanDevice(), LEAN_ARTIFACT, LEAN_BIRTH, LEAN_VW);
  const sig = ethers.Signature.from(blob.signature);
  const recovered = ethers.recoverAddress(expectedDigest, sig);
  assert.equal(recovered.toLowerCase(), blob.serialKey.toLowerCase(),
    "the signed digest is serialDigest(height, EIP-712 hash) — T1's seam, hit by the handler");
  assert.equal(blob.height, LEAN_HEIGHT);
  assert.equal(String(blob.width), String(LEAN_W));
  // the window's key: window 5 -> leafIndex 5 of the lane
  assert.equal(blob.serialKey.toLowerCase(), LEAN_FAM.deriveChild(ORIGIN_TD + 5 * VW_TD).address.toLowerCase());
  assert.equal(blob.leafIndex, 5, "vanilla: leafIndex == window (0-based)");
});

test("T5: serialSignTypedData and serialSignPersonal are one pipeline under two names", async () => {
  const typed = await serialSignTypedData(
    { typedData: { types: TYPES, primaryType: "SerialDemo", domain: DOMAIN, message: MESSAGE }, height: LEAN_HEIGHT },
    leanCfg, () => {}, leanDevice(), LEAN_ARTIFACT, LEAN_BIRTH, LEAN_VW);
  const personal = await serialSignPersonal(
    { messageHex: ethers.hexlify(ethers.toUtf8Bytes("same window, different digest")).slice(2), height: LEAN_HEIGHT },
    leanCfg, () => {}, leanDevice(), LEAN_ARTIFACT, LEAN_BIRTH, LEAN_VW);
  assert.deepEqual(typed.blob.siblings.map(String), personal.blob.siblings.map(String),
    "same window, same proof — one pipeline under two names");
  assert.equal(typed.blob.serialKey.toLowerCase(), personal.blob.serialKey.toLowerCase());
  assert.equal(typed.blob.leafIndex, personal.blob.leafIndex);
  assert.notEqual(typed.blob.signature, personal.blob.signature,
    "different messages → different digests → different signatures");
});
