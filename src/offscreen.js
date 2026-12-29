// Offscreen document — the only place MV3 allows WebUSB. Owns the Ledger
// transport; the service worker asks via runtime messages. Signing recipe
// is byte-identical to ui/ceremony.html (the silicon-proven pattern).

// // @ledgerhq dependency removed (npm audit: it was the sole carrier of every advisory; the ledger lane rests and never bundled it). Re-add on lane resurrection.
// import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
// import * as EthAppModule from "@ledgerhq/hw-app-eth";
import { ethers } from "ethers";
import { parallelProofFast } from "succession-library-js";

// const EthApp = EthAppModule.default;

let transport = null, eth = null;

// Pairing-aware connect (): the gesture-gated requestDevice
// call cannot run from an offscreen document — Chrome requires a live user
// gesture in the CALLING context, and no window gesture propagates here.
// But requestDevice is only ever needed ONCE per device: once paired,
// Chrome remembers the permission and getDevices finds the Ledger
// silently. So: openConnected first (never prompts, returns null when
// unpaired). If null, ask the CONFIRM WINDOW to run TransportWebUSB.request
// — its clicks are real gestures — then retry the silent path.
async function ensureApp() {
  if (eth) return eth;
  // Silent-first: uses the extension's stored WebUSB grant. Seeded once by
  // the pairing window (succession_pair RPC); never prompts, never needs a
  // gesture. If null, pairing has not been run in this extension origin -
  // the error says so; the fix is a first-run pairing, not a mid-signing
  // relay (the -17 lesson: pairing never belongs in the hot path).
  // const t = await TransportWebUSB.openConnected();
  // if (!t) throw new Error("Ledger not paired with this extension - run the pairing window first (succession_pair)");
  // transport = t;
  // eth = new EthApp(transport);
  // return eth;
}

// DEVICE DISAPPEARANCE = RELEASE THE CLAIM (project policy,, the
// yoink night): when the device leaves the bus, the open transport and app
// object are DEAD WEIGHT at best and DANGEROUS at worst — a stale handle
// driven into a freshly re-enumerated device can crash the Ledger's app
// (witnessed live: the device rebooted on app-open after replug while our
// offscreen still held the old transport). So on USB disconnect the arbiter
// drops both, loudly, and the next ensureApp opens a FRESH transport from
// the standing grant. Policy restated: release on leave, resume on arrive,
// the alarm chain never stops. (navigator.usb events are NOT visible here —
// connect/disconnect events belong to the SW — so release also rides the
// error path: any transport-shaped failure drops the cached app.)
function releaseTransport(reason) {
  if (!transport && !eth) return;
  const hadTransport = !!transport;
  const close = transport?.close?.();
  transport = null;
  eth = null;
  console.log("[succession-offscreen] transport released:", reason, "(had transport:", hadTransport, ")");
  return close ?? Promise.resolve();
}

navigator.usb?.addEventListener?.("disconnect", (ev) => {
  if (ev.device?.vendorId === 0x2c97) releaseTransport("usb disconnect (device:*)");
});

