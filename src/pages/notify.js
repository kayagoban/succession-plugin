// notify.js — the notification window: the dapp-initiated AUTH surface
// . The wallet's password opens the WALLET, not
// each spend; a dapp interaction (eth_requestAccounts on a locked software
// wallet) is the moment the wallet transitions closed -> open, so THAT is
// where the password belongs. The SW opens this window while its connect
// request waits; this page collects the passphrase, unlocks (the shared
// session truth — devices.js), and reports; the SW resolves the
// dapp's pending request and closes this window.
//
// One state for now: UNLOCK. The window's life is anchored to the pending
// request — the SW closes it on resolve/reject/supersede (notifyClose).
//
// STATE MACHINE (flat, pair.js-shaped: boot-derived truth, one decision,
// flat narrative):
//  read ?state from the URL (only "unlock" exists today)
//  unlock: render prompt -> verify via loadMnemonic (the keystore's own
//  validation — a wrong passphrase throws there, we only render it)
//  success: setSoftwareDevice (writes the shared session truth) ->
//  notifyReady(true) -> SW resolves waiters and closes the window.

import { loadMnemonic } from "../crypto/keystore.js";
import { setSoftwareDevice } from "../crypto/devices.js";

const state = new URLSearchParams(location.search).get("state") || "unlock";

const $ = (id) => document.getElementById(id);

function renderUnlock() {
  document.body.innerHTML = `
    <h1>Succession Wallet</h1>
    <div class="note" id="nvIntro">A site is asking to connect. Unlock your wallet to continue.</div>
    <div class="row" style="margin-top:10px;"><span>passphrase</span>
      <input id="nvPp" type="password" autofocus></div>
    <div class="btns">
      <button id="nvCancel" style="flex:1;">Cancel</button>
      <button id="nvGo" style="flex:1;">Unlock</button>
    </div>
    <div id="nvErr" class="warnbox" style="display:none;"></div>`;
  const err = (m) => { const e = $("nvErr"); e.style.display = "block"; e.textContent = m; };
  const submit = async () => {
    const pp = $("nvPp").value;
    if (!pp) return err("Enter your passphrase.");
    $("nvGo").disabled = true;
    $("nvCancel").disabled = true;
    try {
      const mnemonic = await loadMnemonic(pp); // wrong passphrase throws here
      setSoftwareDevice(mnemonic);             // the SHARED session truth (write)
      // Announce before closing — the worker's handler witnesses the line.
      await chrome.runtime.sendMessage({ kind: "notifyReady", ok: true }).catch?.(() => {});
      window.close();
    } catch (e) {
      err("Wrong passphrase — try again.");
      if ($("nvGo")) $("nvGo").disabled = false;
      if ($("nvCancel")) $("nvCancel").disabled = false;
    }
  };
  $("nvGo").onclick = submit;
  $("nvPp").addEventListener("keydown", (ev) => { if (ev.key === "Enter") submit(); });
  $("nvCancel").onclick = async () => {
    await chrome.runtime.sendMessage({ kind: "notifyReady", ok: false }).catch?.(() => {});
    window.close();
  };
}

if (state === "unlock") renderUnlock();
else document.body.textContent = "Unknown state.";
