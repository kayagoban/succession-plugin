// MODE (post-TEST_MODE era, canon: TEST_MODE was evaluated
// to false everywhere and simplified away; the harness branch is gone from
// this file and from every consumer).
//
// The plugin speaks Sepolia production. Every surface (popup, background,
// popup-tab, harness) imports its chain constants from HERE — never
// redeclares them.
//
// The Sepolia values are GENERATED — one source of truth per value:
// script/private_constants.py → gen_constants_js.py → ./constants.gen.js.
// mode.js restates nothing: it re-exports what the generator wrote, so a
// family flip is a regen, never a hand edit in two files.
import { RPC, CHAIN_ID, WALLET, REGISTRY, FAMILY } from "./constants.gen.js";

const SEPOLIA = { RPC, CHAIN_ID, WALLET, REGISTRY, FAMILY };

// Localnet oracle: the SuccessionRegistry IS the SerialRootBuilder
// 
// merkle root functions). Same address as REGISTRY, written by the ritual.

export const CHAIN = SEPOLIA;

export const SEPOLIA_SETUP_KEY = "sepoliaRpc";
const rpcStore = { url: null };
// getRpc: ONE DOOR for every provider construction
//  — the sepoliaSetup gate). The user's stored URL wins; falling
// back to the built-in constant only before the gate has ever run
// (fresh install).
export async function getRpc() {
  if (rpcStore.url) return rpcStore.url;
  try {
    const { [SEPOLIA_SETUP_KEY]: saved } = await chrome.storage.local.get(SEPOLIA_SETUP_KEY);
    if (saved) rpcStore.url = saved;
  } catch { /* no storage api (tests/net): fall through */ }
  return rpcStore.url || CHAIN.RPC;
}
// setRpc: the sepoliaSetup screen's ONLY write. The caller hands a URL it
// has already proven (the gate's handshake); this does not re-verify.
export async function setRpc(url) {
  rpcStore.url = url;
  try { await chrome.storage.local.set({ [SEPOLIA_SETUP_KEY]: url }); }
  catch { /* memory-only (tests/net) */ }
}

// ---- the user's CURRENT WALLET -------------------------------------
// The address of record for the wallet the user DEPLOYED. The built-in WALLET
// constant is the harness/test wallet — never the user's — so the balance
// surface, send flow, and dapp pipeline must read THIS, not the constant.
// Storage-backed like sepoliaRpc: durable, survives restarts. No deployed
// wallet = null, and the boot gate shows NO balance page (the balance page
// exists to show a wallet the user deployed —.
const CURRENT_WALLET_KEY = "currentWallet";
let currentWalletCache = null;
export async function getCurrentWallet() {
  if (currentWalletCache) return currentWalletCache;
  try {
    const { [CURRENT_WALLET_KEY]: saved } = await chrome.storage.local.get(CURRENT_WALLET_KEY);
    if (saved) currentWalletCache = saved;
  } catch { /* no storage api (tests/net) */ }
  return currentWalletCache;
}
// Written at deployment (the handoff's address); cleared on disconnect.
// No verification here — the caller hands the address the CHAIN answered.
export async function setCurrentWallet(addr) {
  currentWalletCache = addr;
  try { await chrome.storage.local.set({ [CURRENT_WALLET_KEY]: addr }); }
  catch { /* memory-only (tests/net) */ }
}
export async function clearCurrentWallet() {
  currentWalletCache = null;
  try { await chrome.storage.local.remove(CURRENT_WALLET_KEY); }
  catch { /* memory-only (tests/net) */ }
}
// REGISTRY follows the CHAIN: the value is the generated constant,
// re-exported above. ORACLE was retired; call sites speak REGISTRY.
export { RPC, CHAIN_ID, WALLET, REGISTRY, FAMILY };
