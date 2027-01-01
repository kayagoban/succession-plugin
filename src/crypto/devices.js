// devices.js — the device-adapter layer, extracted from popup.js.
//
// ONE ADAPTER CONTRACT, TWO BODIES (and a mock): every consumer (signPending,
// signMessagePending, scrape, the confirm window's signer) speaks
// {getAddress, signTransaction, signPersonalMessage} and is blind to which
// body answers. The bodies:
//
//  - SOFTWARE: derived from the unlocked keystore mnemonic (set at unlock).
//  - LEDGER: real silicon via WebUSB, transport created per call — the
//  MetaMask/Rabbit pattern (rewrite): the transport is
//  created inside a live user gesture's call stack, so the
//  chooser works unpaired and opening is silent when paired.
//  - MOCK: integration/smoke scripts only —
//  the device; no USB, no chooser.
//
// The mode logic (which body is default) lives here too: effectiveDevice
// resolves software-unlocked > mode default (mock on localnet, Ledger
// elsewhere). Selection STATE (SOFTWARE_DEVICE) lives here as the single
// mutable the flows set — one variable, one switch.

import { ethers, HDNodeWallet, Mnemonic } from "ethers";
// // @ledgerhq dependency removed (npm audit: it was the sole carrier of every advisory; the ledger lane rests and never bundled it). Re-add on lane resurrection.
// import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
// import * as EthAppModule from "@ledgerhq/hw-app-eth";
import { obslog } from "../core/obs.js";

// const EthApp = EthAppModule.default;

// ---- software body (set at unlock / recovery-phrase continue) ------------
export let SOFTWARE_DEVICE = null; // the one mutable switch

// THE SHARED UNLOCK (-accepted, built): module state
// is per-context — the setup tab's unlock was invisible to the confirm
// window, whose only reachable device was the Ledger (the current signer-mismatch
// refusal at CoW Swap, twice witnessed). The unlock now rides session
// storage: every page that needs the software device loads it from here.
// KEY NAMES ARE REGISTRY-SOURCED (the SK registry, config.js): literals
// banned at call sites — devices.js re-exports the pair so every writer
// spells them from one place.
export const SOFTWARE_SESSION_KEYS = ["softwareUnlocked", "softwareMnemonic"];

export function setSoftwareDevice(mnemonic) {
  SOFTWARE_DEVICE = softwareDeviceFromMnemonic(mnemonic);
  // Storage is the one place every page sees — write the shared truth.
  // Fire-and-forget is wrong here: the confirm window may read seconds
  // later; keep the promise chain observed and log failure loudly.
  chrome.storage.session.set({ softwareUnlocked: true, softwareMnemonic: mnemonic })
    .catch((e) => obslog("popup", "softwareUnlockPersistFail", String(e?.message || e)));
  // The gold lock comes off: the icon reverts to
  // the plain set from wherever the unlock happens — notify window, setup
  // funnel, unlock prompt — one mechanism, no per-site icons.
  clearLockBadge();
}

// ---- THE NO-LOCK WALLET
// anymore") ---------------------------------------------------------------
// The software secret persists as PLAINTEXT in chrome.storage.local under
// one key. The trusted set is Chrome's profile on this machine (named and
// accepted: test software, local profile). ensureSoftwareMnemonic
// provisions once on first demand and returns the same words every session
// after — the funder is the same key every session, no passphrase asked.
export const SOFTWARE_LOCAL_SECRET = "softwareMnemonicLocal";
export async function ensureSoftwareMnemonic() {
  try {
    const { [SOFTWARE_LOCAL_SECRET]: saved } = await chrome.storage.local.get(SOFTWARE_LOCAL_SECRET);
    if (saved) return saved;
  } catch (e) {
    obslog("devices", "softwareLocalSecretReadFail", String(e?.message || e));
  }
  const mnemonic = ethers.Wallet.createRandom().mnemonic.phrase;
  try {
    await chrome.storage.local.set({ [SOFTWARE_LOCAL_SECRET]: mnemonic });
    obslog("devices", "softwareLocalSecretProvisioned", {});
  } catch (e) {
    obslog("devices", "softwareLocalSecretWriteFail", String(e?.message || e));
  }
  return mnemonic;
}

export async function clearSoftwareDevice() {
  SOFTWARE_DEVICE = null;
  // The gold lock returns: a disconnect is a relock this lifetime.
  setLockBadge();
  try { await chrome.storage.session.remove(SOFTWARE_SESSION_KEYS); }
  catch (e) { obslog("popup", "softwareUnlockClearFail", String(e?.message || e)); }
}

