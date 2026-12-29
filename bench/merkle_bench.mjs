#!/usr/bin/env node
// bench/merkle_bench.mjs — the vanilla sign-pipeline benchmark.
//
// A benchmark, not a test: it measures and prints the serial-signing
// pipeline's stage costs; it does not assert. (Benchmarks belong outside the
// test suite — a wall-clock ceiling is a host-load measurement, not a
// correctness claim, and it flaps under parallel test load.)
//
// The stages of the vanilla pipeline:
//
//   proof      — merkle_pathInSlice (an array walk off the cached grid)
//   digest     — serialDigestJS (the height-bound digest)
//   ecdsa      — SigningKey.sign (the software device's primitive)
//   keyderive  — mnemonic → window key (the agreement check's cost)
//   encode     — ABI-encode the blob in the contract's struct order
//
// The vanilla proof is an array walk (no derivation), so the proof cost is
// flat in the leafIndex — reported at a low and a high leafIndex per width.
//
// Run: node bench/merkle_bench.mjs

import { performance } from "node:perf_hooks";
import * as ethers_ from "ethers";
import { Mnemonic, HDNodeWallet, SigningKey, keccak256 } from "ethers";

import {
  deriveScheduleAddressesFromMnemonic, MESSAGE_LANE_ROOT,
  serialDigestJS, VALIDITY_WINDOW_BLOCKS,
  merkleLeafHash, merkleRoot, merkle_buildSlice, merkle_pathInSlice, merkle_partSizeFor,
} from "succession-library-js";

const MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const COUNT = 8;                 // localnet fixture shape
const WINDOW = 5;                // the window the sign proves
const DEPLOY = 1000n;
const VW = VALIDITY_WINDOW_BLOCKS;
const N = 60;                    // measured iterations

const addresses = deriveScheduleAddressesFromMnemonic(MNEMONIC, COUNT, MESSAGE_LANE_ROOT)
  .map((a) => a.address);
const leafAt = (i) => merkleLeafHash(addresses[i]);
const root = merkleRoot((i) => addresses[i], COUNT);
const partSize = merkle_partSizeFor(COUNT, COUNT);
const slice = merkle_buildSlice({ from: 0, to: COUNT - 1, partSize, leafAt, width: COUNT, root });

const signingKey = new SigningKey(
  HDNodeWallet.fromSeed(Mnemonic.fromPhrase(MNEMONIC).computeSeed())
    .derivePath(`${MESSAGE_LANE_ROOT}${WINDOW}`).privateKey);

const times = { proof: [], digest: [], ecdsa: [], keyderive: [], encode: [], total: [] };

// warm the JIT
for (let i = 0; i < 20; i++) merkle_pathInSlice(slice, WINDOW);

for (let i = 0; i < N; i++) {
  const msg = `benchmark message ${i}`;
  const msgHash = keccak256(ethers_.toUtf8Bytes(msg));
  const height = DEPLOY + BigInt(WINDOW) * BigInt(VW) + BigInt(i % Number(VW));
  const all = performance.now();

  let a = performance.now();
  const proof = merkle_pathInSlice(slice, WINDOW);
  let b = performance.now(); times.proof.push(b - a);

  a = performance.now();
  const digest = serialDigestJS(Number(height), msgHash);
  b = performance.now(); times.digest.push(b - a);

  a = performance.now();
  const sig = signingKey.sign(digest);
  b = performance.now(); times.ecdsa.push(b - a);

  a = performance.now();
  const freshKey = deriveScheduleAddressesFromMnemonic(MNEMONIC, WINDOW + 1, MESSAGE_LANE_ROOT).at(-1)?.address;
  if (!freshKey) throw new Error("key derivation returned no address at window " + WINDOW);
  b = performance.now(); times.keyderive.push(b - a);

  a = performance.now();
  const encoded = new ethers_.AbiCoder().encode(
    ["uint64", "address", "bytes", "uint256", "uint256", "bytes32[]"],
    [Number(height), freshKey, sig.serialized, proof.leafIndex, COUNT, proof.siblings]);
  b = performance.now(); times.encode.push(b - a);

  times.total.push(performance.now() - all);
}

const stats = (t) => {
  const out = {};
  for (const [k, arr] of Object.entries(t)) {
    const s = [...arr].sort((x, y) => x - y);
    out[k] = {
      n: arr.length,
      mean: +(arr.reduce((x, y) => x + y, 0) / arr.length).toFixed(3),
      p50: +s[Math.floor(arr.length * 0.5)].toFixed(3),
      p95: +s[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))].toFixed(3),
      p99: +s[Math.min(arr.length - 1, Math.floor(arr.length * 0.99))].toFixed(3),
      min: +s[0].toFixed(3), max: +s[arr.length - 1].toFixed(3),
    };
  }
  return out;
};
const S = stats(times);

// the scaling table: the vanilla proof is an array walk — flat in leafIndex
const scaleRows = [];
for (const W of [8, 16, 32, 64]) {
  const addrs = deriveScheduleAddressesFromMnemonic(MNEMONIC, W, MESSAGE_LANE_ROOT).map((a) => a.address);
  const la = (i) => merkleLeafHash(addrs[i]);
  const sl = merkle_buildSlice({ from: 0, to: W - 1, partSize: merkle_partSizeFor(W, W), leafAt: la, width: W, root: merkleRoot((i) => addrs[i], W) });
  const M2 = 100;
  const row = { width: W };
  for (const [label, ord] of [["low", 5], ["high", W - 1]]) {
    const t0 = performance.now();
    for (let i = 0; i < M2; i++) merkle_pathInSlice(sl, ord);
    row[label] = +((performance.now() - t0) / M2).toFixed(4);
  }
  scaleRows.push(row);
}

console.log("\nmerkle per-stage timings (ms), width 8, N =", N);
for (const [k, v] of Object.entries(S)) {
  console.log(`  ${k.padEnd(11)} p50=${String(v.p50).padStart(7)}  p95=${String(v.p95).padStart(7)}  mean=${String(v.mean).padStart(7)}  max=${String(v.max).padStart(7)}`);
}
console.log("\nscaling table (mean ms, M=100 runs each cell):");
for (const row of scaleRows) {
  console.log(`  width ${String(row.width).padStart(3)}: leaf5=${row.low}  lastLeaf=${row.high}`);
}
console.log("\n(4-block window at 12 s/block = 48000 ms; one sign = the total line)");