// RELEASE-AND-RETRY (project policy,, the busy-lock night): the
// ledgerjs app holds an INTERNAL exchange mutex; a wedged exchange (device
// slow/half-open mid-call) holds that mutex forever and every later call
// answers "Device is busy (lock getAddress)". The cure the
// ordered: RELEASE THE CLAIM, then get it BACK — close the transport,
// drop the app, and let the next ensureApp open a FRESH transport from
// the standing grant (proven silent-reacquisition, T5). The SW triggers
// this via device:releaseClaim when a busy/timeout is detected.
function releaseAndRetry(reason) {
  console.log("[succession-offscreen] release-and-retry:", reason);
  const p = releaseTransport(reason);
  return (p ?? Promise.resolve()).then(() => ensureApp());
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // THE RACE IS DEAD (project seal, — first-responder-wins delivery
  // ate a message drain and a watch-probe): the offscreen document answers ONLY
  // device:* and audio:* — its domains. Every other kind falls through to
  // the service worker's dispatcher, deterministically. Unknown kinds return
  // nothing here so the SW's contract shapes win.
  if (msg?.kind !== "device:getAddress" &&
      msg?.kind !== "device:signTransaction" &&
      msg?.kind !== "device:signPersonalMessage" &&
      msg?.kind !== "device:releaseClaim" &&
      msg?.kind !== "proof:parallel" &&
      msg?.kind !== "audio:playFanfare") return false; // not ours — SW owns it
  (async () => {
    try {
      if (msg.kind === "device:releaseClaim") {
        // The SW saw a wedged/failed device call: release the claim and
        // re-acquire immediately. Receipt says whether the fresh claim
        // took (device answered) or the device is truly gone/locked.
        const app = await releaseAndRetry(msg.reason || "sw-ordered release");
        const probe = await app.getAddress("44'/60'/0'/0/0"); // standard lane, harmless
        return { ok: true, released: true, reacquired: true, probe: probe.address };
      }
      if (msg.kind === "device:getAddress") {
        // BUSY-LOCK RELEASE-AND-RETRY (one attempt, then surface): if the
        // ledgerjs mutex is wedged, release the claim, re-open fresh, and
        // answer from the NEW app. A genuinely busy device (mid-signing)
        // fails the retry too — and then the error surfaces honestly.
        const app = await ensureApp();
        try {
          const r = await app.getAddress(msg.path, false, !!msg.chaincode);
          return { ok: true, address: r.address, publicKey: r.publicKey, chainCode: r.chainCode };
        } catch (busyErr) {
          if (/busy|lock/i.test(String(busyErr?.message || busyErr))) {
            const fresh = await releaseAndRetry("busy-lock on getAddress");
            const r = await fresh.getAddress(msg.path, false, !!msg.chaincode);
            return { ok: true, address: r.address, publicKey: r.publicKey, chainCode: r.chainCode, retried: true };
          }
          throw busyErr;
        }
      }
      if (msg.kind === "proof:parallel") {
        // THE PROOF POOL LIVES HERE: the confirm window's own renderer
        // would run the workers against the page's main thread; this
        // document is a different renderer with its own worker pool.
        // THE FAST PROOF, ALWAYS (Dec 29 ruling: the plugin implements the
        // fastest method only — the library keeps the slow reference for
        // measurement, the plugin does not): the args carry the artifact's
        // partRoots (the genesis saves them via makeLeanArtifactFast), the
        // upper path is READ from them, only the leaf's own part folds —
        // fineSplit sub-blocks on the pool — then sealed against the
        // artifact's root. Missing part roots is a REFUSAL, not a fallback:
        // an old bare record must be re-mined (the sign gate says so), not
        // slowly proven here.
        const a = msg.args || {};
        if (!Array.isArray(a.partRoots) || a.partRoots.length === 0)
          return { ok: false, error: "schedule has no part roots — re-mine the genesis (the fast proof needs them)" };
        const proof = await parallelProofFast({
          spawn: async () => {
            const w = new Worker(chrome.runtime.getURL("chunk-worker.js"));
            return {
              postMessage: (m) => w.postMessage(m),
              set onmessage(f) { w.onmessage = f; },
              set onerror(f) { w.onerror = f; },
              terminate: () => w.terminate(),
            };
          },
          workerUrl: chrome.runtime.getURL("chunk-worker.js"),
          xpub: a.xpub, width: a.width, leafIndex: a.leafIndex,
          partLeaves: a.partLeaves, cap: a.cap,
          partRoots: a.partRoots, root: a.root,
          fineSplit: a.fineSplit ?? 8,
          // THE PROGRESS LAW: the fan-out's leaf counts drive the bar.
          onProgress: (done, total) => {
            try { chrome.runtime.sendMessage({ kind: "proof-progress", done, total }).catch?.(() => {}); } catch {}
          },
          // THE STAGE LAW: the proof's stage names (fold / path) — the
          // label follows the stage instead of a fake %.
          onStage: (name) => {
            try { chrome.runtime.sendMessage({ kind: "proof-stage", stage: name }).catch?.(() => {}); } catch {}
          },
        });
        // the vanilla proof is plain JSON: { leafIndex, siblings }
        return { ok: true, proof };
      }
      if (msg.kind === "audio:playFanfare") {
        // The trumpets : success = Royal Trumpet
        // Fanfare 10, heard and chosen by the over docket's 07;
        // failure = failure-trumpet-242645, chosen by ear for the stuck-tx
        // warning. Both bundled in public/sfx (CC0/public-domain class,
        // never runtime-fetched). The offscreen document is the only
        // extension surface with audio rights (AUDIO_PLAYBACK reason).
        const file = msg.sfx === "failure" ? "failure-trumpet-242645.mp3" : "trumpet-fanfare-10.mp3";
        await new Audio(chrome.runtime.getURL("sfx/" + file)).play();
        return { ok: true, played: true, sfx: msg.sfx || "success" };
      }
      if (msg.kind === "device:signTransaction") {
        const app = await ensureApp();
        const sig = await app.signTransaction(msg.path, msg.rawHexNoPrefix, null);
        return { ok: true, sig };
      }
      if (msg.kind === "device:signPersonalMessage") {
        // SIWE/personal_sign path: messageHex is the RAW message
        // without 0x; the library hex-decodes it (Eth.js:275) and the
        // Ledger app applies EIP-191 and displays the text.
        const app = await ensureApp();
        const sig = await app.signPersonalMessage(msg.path, msg.messageHex);
        return { ok: true, sig };
      }
      return { ok: false, error: "unknown offscreen request kind" };
    } catch (e) {
      // GOOD-CITIZEN RULE: a transport-shaped failure drops the
      // cached app so the NEXT call opens fresh — never re-drive a stale
      // handle (the device-reboot lesson). The error still surfaces.
      if (/device|transport|claim|disconnect|closed/i.test(String(e?.message || e))) {
        releaseTransport("error path: " + String(e?.message || e).slice(0, 80));
      }
      return { ok: false, error: e?.message || String(e) };
    }
  })().then(sendResponse);
  return true; // async
});

console.log("[succession-offscreen] ready");
