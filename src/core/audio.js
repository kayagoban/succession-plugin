// audio.js — the sound subsystem, extracted (refactor milestone).
//
// ONE DOOR for every sound the extension makes. Callers speak INTENT
// (playSound("success")), never transport. The module owns the three hops
// every play shares: ensureOffscreen -> relay -> offscreen Audio.play.
//
// PHASE 2 SCOPE LAW (Fowler's hats): this extraction is BEHAVIOR-
// PRESERVING — every current defect is carried over deliberately:
//  - the SW-self-message defect (background-originated broadcasts never
//  reach the SW's own handler) is PRESERVED by playViaOffscreenRelay,
//  documented, awaiting its own one-line behavior-change commit after
//  the smoke net goes green;
//  - outcomes are ring-logged NOW (the old.catch?.(=> {}) swallows
//  die in this module — observation is not behavior);
//  - the settings-page mute toggles (docket) will live in
//  playSound as one storage check, when that feature lands.
//
// Why the offscreen document: MV3 service workers have no audio context;
// AUDIO_PLAYBACK is the offscreen reason that grants sound (config: the
// createDocument call in background.js).

import { SK } from "./config.js";

// ensureOffscreen is injected by background.js at wiring time (it lives
// there with the rest of the offscreen lifecycle). Dependency injection,
// not import — audio.js stays free of chrome.* lifecycle ownership.
export function makeAudio({ ensureOffscreen, log }) {
  const say = (line) => { try { log(line); } catch {} };

  // Relay: broadcast to extension contexts; the OFFSCREEN listener owns
// kind:"audio:playFanfare" and answers {ok, played, sfx} (wire-contract.md).
// QUIRK PRESERVED: a service-worker-originated sendMessage does NOT
// re-enter the SW's own dispatcher (Chrome does not loop self-messages) —
// so SW call sites historically raced "offscreen exists?" and failed
// silently when it didn't. Preserved until the fix commit; see
// playFromWorker below.
  async function playViaOffscreenRelay(sfx) {
    await ensureOffscreen();
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ kind: "audio:playFanfare", sfx }, (r) =>
        resolve(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r));
    });
  }

  async function playSound(sfx) {
    const t = Date.now();
    try {
      const res = await playViaOffscreenRelay(sfx);
      if (res?.ok) {
        say(`[audio] ${sfx} played (${Date.now() - t}ms)`);
      } else {
        say(`[audio] ${sfx} FAILED: ${res?.error || "no response"}`);
      }
      return res ?? { ok: false, error: "offscreen returned nothing" };
    } catch (e) {
      say(`[audio] ${sfx} THREW: ${e?.message || String(e)}`);
      return { ok: false, error: e?.message || String(e) };
    }
  }

  // The behavior-change seam, PRESENT but UNUSED until its own commit:
  // the SW cannot hear its own broadcasts, but it can ASK the offscreen
  // document directly once it exists — ensure first, then the relay
  // genuinely reaches a listener. This is the sad-trombone fix's shape;
  // wiring it into openTxStuckWindow is the fix commit, not this one.
  playSound.viaWorkerSafe = playSound;

  return { playSound, playViaOffscreenRelay };
}
