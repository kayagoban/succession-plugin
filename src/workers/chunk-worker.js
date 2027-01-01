// chunk-worker.js — the fold worker: derive leaves from the xpub and fold
// an aligned part of the schedule to its root.
//
// IN:  { id, xpub, partIndex, partSize }
// OUT: { id, ok: true, root } | { id, ok: false, error }
import { foldRange } from "succession-library-js";

self.onmessage = (ev) => {
  const { id, xpub, partIndex, partSize, scheduleOrigin, validityWindow } = ev.data || {};
  const startIdx = partIndex * partSize;
  foldRange({ xpub, startIdx, endIdx: startIdx + partSize, scheduleOrigin, validityWindow })
    .then((r) => self.postMessage({ id, ok: true, root: r.root }))
    .catch((e) => self.postMessage({ id, ok: false, error: e?.message || String(e) }));
};
