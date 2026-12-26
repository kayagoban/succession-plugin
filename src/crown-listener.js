// crown-listener.js — the listener for SignerIsSeated (event listener).
//
// The fanfare fires on the event, so the listener ships first —
// it owns the audio context the sound plays through. Its second duty is the blind
// spot it cures: a jam cleared EXTERNALLY (the replacement mined by anyone,
// a stranger's rescue) left the tx-watcher ringing forever, because the
// watcher only ever heard its own button. This module hears the CHAIN.
//
// SHAPE (stolen from the proven integration script,
// script/integration_signer_crowned.py:
//  filter = { address: WALLET, topics: [REGNANT_CROWNED_TOPIC] }
//  sweep eth_getLogs from the last seen block; every hit is one rotation.
//
// MV3 honesty (same law as the tx-watcher): the worker dies after ~30s
// idle, so the poll is a chrome.alarm, not a setInterval. State is a
// session-storage cursor: { lastCrownBlock } — fromBlock = that + 1.
// Worker death loses nothing; the sweep resumes from the cursor.
//
// SINGLE SOURCE OF TRUTH: the topic is keccak-derived at load from the
// signature string — NEVER hand-typed (BOGEYS: the SignerIsSeated topic is
// a REGENERATED value; the integration script's scar was a topic that had
// crossed a mind).
//
// CONSUMERS:
//  - the log mirror (every rotation logged: "[signer-listener] rotation at
//  block N, tx 0x…") — testimony outliving every badge;
//  - the tx-watch: when a watched (possibly stuck) tx turns out to HAVE
//  mined — a cleared-jam blind-spot cure — the watcher is told via
//  storage so it stands down on chain truth, not just its own button.
// The fanfare (SFXMint CC0 Royal Trumpet Fanfare 07, bundled) mounts on
// the same witness line when it ships — one truth, one instrument.

import { keccak256, toUtf8Bytes } from "ethers";
import { getRpc, CHAIN_ID, WALLET } from "./mode.js";
import { JsonRpcProvider } from "ethers";
import { ALARMS, CROWN_POLL_PERIOD_MIN, SK } from "./config.js";

export const REGNANT_CROWNED_SIG = "SignerIsSeated()";
export const REGNANT_CROWNED_TOPIC = keccak256(toUtf8Bytes(REGNANT_CROWNED_SIG));

// Alarm name + poll cadence live in config.js (ALARMS.CROWN,
// CROWN_POLL_PERIOD_MIN) — one source of truth for every alarm.
const CROWN_ALARM = ALARMS.CROWN;
// Re-exported for background.js's alarm dispatcher (the alarm NAME is the
// dispatcher's key; the definition stays in config).
export { CROWN_ALARM };

const STATE_KEYS = [SK.CROWN_CURSOR];

// The event carries no args
// — no discussion of payloads), so the log line is the whole announcement:
// address + topic say "this wallet seated SOMETHING at this block."
export function makeCrownListener({ log, onCoronation }) {
  // LAZY provider: the
  // user's Sepolia URL is a promise-resolved value; the first poll awaits
  // getRpc — one door, every lane.
  let provider = null;
  const providerReady = async () => {
    if (!provider) provider = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
    return provider;
  };
  let running = false;

  async function ensureAlarm() {
    try {
      const existing = await chrome.alarms.get(CROWN_ALARM);
      if (!existing) {
        await chrome.alarms.create(CROWN_ALARM, { periodInMinutes: CROWN_POLL_PERIOD_MIN });
      }
    } catch (e) {
      log(`[signer-listener] alarm ensure failed: ${e?.message || String(e)}`);
    }
  }

  // Sweep from the cursor. No cursor yet -> a one-time bootstrap: cursor set
  // to current head, so the listener announces only rotation AFTER deployment
  // of listening (history is the chain's job; the live listener is ours).
  async function poll() {
    if (running) return; // alarm overlap guard: worker wakes can bunch
    running = true;
    try {
      const { [SK.CROWN_CURSOR]: crownCursor } = await chrome.storage.session.get(STATE_KEYS);
      const head = await (await providerReady()).getBlockNumber();
      let fromBlock = crownCursor;
      if (fromBlock == null) {
        await chrome.storage.session.set({ [SK.CROWN_CURSOR]: head });
        log(`[signer-listener] listener bootstrapped at head ${head} — hearing from the next block`);
        return;
      }
      if (fromBlock >= head) return; // nothing new; next alarm will look
      const logs = await (await providerReady()).send("eth_getLogs", [{
        fromBlock: "0x" + (fromBlock + 1).toString(16),
        toBlock: "0x" + head.toString(16),
        address: WALLET,
        topics: [REGNANT_CROWNED_TOPIC],
      }]);
      if (logs.length) {
        for (const lg of logs) {
          const txHash = lg.transactionHash;
          log(`[signer-listener] rotation logged: block ${parseInt(lg.blockNumber, 16)}, tx ${txHash}`);
          // Tell the tx-watch: if this rotation is our watched tx, it
          // MINED — stand down the UNMINED alarm on chain truth.
          // matched is computed BEFORE the cross-check clears state: the
          // hook needs the fact, not the post-clearance void. matched=true
          // means the watched tx ITSELF carried this rotation (success);
          // false while a watch is armed means the watched tx was
          // superseded — the chain has testified the tx lost its race
          // .
          let matched = false;
          try {
            const { watchingTx } = await chrome.storage.session.get(["watchingTx"]);
            matched = !!(watchingTx && watchingTx.toLowerCase() === txHash.toLowerCase());
            if (matched) {
              log(`[signer-listener] watched tx ${txHash} carried the rotation — clearing tx-watch`);
              await chrome.storage.session.remove(["watchingTx", "watchingSince"]);
              await chrome.alarms.clear("tx-watch").catch?.(() => {});
              await chrome.action.setBadgeText({ text: "" }).catch?.(() => {});
            }
          } catch (e) {
            log(`[signer-listener] tx-watch cross-check failed (non-fatal): ${e?.message || String(e)}`);
          }
          if (onCoronation) {
            try { await onCoronation({ blockNumber: parseInt(lg.blockNumber, 16), txHash, matched }); }
            catch (e) { log(`[signer-listener] fanfare hook raised (isolated): ${e?.message || String(e)}`); }
          }
        }
      }
      await chrome.storage.session.set({ [SK.CROWN_CURSOR]: head });
    } catch (e) {
      log(`[signer-listener] poll failed: ${e?.message || String(e)}`); // transient RPC: next alarm retries
    } finally {
      running = false;
    }
  }

  return {
    REGNANT_CROWNED_TOPIC,
    poll,
    ensureAlarm,
  };
}
