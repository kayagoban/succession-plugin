// chunk-worker.js — THE FOLD PYRAMID'S WORKER (the mine's successor on the
// leaf-fold path; mine-worker.js keeps the derivation+RPC job, this one
// owns derivation + folding, per §5.1.1 THE MEMORY LAW — "make it so,"
// .
//
// THE DERIVATION CONTRACT (supersedes the W5 leaf-data protocol): the
// worker receives DERIVATION WORK, not derived leaves — no leaf array
// ever crosses a message boundary:
//
//  IN: { id, xpub, startIdx, endIdx, subSize } — a few hundred bytes
//  OUT: { id, ok: true, summitHash, width } — one message, then quiet
//  { id, ok: false, error } — the loud-death law
//
// All folding is done by foldRange (the library, succession-library-js): derives the range's
// leaves locally (the ADDRESS RECIPE, G1's law), folds in sub-chunks of
// `subSize` (the memory bound — node arrays live one sub-chunk at a
// time), merges sub-mountains pairwise LOCALLY with the part-base shift
// (the base-shift discovery, mmr-js 35bc5c9 — via the library), and answers with 32 bytes.
//
// Bundle note: ethers rides in via the library's fold-range — the esbuild entry
// grows accordingly (expected ~+50 KB gzip; verified at build time).
// A worker that cannot touch the network still cannot hang on it: no
// RPC, no fetch, no storage.
import { foldRange } from "succession-library-js";

self.onmessage = (ev) => {
  const { id, xpub, startIdx, endIdx, subSize, targetOrdinal } = ev.data || {};
  // THE PROGRESS LAW: the worker says how much of its
  // range is folded as it goes — one `progress` message per sub-chunk
  // (subSize leaves), carrying the leaf counts, alongside (not instead of)
  // the one final answer. The aggregator sums the 8 workers' leaf counts
  // against the mountain's total: a real fraction from the first seconds.
  const onProgress = (done, total) => {
    self.postMessage({ id, progress: true, done, total });
  };
  foldRange({ xpub, startIdx, endIdx, subSize, targetOrdinal, onProgress })
    .then((r) => {
      self.postMessage({
        id,
        ok: true,
        summitHash: r.summitHash,
        width: String(r.width),
        ...(r.localPath ? { localPath: r.localPath } : {}),
      });
    })
    .catch((e) => {
      self.postMessage({ id, ok: false, error: e?.message || String(e) });
    });
};
