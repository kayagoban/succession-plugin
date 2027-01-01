// mine-worker.js — the genesis mine, off the popup's thread
// : "you still mine 1 year of addresses, but in small chunks like you
// do with the ledger, and let it happen in the background").
//
// The popup's main thread froze at 99% CPU because a 657,000-address mine
// ran there synchronously. This Worker runs the SAME hoard code
// (mineSchedule → deriveScheduleAddressesChunked → computeRoot eth_call
// folds), chunked and yielding, and posts progress messages:
//
//  → { kind: "mine:progress", phase, done, total, ms } (many)
//  → { kind: "mine:done", artifact } (once, on success)
//  → { kind: "mine:error", message } (once, on failure)
//
// The popup owns the count decision (Sepolia year vs localnet fixture) and
// passes it in; the worker never invents a default.

import { ethers, JsonRpcProvider, HDNodeWallet, Mnemonic } from "ethers";
import { mineSchedule, mineFromXpub, MESSAGE_LANE_ROOT } from "succession-library-js";

self.onmessage = async (ev) => {
  const { rpc, chainId, oracle, mnemonic, xpub, count, chunkSize, scheduleOrigin, validityWindow } = ev.data || {};
  try {
    const provider = new JsonRpcProvider(rpc, chainId, { staticNetwork: true });
    // THE XPUB PREFERRED: when the caller hands an
    // xpub, the mine is the plugin-maker's one-caller — mineFromXpub (lane
    // shape, chunking, hoisted parent all internal). The mnemonic path is
    // kept for callers that cannot pre-neuter a node (test stubs). rpc
    // rides along: ethers v6 hides the endpoint from the provider, and the
    // chunk policy needs it.
    const artifact = (xpub
      ? mineFromXpub(provider, oracle, xpub, { count, scheduleOrigin, validityWindow, rpcUrl: rpc, onProgress: (p) => self.postMessage({ kind: "mine:progress", ...p }) })
      : mineSchedule(provider, oracle, mnemonic, {
          count, scheduleOrigin, validityWindow,
          ...(chunkSize ? { chunkSize } : {}),
          onProgress: (p) => self.postMessage({ kind: "mine:progress", ...p }),
        }));
    self.postMessage({ kind: "mine:done", artifact: await artifact });
  } catch (e) {
    self.postMessage({ kind: "mine:error", message: e?.message || String(e) });
  }
};