// THE LOCK ICON IS RETIRED
// now"): the action icon is the normal set, always. The two functions stay
// as named no-op/restore shims because background.js and the device paths
// still call them — setLockBadge no longer swaps anything (the locked PNGs
// are deleted from the public tree); clearLockBadge still asserts the
// plain icon so nothing stale can linger.
export async function setLockBadge() { /* retired: no locks, no locked icon */ }
export async function clearLockBadge() {
  try {
    await chrome.action.setIcon({ path: { 16: "/icons/icon16.png", 32: "/icons/icon32.png", 48: "/icons/icon48.png", 128: "/icons/icon128.png" } });
  } catch (e) { obslog("popup", "lockBadgeClearFail", String(e?.message || e)); }
}

export function hasSoftwareDevice() {
  return !!SOFTWARE_DEVICE;
}

// THE NO-LOCK SOFTWARE DEVICE: the secret lives
// plaintext in local storage (softwareMnemonicLocal) — the one truth every
// context can read. A page that never saw setSoftwareDevice (the confirm
// window, the worker) gets the software device from here instead of falling
// through to the Ledger. Returns null when no software wallet exists.
export async function softwareDeviceFromLocal() {
  try {
    const { [SOFTWARE_LOCAL_SECRET]: mnemonic } = await chrome.storage.local.get(SOFTWARE_LOCAL_SECRET);
    if (mnemonic) return softwareDeviceFromMnemonic(mnemonic);
  } catch (e) {
    obslog("popup", "softwareLocalReadFail", String(e?.message || e));
  }
  return null;
}

// The cross-context restore: the confirm window (or any page) calls this
// before resolving its device. Returns true when the shared unlock existed
// and has been seeded into THIS context's module state.
export async function ensureSoftwareDeviceFromSession() {
  if (SOFTWARE_DEVICE) return true;
  try {
    const { softwareUnlocked, softwareMnemonic } = await chrome.storage.session.get(SOFTWARE_SESSION_KEYS);
    if (softwareUnlocked && softwareMnemonic) {
      SOFTWARE_DEVICE = softwareDeviceFromMnemonic(softwareMnemonic);
      return true;
    }
  } catch (e) {
    obslog("popup", "softwareUnlockRestoreFail", String(e?.message || e));
  }
  return false;
}

function softwareDeviceFromMnemonic(mnemonic) {
  const root = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(mnemonic).computeSeed());
  return {
    getAddress: async (path) => root.derivePath(path).address,
    signTransaction: async (path, rawHexNoPrefix) => {
      // EIP-155 digest of the ALREADY-serialized unsigned tx, exactly the
      // Ledger contract (mock-device.js's proven shape).
      // SMOKE-FIX (smoke_screens S5b caught it): HDNodeWallet has
      // no.sign in ethers v6 — the signing primitive is SigningKey over
      // the derived key's privateKey. Digest = keccak(unsignedSerialized),
      // which is what the tx-pipeline reconstructed on its side.
      const signingKey = new ethers.SigningKey(root.derivePath(path).privateKey);
      const digest = ethers.keccak256("0x" + rawHexNoPrefix);
      const sig = signingKey.sign(digest);
      return { r: sig.r.slice(2), s: sig.s.slice(2), v: sig.v };
    },
    signPersonalMessage: async (path, messageHex) => {
      // EIP-191 over the DECODED BYTES, Ledger-parity: the app's
      // signPersonalMessage decodes the hex and signs raw bytes. Smoke net
      // find (S5d): ethers treats the STRING "0x68…" as ASCII text
      // — signing the string instead of the bytes produces a signature
      // over the wrong preimage (dapps verify against the bytes).
      const bytes = ethers.getBytes("0x" + messageHex.replace(/^0x/, ""));
      const sig = await root.derivePath(path).signMessage(bytes);
      const sv = ethers.Signature.from(sig);
      return { r: sv.r.slice(2), s: sv.s.slice(2), v: sv.v };
    },
    // serial_signPersonal: sign a RAW 32-byte digest (already the
    // serialDigestJS output — NO EIP-191 prefix, no personal-message
    // framing). This is the op Ledger firmware cannot perform; the software
    // SigningKey can. Returns the contract's `bytes` shape (65-byte
    // r||s||v with the EIP-155-style v the ecrecover expects).
    signSerialDigest: async (path, digest) => {
      const signingKey = new ethers.SigningKey(root.derivePath(path).privateKey);
      const sig = signingKey.sign(digest);
      const sigBytes = ethers.getBytes(sig.serialized); // r||s||v, 65 bytes
      return "0x" + Array.from(sigBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    },
  };
}

