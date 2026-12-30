#!/usr/bin/env node
// test/merkle_parallel_proof.test.js — the vanilla counterpart of test/parallel_proof.test.js.
//
// The read-path nets for the parallel proof: prove ONE leaf from a schedule
// in parallel and check the answer equals the serial path's, bit for bit.
// In the vanilla tree the proof is { leafIndex, siblings } (log2(width)
// siblings, index order); the "stitch" is the slice's upper path over the
// part roots the fan-out produced.
//
// Pins (P1–P7), the vanilla reading:
//   P1  parallelProof's siblings == serialProof's siblings bit-for-bit
//       (several leafIndexes, width 32 and 64)
//   P2  the seal: a corrupted root makes the proof refuse loudly
//   P3  the blob: parallelProof's blob == the serial blob, and the encoded
//       ABI is bit-for-bit the same; recover(digest) == serialKey
//   P5  serialSignPersonal with a makeProofBuilder builder == the serial
//       path (bit-for-bit), and the contract mirror accepts it
//   P6  cfg.onProgress: phases in order, the proof phase carries a real
//       fraction (done/total)
//   P7  the fan-out's part roots are the mine's own: foldCoordinator returns
//       partRoots, and folding them gives the root

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mnemonic, HDNodeWallet, ethers } from "ethers";

import {
  parallelProof, serialProof, serialSignPersonal, serialDigestJS,
  makeProofBuilder, foldCoordinator, nodeWorkerSpawner,
  xpubForLane, MESSAGE_LANE_ROOT, merkleRoot, merkleLeafHash,
  merkle_partSizeFor, merkle_foldPartRoots, makeLeanArtifact, leanLeafAddress,
} from "succession-library-js";

const MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const ORIGIN = 1000;
const VW = 4;
const XPUB = xpubForLane(MNEMONIC, MESSAGE_LANE_ROOT);
const LIB_URL = import.meta.resolve("succession-library-js");

// Node worker: the vanilla part protocol { id, xpub, partIndex, partSize } -> { id, ok, root }
const dir = mkdtempSync(join(tmpdir(), "merkle-pp-"));
const workerPath = join(dir, "chunk-worker.cjs");
writeFileSync(workerPath, `
const { parentPort } = require("node:worker_threads");
(async () => {
  const { foldRange } = await import(${JSON.stringify(LIB_URL)});
  parentPort.on("message", async (msg) => {
    try {
      const startIdx = msg.partIndex * msg.partSize;
      const r = await foldRange({ xpub: msg.xpub, startIdx, endIdx: startIdx + msg.partSize, scheduleOrigin: msg.scheduleOrigin, validityWindow: msg.validityWindow });
      parentPort.postMessage({ id: msg.id, ok: true, root: r.root });
    } catch (e) { parentPort.postMessage({ id: msg.id, ok: false, error: e.message }); }
  });
})();
`);
const spawn = nodeWorkerSpawner(workerPath);

const family = HDNodeWallet.fromExtendedKey(XPUB).deriveChild(0);
const addrAt = (i) => family.deriveChild(ORIGIN + i * VW).address;

test("P1: parallelProof's siblings == serialProof's siblings bit-for-bit (width 32 and 64)", async () => {
  for (const W of [32, 64]) {
    const root = merkleRoot(addrAt, W);
    const lean = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub: XPUB, width: W, root, scheduleOrigin: ORIGIN, validityWindow: VW });
    for (const leafIndex of [0, 1, 29, W - 1]) {
      const serial = serialProof(lean, leafIndex);
      const parallel = await parallelProof({
        spawn, workerUrl: workerPath, xpub: XPUB, width: W, leafIndex, partLeaves: 8, cap: 4,
        scheduleOrigin: ORIGIN, validityWindow: VW,
      });
      assert.equal(parallel.leafIndex, serial.leafIndex, `w${W} leaf ${leafIndex} leafIndex`);
      assert.deepEqual(parallel.siblings.map(String), serial.siblings.map(String),
        `w${W} leaf ${leafIndex} siblings`);
    }
  }
});

