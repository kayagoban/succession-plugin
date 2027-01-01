// screens-internals.js — the screens' shared grammar bits, split out so the
// VIEWS (views.js) can speak the same language without importing the whole
// screens module (which would drag every screen's body-template into the
// view layer). $ and trace are the only two things a view needs.
import { obslog } from "../core/obs.js";

export const $ = (id) => document.getElementById(id);
export const trace = (what, detail) => obslog("screen", what, detail);

// Grammar-level constants the views share with the screens (lane
// split): the current signer signer path and the per-chain name row. Living here
// means views.js never imports screens.js (which would drag every screen's
// body-template into the view layer).
// The signer lane stem: the seat is named by its block height —
// m/44'/60'/235711'/0/<hdPathIndex> — so there is no fixed seat path.
export const FAMILY_STEM = "44'/60'/235711'/0/";
export const NET_NAME = { 1: "Mainnet", 11155111: "Sepolia", 31337: "Localnet" };
