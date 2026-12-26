// MODE (post-TEST_MODE era, canon: TEST_MODE was evaluated
// to false everywhere and simplified away; the harness branch is gone from
// this file and from every consumer).
//
// The plugin speaks Sepolia production. Every surface (popup, background,
// popup-tab, harness) imports its chain constants from HERE — never
// redeclares them.
//
// The Sepolia constants are the vault-era instance values (same spellings
// as script/private_constants.py — piped from master by the alignment sweep).
//
const SEPOLIA = {
  RPC: "http://192.168.1.151:8546",
  CHAIN_ID: 11155111,
  WALLET: "0xD4E5425c755293bfa772D9E1Aa797BB34ed54E36",
  REGISTRY: "0x4E065128198b010817F30152B4627256B7c0646d",
  FAMILY: "44'/60'/235711'/0/",
};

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
export const { RPC, CHAIN_ID, WALLET, FAMILY } = CHAIN;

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
// REGISTRY follows the CHAIN: one registry per chain, from HERE.
// The registry IS the fold oracle : one address, one name —
// ORACLE was retired; call sites speak REGISTRY.
export const REGISTRY = CHAIN.REGISTRY;