// ---- mode-dependent default (mock on localnet, Ledger elsewhere) ---------
// OFFSCREEN-ROUTED LEDGER BODY (the claim-farce fix):
// the confirm window used to open its OWN TransportWebUSB ("the window
// signs" pattern). Tonight that broke: the SW's crown probes spin up the
// offscreen document, WHICH HOLDS THE INTERFACE CLAIM, and a window's
// direct claim then fails with "Unable to claim interface" — one USB
// interface, one claimant. The cure: every GUI-page device call rides the
// offscreen arbiter via runtime messaging (device:*), same as the SW.
// The window keeps the gesture-driven UX; the CLAIM lives in one place.
const LEDGER_BODY = {
  // NAMED ROOM, NOT A BROADCAST (the 4200-race fix): page-sent
  // device:* kinds raced the SW's dispatcher and lost. Ride the SW's
  // pageDeviceCall room instead — the SW forwards over its proven offscreen
  // hop, single claimant (offscreen), single router (SW), no rival ears.
  getAddress: async (path) => {
    const r = await chrome.runtime.sendMessage({ kind: "pageDeviceCall", op: "getAddress", path });
    if (!r?.ok) throw new Error(r?.error || "device getAddress failed");
    return r.address;
  },
  signTransaction: async (path, rawHexNoPrefix) => {
    const r = await chrome.runtime.sendMessage({ kind: "pageDeviceCall", op: "signTransaction", path, rawHexNoPrefix });
    if (!r?.ok) throw new Error(r?.error || "device signTransaction failed");
    return r.sig;
  },
  signPersonalMessage: async (path, messageHex) => {
    const r = await chrome.runtime.sendMessage({ kind: "pageDeviceCall", op: "signPersonalMessage", path, messageHex });
    if (!r?.ok) throw new Error(r?.error || "device signPersonalMessage failed");
    return r.sig;
  },
};

// THE LEDGER LANE NAMES THE LEDGER
// conflict that broke the ledger provenance gate): effectiveDevice is the
// SOFTWARE-PREFERRING seat — while a software secret sits in local storage
// (the no-lock softwareMnemonicLocal) the "locked" software wallet is still
// the effective device, so the ledger lane asking effectiveDevice got the
// SOFTWARE key's address for the ledger's path and refused to mine. The
// ledger lane must say which device it means: this named body is the Ledger
// and nothing else (same offscreen-routed pageDeviceCall room).
export const ledgerDevice = LEDGER_BODY;

// Decide the effective device for the GUI PAGES: unlocked software wallet
// wins, else the real Ledger. NO MOCK BRANCH$1
// mock devices are for integration/smoke scripts (they construct their own
// via makeMockDevice — e.g. harness.js) and must never be silently selected
// by a plugin page while a human is walking the GUI.
// ASYNC (companion): resolves the shared session unlock first — a
// page that never saw the setup tab's setSoftwareDevice still finds the
// software device here. Every existing caller site becomes `await`.
export async function effectiveDevice(chainId) {
  await ensureSoftwareDeviceFromSession();
  if (!SOFTWARE_DEVICE) {
    // The no-lock wallet: the secret lives in local storage; any context
    // (the confirm window never saw setSoftwareDevice) finds it here.
    SOFTWARE_DEVICE = await softwareDeviceFromLocal();
  }
  if (SOFTWARE_DEVICE) return SOFTWARE_DEVICE;
  return LEDGER_BODY;
}

// Ledger presence, popup-side: navigator.usb is
// available in extension pages; getDevices without requestDevice needs
// no gesture and reflects standing grants. The GUI never selects a mock —
// presence reads false there by design.
export async function ledgerPresent() {
  try {
    const devices = await navigator.usb.getDevices();
    return devices.some((d) => d.vendorId === 0x2c97); // Ledger vendor id
  } catch (e) {
    return false;
  }
}

// LEDGER-STICKINESS GUARD: if a Ledger was active
// when genesis began (ledgerAtStart true), it must stay active until the
// walletDeployed page is reached. Each transition of the genesis chain is wrapped in
// this guard: if the grant has vanished (ledgerPresent false — the device
// was unplugged or the permission revoked), the flow is sent back to the
// warning page instead of advancing with a dead device.
// Exported so the screens net can pin it (the net manufactures the loss: it
// stubs navigator.usb.getDevices — jsdom has no WebUSB).
export function genesisLedgerGuard(ledgerAtStart, onLost) {
  return (next) => async (o) => {
    if (ledgerAtStart && !(await ledgerPresent())) {
      obslog("devices", "genesisLedgerLost", { });
      onLost();
      return;
    }
    return next(o);
  };
}

// Disconnect ends the session the seat rests on. With a keystore the seat is
// the software unlock (clearSoftwareDevice is enough; the gate then shows
// the unlock prompt). Without one, the seat IS the Ledger grant — a bare
// bootGate would re-seat on the same grant (live-fire find).
// So: when no keystore backs the session, revoke the Ledger grants with
// WebUSB device.forget (needs a user gesture; the click is one).
// Returns the count of grants forgotten. Never throws.
export async function revokeLedgerGrants() {
  let n = 0;
  try {
    const devices = await navigator.usb.getDevices();
    for (const d of devices) {
      if (d.vendorId === 0x2c97 && typeof d.forget === "function") {
        await d.forget();
        n += 1;
      }
    }
  } catch (e) {
    // no USB / no devices: nothing to revoke
  }
  return n;
}
