// keystore.js — the software wallet's persistent home (first-run era).
//
// THE LAW: the mnemonic NEVER rests in
// plaintext. It is stored encrypted under the user's passphrase with
// WebCrypto's PBKDF2 (600k iterations, 256-bit key) + AES-GCM, salts and
// IVs random per save (cryptography chore = audited primitives, never
// hand-rolled — the world, my invention).
//
// Storage: chrome.storage.local (survives browser restarts — "stored"
// must mean stored, not session-scoped). One record per extension:
//  key: "serialKeystore"
//  value: { v, salt, iv, ciphertext } all base64 or hex strings
//
// The passphrase itself is NEVER persisted and NEVER leaves the caller;
// forgetting it means restoring from the recovery phrase (shown once at
// first software-wallet choice, per the first-run ruling).

const RECORD_KEY = "serialKeystore";

const PBKDF2_ITERATIONS = 600_000; // OWASP current for PBKDF2-SHA256
const CRYPTO_V = 1;                // keystore record version

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---- primitives (WebCrypto; every call async, none silent) --------------

async function deriveKey(passphrase, saltB64) {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const base = await crypto.subtle.importKey(
    "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function randB64(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return toB64(b.buffer);
}

// ---- API -----------------------------------------------------------------

/// True when a software wallet exists on this browser profile.
export async function hasKeystore() {
  const rec = (await chrome.storage.local.get([RECORD_KEY]))[RECORD_KEY];
  return !!rec;
}

/// Generate a fresh random wallet: 12-word BIP-39 mnemonic (128 bits of
/// entropy via ethers' Mnemonic), encrypted under passphrase, stored.
/// Returns the PLAINTEXT mnemonic — the caller shows it exactly once
/// (first-run ruling) and must never log or persist it.
export async function createSoftwareWallet(passphrase) {
  if (!passphrase || typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("passphrase required (min 8 chars) — it is the only thing guarding the stored key");
  }
  const { Mnemonic } = await import("ethers");
  const mnemonic = Mnemonic.fromEntropy(crypto.getRandomValues(new Uint8Array(16))).phrase;
  await storeMnemonic(mnemonic, passphrase);
  // Round-trip assert: the stored ciphertext decrypts to the exact phrase.
  const back = await loadMnemonic(passphrase);
  if (back !== mnemonic) throw new Error("keystore round-trip failed — refusing to leave a broken store");
  return mnemonic;
}

/// Encrypt + persist. Salt and IV are fresh per save (never reused).
export async function storeMnemonic(mnemonic, passphrase) {
  const salt = randB64(16);
  const iv = randB64(12);
  const key = await deriveKey(passphrase, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: fromB64(iv) }, key, enc.encode(mnemonic));
  await chrome.storage.local.set({
    [RECORD_KEY]: { v: CRYPTO_V, salt, iv, ciphertext: toB64(ct) },
  });
}

/// Decrypt + return the mnemonic, or throw (wrong passphrase / tampered
/// record — AES-GCM's auth tag fails loudly, never plausibly).
export async function loadMnemonic(passphrase) {
  const rec = (await chrome.storage.local.get([RECORD_KEY]))[RECORD_KEY];
  if (!rec) throw new Error("no software wallet stored");
  const key = await deriveKey(passphrase, rec.salt);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(rec.iv) }, key, fromB64(rec.ciphertext));
  return dec.decode(pt);
}

/// Destroy the stored wallet (the destructive counterpart to disconnect).
export async function destroyKeystore() {
  await chrome.storage.local.remove([RECORD_KEY]);
}
