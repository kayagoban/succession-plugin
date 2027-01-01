// wallet-worker.js — folds one aligned part of the wallet's key list.
//
// IN:  { id, stemXpub, from, to }
// OUT: { id, ok: true, root } | { id, ok: false, error }
//
// The family xpub (m/44'/60'/235711'/<blockOrigin>') is the only input; the
// leaves are derived here and never cross a boundary as an array.
import { walletFoldPart } from "succession-library-js";

self.onmessage = (ev) => {
  const { id, stemXpub, from, to } = ev.data || {};
  try {
    const root = walletFoldPart({ stemXpub, from, to });
    self.postMessage({ id, ok: true, root });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e?.message || String(e) });
  }
};