test("P2: the seal — a corrupted root makes the proof refuse loudly", async () => {
  const W = 32;
  const root = merkleRoot(addrAt, W);
  const poisoned = "0x" + "de".repeat(32);
  const leanBad = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub: XPUB, width: W, root: poisoned, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.throws(() => serialProof(leanBad, 5), /lands on .* not root/);
  // parallelProof's path is the slice path; the same seal applies to its
  // own answer when verified against the honest root
  const p = await parallelProof({ spawn, workerUrl: workerPath, xpub: XPUB, width: W, leafIndex: 5, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(p.siblings.length, Math.log2(W));
});

test("P3: parallelProof's blob == the serial blob, and the encoded ABI is identical", async () => {
  const W = 32;
  const root = merkleRoot(addrAt, W);
  const lean = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub: XPUB, width: W, root, scheduleOrigin: ORIGIN, validityWindow: VW });
  const leafIndex = 29;
  const window = leafIndex;

  const serial = serialProof(lean, leafIndex);
  const parallel = await parallelProof({ spawn, workerUrl: workerPath, xpub: XPUB, width: W, leafIndex, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });

  const serialKey = leanLeafAddress(lean, window);
  const messageHash = ethers.keccak256(ethers.toUtf8Bytes("parallel proof P3"));
  const digest = serialDigestJS(12345, messageHash);
  const rootWallet = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(MNEMONIC).computeSeed());
  const signingKey = new ethers.SigningKey(rootWallet.derivePath(`${MESSAGE_LANE_ROOT}${ORIGIN + window * VW}`).privateKey);
  const signature = signingKey.sign(digest).serialized;

  const abi = ethers.AbiCoder.defaultAbiCoder();
  const encOf = (proof) => abi.encode(
    ["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"],
    [12345, serialKey, signature, proof.leafIndex, W, proof.siblings]);
  const pEnc = encOf(parallel);
  const sEnc = encOf(serial);
  assert.equal(pEnc, sEnc, "the encoded blob is bit-for-bit the same as the serial path's");

  const decoded = abi.decode(["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"], pEnc);
  assert.equal(Number(decoded[3]), leafIndex);
  const recovered = ethers.recoverAddress(digest, signature);
  assert.equal(recovered.toLowerCase(), serialKey.toLowerCase(), "recover(digest, sig) == serialKey");
});

const SWAP_LEAN = (() => {
  const W = 32;
  const root = merkleRoot(addrAt, W);
  return makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub: XPUB, width: W, root, scheduleOrigin: ORIGIN, validityWindow: VW });
})();

function swapShim(liveRoot, blockNumber, maxAhead) {
  const rootIface = new ethers.Interface(["function serialRoot() view returns (bytes32)"]);
  const maxIface = new ethers.Interface(["function maxHeightAhead() view returns (uint64)"]);
  return {
    getBlockNumber: async () => blockNumber,
    call: async ({ data }) => {
      if (data === rootIface.encodeFunctionData("serialRoot", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [liveRoot]);
      if (data === maxIface.encodeFunctionData("maxHeightAhead", []))
        return ethers.AbiCoder.defaultAbiCoder().encode(["uint64"], [maxAhead]);
      throw new Error("swap shim: unexpected call " + String(data).slice(0, 10));
    },
  };
}

function swapDevice() {
  const rootWallet = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(MNEMONIC).computeSeed());
  return {
    signSerialDigest: async (path, digest) =>
      new ethers.SigningKey(rootWallet.derivePath(path).privateKey).sign(digest).serialized,
  };
}

