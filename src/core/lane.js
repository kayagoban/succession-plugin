// lane.js — the plugin's own ledger-lane stem (the xpub cut point).
//
// The library banned MESSAGE_LANE_STEM (no in-scope reader there), but the
// plugin's ledger lane reads the device's xpub at this path: the fully
// hardened stem m/44'/60'/23571113' — account 0 and the leaf index stay
// NON-hardened children. Derived from the library's MESSAGE_LANE_ROOT so
// the two can never drift.

import { MESSAGE_LANE_ROOT } from "succession-library-js";

export const MESSAGE_LANE_STEM = (() => {
  const m = MESSAGE_LANE_ROOT.match(/^(m\/.*)\/0\/$/);
  if (!m) throw new Error("MESSAGE_LANE_STEM: unexpected lane shape " + MESSAGE_LANE_ROOT);
  return m[1];
})();
