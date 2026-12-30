#!/usr/bin/env node
// test/merkle_pyramid.test.js — the vanilla counterpart of test/pyramid.test.js.
//
// The coordinator's nets. Drives the REAL foldCoordinator against Node
// worker_threads (the spawn injection point) with foldCoordinatorInThread as
// the single-thread oracle. The vanilla tree is a perfect tree: the width is
// a power of two, parts tile it exactly, the root is the fixed-order fold of
// the part roots.
//
//   PC1  width 512 (one part at partLeaves 512, or 8 parts at 64) == the
//        in-thread fold
//   PC2  width 2048 through waves == the in-thread oracle
//   PC3  cap enforcement observed (the persistent pool holds cap workers;
//        spawn count == cap, not parts)
//   PC4a loud death: a poisoned part fails the whole fold — no silent root
//   PC4b DISHONEST DATA is NOT detectable by the coordinator — the control
//        that names the boundary (a hijacked derivation yields a different
//        root silently; detection lives downstream in the anchor)

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mnemonic } from "ethers";
import {
  foldCoordinator, foldCoordinatorInThread, nodeWorkerSpawner,
  xpubForLane, MESSAGE_LANE_ROOT,
} from "succession-library-js";

const MNEMONIC = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
const ORIGIN = 1000;
const VW = 4;
const XPUB = xpubForLane(MNEMONIC, MESSAGE_LANE_ROOT);

// Node-side worker: the vanilla part protocol { id, xpub, partIndex, partSize }
// -> { id, ok, root }, calling foldCoordinatorInThread's per-part worker
// (foldPartInThread) through foldRange the same way chunk-worker.js does.
const LIB_URL = import.meta.resolve("succession-library-js");
const dir = mkdtempSync(join(tmpdir(), "merkle-pyr-"));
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
    } catch (e) {
      parentPort.postMessage({ id: msg.id, ok: false, error: e.message });
    }
  });
})();
`);
const nodeSpawn = nodeWorkerSpawner(workerPath);

test("PC1: coordinator folds width 512 == in-thread fold", async () => {
  const W = 512;
  const solo = foldCoordinatorInThread({ xpub: XPUB, width: W, partLeaves: 64, scheduleOrigin: ORIGIN, validityWindow: VW });
  const got = await foldCoordinator({ spawn: nodeSpawn, xpub: XPUB, width: W, partLeaves: 64, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(got.root, solo.root, "coordinator root == in-thread root");
  assert.equal(got.width, W, "width");
});

test("PC2: width 2048 through waves == in-thread oracle", async () => {
  const W = 2048;
  const solo = foldCoordinatorInThread({ xpub: XPUB, width: W, partLeaves: 64, scheduleOrigin: ORIGIN, validityWindow: VW });
  const got = await foldCoordinator({ spawn: nodeSpawn, xpub: XPUB, width: W, partLeaves: 64, cap: 4, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(got.root, solo.root, "coordinator root == oracle root (waved)");
  assert.equal(got.width, W, "width");
});

test("PC3: the cap is honored — the pool holds cap workers, not one per part", async () => {
  // width 512, partLeaves 32 => 16 parts; cap 3 => 3 workers held, fed 16 jobs
  let spawns = 0, maxLive = 0, live = 0;
  const countingSpawn = async () => {
    spawns++; live++; maxLive = Math.max(maxLive, live);
    const w = await nodeSpawn();
    const origTerm = w.terminate.bind(w);
    w.terminate = () => { live--; return origTerm(); };
    return w;
  };
  const W = 512;
  await foldCoordinator({ spawn: countingSpawn, xpub: XPUB, width: W, partLeaves: 32, cap: 3, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(spawns, 3, "the persistent pool spawned cap workers, not one per part");
  assert.ok(maxLive <= 3, `live workers peaked at ${maxLive}, cap was 3`);
});

test("PC4a: worker ERROR is loud — the coordinator rejects, naming the part", async () => {
  const W = 1024; // 4 parts at partLeaves 256
  const poisoningSpawn = async () => {
    const w = await nodeSpawn();
    const origPost = w.postMessage.bind(w);
    w.postMessage = (msg) => {
      if (msg.partIndex === 2) origPost({ ...msg, xpub: "not-an-xpub" });
      else origPost(msg);
    };
    return w;
  };
  await assert.rejects(
    () => foldCoordinator({ spawn: poisoningSpawn, xpub: XPUB, width: W, partLeaves: 256, cap: 2, scheduleOrigin: ORIGIN, validityWindow: VW }),
    /part 2 failed/,
    "a failed part must reject the whole fold, loudly"
  );
});

test("PC4b: DISHONEST DATA is NOT detectable by the coordinator — the boundary named", async () => {
  // a hijacked derivation: part 2 derives from a DIFFERENT xpub. Every part
  // folds successfully and the coordinator merges happily — the root
  // silently differs. Detection lives downstream (the anchor against the
  // live serialRoot), not here.
  const W = 1024;
  const IMPOSTOR_XPUB = xpubForLane(Mnemonic.fromEntropy("0x" + "22".repeat(16)).phrase, MESSAGE_LANE_ROOT);
  const honest = await foldCoordinator({ spawn: nodeSpawn, xpub: XPUB, width: W, partLeaves: 256, cap: 2, scheduleOrigin: ORIGIN, validityWindow: VW });
  const poisoningSpawn = async () => {
    const w = await nodeSpawn();
    const origPost = w.postMessage.bind(w);
    w.postMessage = (msg) => {
      if (msg.partIndex === 2) origPost({ ...msg, xpub: IMPOSTOR_XPUB });
      else origPost(msg);
    };
    return w;
  };
  const poisoned = await foldCoordinator({ spawn: poisoningSpawn, xpub: XPUB, width: W, partLeaves: 256, cap: 2, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.notEqual(poisoned.root, honest.root, "hijacked derivation yields a DIFFERENT root silently");
  // the honest control: a second clean run matches the first
  const clean = await foldCoordinator({ spawn: nodeSpawn, xpub: XPUB, width: W, partLeaves: 256, cap: 2, scheduleOrigin: ORIGIN, validityWindow: VW });
  assert.equal(clean.root, honest.root, "clean re-run matches (control case)");
});