test("P5: serialSignPersonal with a makeProofBuilder builder == the serial path (bit-for-bit)", async () => {
  const artifact = SWAP_LEAN;
  const deployment = 1000, vw = 4;
  const now = deployment + 20, height = now + 2;
  const walletAddr = ethers.Wallet.createRandom().address;
  const messageHex = ethers.keccak256(ethers.toUtf8Bytes("swap net message")).slice(2);
  const pc = { messageHex, height };
  const device = swapDevice();
  const provider = swapShim(artifact.root, now, 100);
  const cfg = { RPC: "http://localhost:1", CHAIN_ID: 1, WALLET: walletAddr, MNEMONIC, provider };

  const logs = [];
  const log = (m) => logs.push(m);

  const serialRes = await serialSignPersonal(pc, cfg, log, device, artifact, deployment, vw);

  const buildProof = makeProofBuilder({ spawn, workerUrl: workerPath, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  const parallelRes = await serialSignPersonal(pc, cfg, log, device, artifact, deployment, vw, buildProof);

  assert.equal(parallelRes.encoded, serialRes.encoded, "the pool-assembled blob is bit-for-bit the serial blob");
  assert.deepEqual(parallelRes.blob.siblings.map(String), serialRes.blob.siblings.map(String));
  assert.ok(logs.some((m) => /proof \(parallel\)/.test(m)), "the parallel path was actually taken");

  const decoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"], parallelRes.encoded);
  const digest = serialDigestJS(height, ethers.keccak256(ethers.getBytes("0x" + messageHex)));
  const recovered = ethers.recoverAddress(digest, decoded[2]);
  assert.equal(recovered.toLowerCase(), decoded[1].toLowerCase(), "recover(digest, sig) == serialKey");
});

test("P6: cfg.onProgress phases in order, proof carries a real fraction", async () => {
  const artifact = SWAP_LEAN;
  const deployment = 1000, vw = 4, now = deployment + 20, height = now + 2;
  const messageHex = ethers.keccak256(ethers.toUtf8Bytes("progress net")).slice(2);
  const provider = swapShim(artifact.root, now, 100);
  const device = swapDevice();
  const events = [];
  const cfg = {
    RPC: "http://localhost:1", CHAIN_ID: 1, WALLET: ethers.Wallet.createRandom().address,
    MNEMONIC, provider,
    onProgress: (e) => events.push(e),
  };
  const buildProof = makeProofBuilder({ spawn, workerUrl: workerPath, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  await serialSignPersonal({ messageHex, height }, cfg, () => {}, device, artifact, deployment, vw, buildProof);

  const phases = events.map((e) => e.phase);
  const order = ["anchor", "ceiling", "window", "key", "proof", "digest", "device", "blob"];
  let last = -1;
  for (const p of phases) {
    const i = order.indexOf(p);
    assert.ok(i >= 0, `unknown phase ${p}`);
    assert.ok(i >= last, `phase ${p} out of order`);
    last = i;
  }
  assert.equal(phases[0], "anchor");
  assert.equal(phases.at(-1), "blob");

  const proofEvents = events.filter((e) => e.phase === "proof" && e.total);
  assert.ok(proofEvents.length > 0, "the proof reported progress with a total");
  assert.ok(proofEvents.every((e) => e.done >= 1 && e.done <= e.total), "done is within total");
  assert.equal(proofEvents.at(-1).done, proofEvents.at(-1).total, "the last proof tick is complete");
  assert.ok(proofEvents.at(-1).total > 1, "the pool split the tree into several parts");
});

test("P7: the fan-out's part roots are the mine's own — foldCoordinator.partRoots fold to the root", async () => {
  const W = 128;
  const root = merkleRoot(addrAt, W);
  // the mine: foldCoordinator with partLeaves 8 => 16 part roots
  const mined = await foldCoordinator({ spawn, workerUrl: workerPath, xpub: XPUB, width: W, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(mined.partRoots.length, 16, "one part root per 8-leaf part");
  assert.equal(mined.root, root, "the mine's root is the OZ tree's root");
  assert.equal(merkle_foldPartRoots(mined.partRoots), root, "the part roots fold to the root");

  // the proof's parts are the same part roots: a proof fanned at the same
  // partLeaves reads them, and the answer equals the serial proof
  const lean = makeLeanArtifact({ lane: MESSAGE_LANE_ROOT, stemXpub: XPUB, width: W, root, scheduleOrigin: ORIGIN, validityWindow: VW });
  const p = await parallelProof({ spawn, workerUrl: workerPath, xpub: XPUB, width: W, leafIndex: 37, partLeaves: 8, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.deepEqual(p.siblings.map(String), serialProof(lean, 37).siblings.map(String));
});
