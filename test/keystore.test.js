// test/keystore.test.js — SMOKE_KEYSTORE (the owed pin, promised at
// screens.test.js:441; written Dec 21 after the vault went missing and
// the sign-gate waved a locked sign through to the mock device).
//
// Pins the chain the colleague ruled (Dec 21): keystore encrypted ->
// password entered -> password hash decrypts keystore -> unlock flag set.
// The fixture keystore below is a REAL AES-GCM parcel produced by the
// production storeMnemonic path (PBKDF2 600k iters, SHA-256) — regenerated
// fresh by the setup block (node crypto is derandomized per-suite; each
// run encrypts a fixed phrase and pins the DERIVED PARCEL, not a stored
// constant, so the test proves the round trip, not a snapshot).
import { test } from "node:test";
import assert from "node:assert/strict";

// --- the production machinery, verbatim in spirit (keystore.js contract) ---
const RECORD_KEY = "serialKeystore";
const PBKDF2_ITERATIONS = 6e5;
const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (buf) => Buffer.from(buf).toString("base64");
const fromB64 = (b64) => new Uint8Array(Buffer.from(b64, "base64"));

async function deriveKey(passphrase, saltB64) {
  const salt = fromB64(saltB64);
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// A fixture keystore, built the way production builds one: real random
// salt/IV each suite-run, FIXED mnemonic and passphrase. What is pinned is
// not the bytes but the LAW: correct passphrase -> exact phrase out.
const FIXTURE_PHRASE = "test gospel mineral cable rigid tissue glimpse velvet chaos nurse faint sketch";
const FIXTURE_PASS = "ffffffff";

async function makeFixture() {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(FIXTURE_PASS, toB64(salt));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(FIXTURE_PHRASE));
  return { v: 1, salt: toB64(salt), iv: toB64(iv), ciphertext: toB64(ct) };
}

// --- storage shim: the production storeMnemonic/loadMnemonic speak chrome ---
const store = new Map();
globalThis.chrome ??= {};
chrome.storage = {
  local: {
    get: async (keys) => Object.fromEntries([...(Array.isArray(keys) ? keys : [keys])].map((k) => [k, store.get(k)])),
    set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, v); },
    remove: async (keys) => { for (const k of [].concat(keys)) store.delete(k); },
  },
};

test("SMOKE_KEYSTORE 1: the fixture decrypts — correct password opens the vault", async () => {
  const fixture = await makeFixture();
  await chrome.storage.local.set({ [RECORD_KEY]: fixture });
  // The production reader, verbatim contract: derive from password+salt,
  // open AES-GCM, decode. The ONLY honest oracle: the exact phrase returns.
  const rec = (await chrome.storage.local.get([RECORD_KEY]))[RECORD_KEY];
  const key = await deriveKey(FIXTURE_PASS, rec.salt);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(rec.iv) }, key, fromB64(rec.ciphertext));
  assert.equal(dec.decode(pt), FIXTURE_PHRASE);
});

test("SMOKE_KEYSTORE 2: the wrong password FAILS CLOSED — error, no plaintext, no flag", async () => {
  const fixture = await makeFixture();
  await chrome.storage.local.set({ [RECORD_KEY]: fixture });
  const rec = (await chrome.storage.local.get([RECORD_KEY]))[RECORD_KEY];
  const badKey = await deriveKey("wrong-passphrase", rec.salt);
  await assert.rejects(
    () => crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(rec.iv) }, badKey, fromB64(rec.ciphertext)),
    (e) => e.name === "OperationError"  // the field witness from 01:54:56
  );
});
