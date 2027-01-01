// util.js — the plugin's two generic formatters and its provider seam.
// (Relocated out of succession_library.js,.) The library ruled
// makeProvider a caller's concern; the plugin keeps its own for the signing
// pipelines and the tests.

import { JsonRpcProvider } from "ethers";

export const stringifyErr = (e) => {
  try { return e?.stack || e?.message || JSON.stringify(e, Object.getOwnPropertyNames(e)); }
  catch { return String(e); }
};

export const fmtEth = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";

/// The provider seam: `cfg.provider` is the test seam (the nets inject a
/// shim; production never sets it).
export function makeProvider(cfg) {
  if (cfg?.provider) return cfg.provider;
  return new JsonRpcProvider(cfg.RPC, cfg.CHAIN_ID, { staticNetwork: true });
}
