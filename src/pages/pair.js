// Pairing window: first-run WebUSB pairing in the extension's own
// origin. The extension's WebUSB grant store is separate from every other
// origin (ceremony pages never seeded it); requestDevice can only run inside
// a real user gesture in a real window - so this page IS the gesture
// context, by design. One click, one chooser, grant stored forever.
//
//  connect-gate: on load, this page asks Chrome directly (via
// navigator.usb.getDevices) whether the extension origin already holds a
// Ledger grant. Paired -> reports "paired" immediately and the worker closes
// the tab; unpaired -> shows the one honest button. No stored pairing flag
// anywhere; Chrome's own grant store is the only authority.
//
//  face-lift: modern card page, one
// big friendly button ("Connect your Ledger"), named states (busy spinner /
// ok / err). The WebUSB logic beneath is UNCHANGED — same grant model, same
// report messages, same worker contract.
//
// SETUP-INTENT REPORT (, canon): when opened
// with ?intent=setup, this page is the LEDGER CONNECT step of the setup
// funnel — pair (or verify a held grant), report "pair-ready" to the
// extension, and the setup tab proceeds to the walletOf gate. The page
// closes itself only when the setup intent is consumed.
//
// PROMOTED: THIS FILE IS
// THE PROJECT'S REFERENCE ROUTER. Its shape — boot-derived truth, one-time
// mode decision, flat narrative flow, one shared witness — is the UI rule
// the other surfaces adopt (the product doc). Here the shape lives in miniature,
// one page, one job; the route table being built on `router_revolution`
// generalizes it. Changes to this file are shape changes: keep it thin,
// keep it readable top-to-bottom, never let a second page accrete here.
//
// PHASE 1 (the route-table refactor): the patterns this file pioneered
// are extracted to pagekit.js (setPageState, bootDerive) and obs.js (the
// witness). This file now IMPORTS its own ideas — the pattern speaks once,
// here and everywhere. Target achieved: thinner than the promotion-day
// body, same behavior, same receipts.
// // @ledgerhq dependency removed (npm audit: it was the sole carrier of every advisory; the ledger lane rests and never bundled it). Re-add on lane resurrection.
// import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
import { obslog, setPageState, bootDerive } from "../router/pagekit.js";

const $ = (id) => document.getElementById(id);
const LEDGER_VID = 0x2c97;

function report(kind, extra) {
  const msg = { kind, ...(extra || {}) };
  obslog("pair", "report", msg);
  try { chrome.runtime.sendMessage(msg); } catch (e) { /* worker gone; ignore */ }
}

// Runtime derivation of pairing state: does this origin hold a grant for a
// Ledger? getDevices needs no gesture and no chooser - it is Chrome's own
// answer, not a cached claim about it.
async function grantExists() {
  const devices = await navigator.usb.getDevices();
  await obslog("pair", "getDevices", { count: devices.length, vids: devices.map(d => d.vendorId) });
  return devices.some((d) => d.vendorId === LEDGER_VID);
}

// SETUP INTENT (grantless Ledger branch): ?intent=setup turns this page into
// the funnel's ledgerConnect step. On a successful pairing, report
// readiness and close — the setup tab owns the walletOf gate.
const SETUP_INTENT = new URLSearchParams(location.search).get("intent") === "setup";

async function reportSetupReady() {
  await obslog("pair", "setup.ready", {});
  try { chrome.runtime.sendMessage({ kind: "pair-ready" }); } catch (e) { /* setup tab gone */ }
  if (SETUP_INTENT) window.close();
}

async function pair() {
  const btn = $("pair");
  btn.disabled = true;
  btn.textContent = "Waiting for Chrome's chooser…";
  setPageState("state", "busy", "Choose your Ledger in Chrome's dialog.", true);
  $("steps").classList.add("hide");
  await obslog("pair", "pair.click", "gesture received, calling TransportWebUSB.request()");
  const t0 = performance.now();
  try {
    // const t = await TransportWebUSB.request();
    await obslog("pair", "pair.granted", { afterMs: Math.round(performance.now() - t0), vendorId: t.device?.vendorId, productId: t.device?.productId });
    await t.close();
    setPageState("state", "ok", "✓ Paired. This wallet may now reach your Ledger silently.");
    btn.textContent = "Paired — you can close this window";
    report("pair-done-global", { paired: true });
    if (SETUP_INTENT) { await reportSetupReady(); return; }
  } catch (e) {
    const m = String(e?.message || e);
    await obslog("pair", "pair.failed", { afterMs: Math.round(performance.now() - t0), name: e?.name, message: m });
    // Honest names for the two common endings:
    const friendly = /No device selected/i.test(m)
      ? "No device was chosen — if your Ledger didn't appear in the chooser, replug it or try another USB port, then retry."
      : "Pairing failed: " + m;
    setPageState("state", "err", friendly);
    btn.textContent = "Retry";
    btn.disabled = false;
    $("steps").classList.remove("hide");
    report("pair-done-global", { paired: false, error: m });
  }
}

$("pair").onclick = pair;

// On load: derive pairing state from Chrome. NOTE (live-fire): the
// auto-report of paired=true on load CLOSED the tab before the user ever saw
// it (the "flash"): a grant can exist in the profile while the device path
// is still unproven, and the worker's close-on-paired landed instantly. The
// grant state is DISPLAY-ONLY now; the button is the only path that reports
// anything. The worker closes the tab only after a real pairing gesture.
bootDerive("pair", async () => {
  const held = await grantExists();
  if (held) {
    // Grant present: say so, keep the page open, offer the proof button.
    setPageState("state", "ok", "✓ A Ledger grant is already held by this browser.");
    $("pair").textContent = "Verify connection";
    $("hint").textContent = "Click to open the device and verify it answers — the honest test of readiness.";
  } else {
    setPageState("state", "busy", "Ready when you are.", false);
  }
});
