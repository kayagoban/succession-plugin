// popup.js — THE CONFIRM WINDOW'S SIGNER (Phase 4b, the route-table refactor,
// ). The boot gate is GONE: balance, unlock, send, and the funnel all
// live at ROUTES on the setup tab (setup.js RENDER table). What remains is
// the one page this file was always uniquely good at: confirm.html —
//
//  confirm.html -> confirmMode: a DECISION SURFACE ONLY (
//  ruling): render the request, collect Sign or Cancel, sign HERE
//  in the window (the gesture anchor —), report, close. The
//  signing pipeline is signPending/signMessagePending; the offscreen
//  document holds the worker's USB transport; the badge carries outcomes.
//
// History note (keep while the twin-page shape stood): a shared
// pendingConfirm slot once made the toolbar popup hijack the confirm
// window's request (a known failure pattern — stuck-SIWE:
// toolbar popup rendered "Sign Message?" instead of the balance). The URL
// check below is the guard. Do not merge the pages' boot logic.
//
// PHASE 4B note: the URL discriminator is no longer load-bearing here —
// popup.html is retired (no default_popup; the icon opens the setup tab).
// Only confirm.html loads this bundle. The check stays as a belt-and-
// suspenders pin: an unexpected pathname logs loudly instead of guessing.

import { ethers, JsonRpcProvider } from "ethers";
import { signPending, signMessagePending, scrapePending, lockPending, setStipendPending } from "../signing/pipelines.js";
import { underfundCheck, serialSignPersonal, serialSignTypedData, makeProofBuilder, VALIDITY_WINDOW_BLOCKS, windowOfJS, MESSAGE_LANE_ROOT, anchorArtifact, makeLeanArtifact, xpubForLane } from "succession-library-js";
// // @ledgerhq dependency removed (npm audit: it was the sole carrier of every advisory; the ledger lane rests and never bundled it). Re-add on lane resurrection.
// import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
import { getRpc, CHAIN_ID, WALLET, FAMILY, REGISTRY } from "../core/mode.js";
import { getCurrentWallet } from "../core/mode.js";
import { effectiveDevice } from "../crypto/devices.js";
import { balanceDataBare, attachWatermark } from "./balance.js";
import { obslog, installErrorTrap } from "../core/obs.js";

installErrorTrap("confirm");

const fmtEth = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";
const $ = (id) => document.getElementById(id);

// confirm-mode session flags (beforeunload's decision inputs)
let abandoning = false;
let signing = false;
// the offscreen pool's progress hook — set by doSerialSign while a sign is
// in flight (the ticks arrive as runtime messages, not through onProgress)
let __proofProgress = null;
// THE STAGE LAW: the proof's stage-name hook (a label, not a %)
let __proofStage = null;
// THE SIGN TIMELINE: set at the Sign click (t0) and stamped at
// each phase transition; summarised into swlog at the end of the sign.
let __signTimeline = null;

// WINDOW SELF-SIZING
// branch): the spawn size is a guess; the rendered DOM is the truth.
// Debounced (a stage log grows line-by-line), clamped (an error dump must
// not own the screen). Every mode calls this — the early-return surfaces
// (serial / serialTyped / scrape) previously never reached the tail's fit.
function fitConfirmWindow() {
  // THE MEASURE IS THE BODY, NOT documentElement: documentElement.scrollHeight
  // is viewport-floored (>= innerHeight) and includes the scrollbar's own
  // footprint — sizing off it made the window grow, show a scrollbar, grow
  // again (the typed surface's visible loop). body.scrollHeight is
  // the content itself.
  const bodyH = Math.ceil(document.body.scrollHeight);
  const w = Math.min(460, Math.max(380, document.documentElement.scrollWidth));
  chrome.windows.getCurrent().then((win) => {
    // chrome.windows.update takes OUTER bounds: innerHeight = win.height - overhead.
    // Add the overhead back so the computed height is the content's, not the
    // viewport's (the old +34 guess left the viewport short by the frame).
    const overhead = Math.max(0, (win.height || 0) - window.innerHeight);
    // the cap is the error-dump guard, not the layout: 760 admits the tall
    // confirm pages while an error dump still can't own the screen.
    const h = Math.min(760, Math.max(200, bodyH + overhead));
    if (win.width !== w || win.height !== h)
      chrome.windows.update(win.id, { width: w, height: h }).catch?.(() => {});
  }).catch?.(() => {});
}
let __fitTimer = null;
function fitSoon() { clearTimeout(__fitTimer); __fitTimer = setTimeout(fitConfirmWindow, 120); }
function armConfirmFit() {
  fitSoon();
  try { new ResizeObserver(fitSoon).observe(document.body); } catch { /* older engines */ }
}

// ========================================================== confirm mode ====

function confirmMode(pc) {
  const isMsg = pc.messageHex != null;
  // THE SERIAL TYPED MODE (typed_data branch): serial_signTypedData's
  // decision surface. Same as the serial mode plus the EIP-712 fields the
  // human is signing (primaryType, types, domain, message). The typed data
  // is untrusted page input — preview only, escaped by textContent.
  if (pc.serialTyped) {
    const td = pc.preview || {};
    const esc = (v) => String(v == null ? "" : v);
    document.body.innerHTML = `
    <h1>Sign Serial Typed Data?</h1>
    <div class="addr" id="bal">${pc.origin ? pc.origin : ""}</div>
    <div class="row"><span>primary type</span><span class="v" id="tdPrimary"></span></div>
    <div class="row"><span>types</span><span class="v" id="tdTypes"></span></div>
    <div class="row"><span>domain</span><span class="v" id="tdDomain"></span></div>
    <div class="row"><span>message</span><span class="v" id="tdMessage"></span></div>
    <div class="row"><span>height</span><span class="v">${esc(pc.height)}</span></div>
    <div class="row"><span>window</span><span class="v" id="winRow">…</span></div>
    <div class="note">The dapp binds this signature to block ${esc(pc.height)}: it proves WHICH WINDOW of your succession speaks, and expires when that window closes (about ${(VALIDITY_WINDOW_BLOCKS * 12)}s after the window opened). The EIP-712 digest above is signed through the serial schedule — same blob, same mortality. No transaction, no gas, no broadcast.</div>
    <div id="bar" style="display:none;margin-top:10px;">
      <div style="font-size:11px;color:#aaa;margin-top:6px;">building the proof</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="barFill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="barLabel" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
      <div style="font-size:11px;color:#aaa;margin-top:8px;">device signature</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="bar2Fill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="bar2Label" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
      <div style="font-size:11px;color:#aaa;margin-top:8px;">assembling the blob</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="bar3Fill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="bar3Label" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
    </div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Serial</button></div>`;
    // textContent everywhere (untrusted page input never becomes markup)
    try {
      $("tdPrimary").textContent = esc(td.primaryType);
      $("tdTypes").textContent = (td.typeLines || []).join(" ; ") || "(types)";
      $("tdDomain").textContent = JSON.stringify(td.domain);
      $("tdMessage").textContent = JSON.stringify(td.message);
    } catch { /* preview only */ }
    attachWatermark();
    { const b = $("bar"); if (b) b.style.display = "block";
      const l1 = $("barLabel"), l2 = $("bar2Label"), l3 = $("bar3Label");
      if (l1) l1.textContent = "waiting…";
      if (l2) l2.textContent = "waiting…";
      if (l3) l3.textContent = "waiting…"; }
    (async () => {
      const el = $("winRow");
      if (!el) return;
      try {
        const storedNow = await getCurrentWallet();
        if (!storedNow) { el.textContent = "? (no wallet of record)"; return; }
        const p = new ethers.JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
        const bh = BigInt(await p.call({ to: storedNow, data: new ethers.Interface([
          "function scheduleOrigin() view returns (uint64)",
        ]).encodeFunctionData("scheduleOrigin", []) }));
        const w = windowOfJS(pc.height, Number(bh), VALIDITY_WINDOW_BLOCKS);
        const h = Number(bh) + w * VALIDITY_WINDOW_BLOCKS; // the window's first block — the leaf path segment
        el.textContent = `${w} (key m/44'/60'/23571113'/0/${h})`;
      } catch (e) {
        el.textContent = "? (chain read failed)";
      }
    })();
    $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });
    $("apr").onclick = async () => {
      __signTimeline = { t0: Date.now(), phases: {} };
      $("apr").disabled = true;
      $("rej").disabled = true;
      let unlocked = true;
      try {
        const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
        unlocked = !!gate?.ok;
      } catch { unlocked = false; }
      if (!unlocked) {
        $("apr").disabled = false; $("rej").disabled = false;
        return;
      }
      $("apr").style.background = "#2ecc71";
      $("apr").style.color = "#fff";
      $("apr").textContent = "\u2713";
      signing = true;
      try { await doSerialSign(pc); } catch (e) {
        finish({ kind: "done", error: e?.message || String(e) });
      }
    };
    armConfirmFit();
    return;
  }
  // THE SERIAL MODE (green light): serial_signPersonal's
  // decision surface. Distinct from isMsg (crown personal_sign): it shows
  // the HEIGHT and the window identity, because those are what the blob
  // binds. The perishability note is the ERC's rule 6 in plain words.
  if (pc.serial) {
    document.body.innerHTML = `
    <h1>Sign Serial Message?</h1>
    <div class="addr" id="bal">${pc.origin ? pc.origin : ""}</div>
    <div class="row"><span>message</span><span class="v">${pc.messagePreview || ""}</span></div>
    <div class="row"><span>height</span><span class="v">${pc.height}</span></div>
    <div class="row"><span>window</span><span class="v" id="winRow">…</span></div>
    <div class="note">The dapp binds this signature to block ${pc.height}: it proves WHICH WINDOW of your succession speaks, and expires when that window closes (about ${(VALIDITY_WINDOW_BLOCKS * 12)}s after the window opened). No transaction, no gas, no broadcast. The wallet screen is the final authority.</div>
    <div id="bar" style="display:none;margin-top:10px;">
      <div style="font-size:11px;color:#aaa;margin-top:6px;">building the proof</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="barFill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="barLabel" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
      <div style="font-size:11px;color:#aaa;margin-top:8px;">device signature</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="bar2Fill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="bar2Label" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
      <div style="font-size:11px;color:#aaa;margin-top:8px;">assembling the blob</div>
      <div style="height:8px;border-radius:4px;background:#222;overflow:hidden;">
        <div id="bar3Fill" style="height:100%;width:0%;background:#6d4aff;transition:width .15s linear;"></div>
      </div>
      <div id="bar3Label" style="font-size:11px;color:#888;margin-top:2px;text-align:center;"></div>
    </div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Serial</button></div>`;
    attachWatermark();
    // the three step bars are visible from the start (a checklist, not a
    // surprise): each says what it is before it fills
    { const b = $("bar"); if (b) b.style.display = "block";
      const l1 = $("barLabel"), l2 = $("bar2Label"), l3 = $("bar3Label");
      if (l1) l1.textContent = "waiting…";
      if (l2) l2.textContent = "waiting…";
      if (l3) l3.textContent = "waiting…"; }
    // Window identity for display (public chain data — safe pre-unlock;
    // the SECRET loading stays post-Sign inside doSerialSign): scheduleOrigin
    // comes from the CONTRACT, not a stored copy.
    (async () => {
      const el = $("winRow");
      if (!el) return;
      try {
        // THE SCOPE FIX (H1, net): this row referenced
        // `stored`, which lives only inside doSerialSign — a ReferenceError
        // swallowed by the catch and painted as the false accusation
        // "? (chain read failed)". The wallet of record is fetched here,
        // same source the sign path uses at its line 316.
        const storedNow = await getCurrentWallet();
        if (!storedNow) { el.textContent = "? (no wallet of record)"; return; }
        const p = new ethers.JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
        const bh = BigInt(await p.call({ to: storedNow, data: new ethers.Interface([
          "function scheduleOrigin() view returns (uint64)",
        ]).encodeFunctionData("scheduleOrigin", []) }));
        const w = windowOfJS(pc.height, Number(bh), VALIDITY_WINDOW_BLOCKS);
        const h = Number(bh) + w * VALIDITY_WINDOW_BLOCKS; // the window's first block — the leaf path segment
        el.textContent = `${w} (key m/44'/60'/23571113'/0/${h})`;
      } catch (e) {
        el.textContent = "? (chain read failed)";
      }
    })();
    $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });
    $("apr").onclick = async () => {
      // THE TIMELINE T0: the SERIAL branch's click is
      // the t0 for the click→signing line items (the earlier edit went into
      // the non-serial handler — three apr.onclick exist; this is the one
      // serial signs take).
      __signTimeline = { t0: Date.now(), phases: {} };
      $("apr").disabled = true;
      $("rej").disabled = true;
      let unlocked = true;
      try {
        const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
        unlocked = !!gate?.ok;
      } catch { unlocked = false; }
      if (!unlocked) {
        $("apr").disabled = false; $("rej").disabled = false;
        return;
      }
      $("apr").style.background = "#2ecc71";
      $("apr").style.color = "#fff";
      $("apr").textContent = "\u2713";
      signing = true;
      try { await doSerialSign(pc); } catch (e) {
        finish({ kind: "done", error: e?.message || String(e) });
      }
    };
    armConfirmFit();
    return;
  }
  // THE LOCK MODE (the lock-wallet design's rotation): hand the wallet to
  // the next key in the committed list.
  if (pc.lock) {
    document.body.innerHTML = `
    <h1>Lock the wallet?</h1>
    <div class="addr" id="bal">${pc.walletBalance ? fmtEth(pc.walletBalance) : "…"}</div>
    <div class="row"><span>current key</span><span class="v">index ${pc.hdPathIndex ?? "?"}</span></div>
    <div class="row"><span>next key</span><span class="v">index ${pc.hdPathIndex != null ? Number(pc.hdPathIndex) + 1 : "?"} — the committed list</span></div>
    <div class="note">Locking hands the wallet to the next key in its committed list, proven against the wallet's transactionRoot. The new key becomes the signer; the stipend follows. After this the old key can no longer spend.</div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Lock</button></div>`;
    attachWatermark();
    // THE PENDING STATE: after Sign Lock is clicked and the tx broadcast, the
    // window stays open showing the tx as PENDING until the worker's tx-watch
    // sees the receipt (or the revert). The worker funnels
    // { kind: "lock-mined", hash, ok } here; the listener below closes it.
    const showLockPending = (hash) => {
      document.body.innerHTML = `
      <h1>Lock submitted</h1>
      <div class="row"><span>status</span><span class="v" id="lockPendState">waiting for the chain…</span></div>
      <div class="row"><span>tx</span><span class="v" id="lockPendHash">${hash}</span></div>
      <div class="note" id="lockPendNote">The lock is in the mempool. This window will close on its own once the transaction is mined.</div>`;
      attachWatermark();
    };
    window.__lockPending = showLockPending;
    window.__onLockMined = (msg) => {
      const el = document.getElementById("lockPendState");
      if (msg.ok === false) {
        if (el) { el.textContent = "reverted"; el.style.color = "#e74c3c"; }
        const note = document.getElementById("lockPendNote");
        if (note) note.textContent = "The lock transaction reverted. The wallet is unchanged.";
        window.__lockMined?.({ kind: "lock-mined", ok: false });
        return;
      }
      if (el) { el.textContent = "mined \u2713"; el.style.color = "#2ecc71"; }
      const note = document.getElementById("lockPendNote");
      if (note) note.textContent = "The wallet has been handed to the next key. Closing…";
      window.__lockMined?.({ kind: "lock-mined", ok: true });
      // the worker already consumed the "done" (it moved on to the tx
      // watch) — this is just our own close; abandoning=true keeps the
      // beforeunload close from reading as a rejection.
      abandoning = true;
      setTimeout(() => window.close(), 900);
    };
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.kind === "lock-mined") window.__onLockMined(msg);
      return false;
    });
    (async () => {
      const myWallet = await getCurrentWallet();
      try { $("bal").textContent = fmtEth(await provider.getBalance(myWallet || WALLET)); }
      catch { $("bal").textContent = "?"; }
    })();
    $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });
    $("apr").onclick = async () => {
      $("apr").disabled = true;
      $("rej").disabled = true;
      let unlocked = true;
      try {
        const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
        unlocked = !!gate?.ok;
      } catch { unlocked = false; }
      if (!unlocked) {
        $("apr").disabled = false; $("rej").disabled = false;
        return;
      }
      $("apr").style.background = "#2ecc71";
      $("apr").style.color = "#fff";
      $("apr").textContent = "\u2713";
      signing = true;
      try {
        await doSign();
      } catch (e) {
        finish({ kind: "done", error: e?.message || String(e) });
      }
    };
    armConfirmFit();
    return;
  }
  // THE SET-STIPEND MODE: change the per-action allowance the contract pays
  // the next signer. Same shape as the lock mode: one signed call from the
  // current signer straight at the wallet.
  if (pc.setStipend) {
    const cur = Number(pc.currentStipend || 0) / 1e18;
    const next = Number(pc.newStipend || 0) / 1e18;
    document.body.innerHTML = `
    <h1>Set the stipend?</h1>
    <div class="addr" id="bal">${pc.walletBalance ? fmtEth(pc.walletBalance) : "…"}</div>
    <div class="row"><span>current stipend</span><span class="v">${cur.toFixed(4)} ETH</span></div>
    <div class="row"><span>new stipend</span><span class="v">${next.toFixed(4)} ETH</span></div>
    <div class="note">The stipend is the per-action allowance the contract pays the next signer so schedule signatures never need ETH of their own. Changing it takes one signed call from the current signer; the new amount takes effect from the next lock.</div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Set Stipend</button></div>`;
    attachWatermark();
    (async () => {
      const myWallet = await getCurrentWallet();
      try { $("bal").textContent = fmtEth(await provider.getBalance(myWallet || WALLET)); }
      catch { $("bal").textContent = "?"; }
    })();
    $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });
    $("apr").onclick = async () => {
      $("apr").disabled = true;
      $("rej").disabled = true;
      let unlocked = true;
      try {
        const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
        unlocked = !!gate?.ok;
      } catch { unlocked = false; }
      if (!unlocked) {
        $("apr").disabled = false; $("rej").disabled = false;
        return;
      }
      $("apr").style.background = "#2ecc71";
      $("apr").style.color = "#fff";
      $("apr").textContent = "\u2713";
      signing = true;
      try {
        await doSign();
      } catch (e) {
        finish({ kind: "done", error: e?.message || String(e) });
      }
    };
    armConfirmFit();
    return;
  }
  // THE SCRAPE MODE
  // shape): one destination row, no value row; the window signs scrape(to)
  // via scrapePending.
  if (pc.scrape) {
    document.body.innerHTML = `
    <h1>Empty this wallet and abandon it?</h1>
    <div class="addr" id="bal">${pc.walletBalance ? fmtEth(pc.walletBalance) : "…"}</div>
    <div class="row"><span>send everything to</span><span class="v">${pc.to || ""}</span></div>
    <div class="note">This is permanent. The wallet's remaining balance (shown above) is sent to the address above, and the wallet is shut down on the registry: after this, the wallet can never spend again, and your current signing key stops being valid for it. Once confirmed, this cannot be undone.</div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Scrape</button></div>`;
    attachWatermark();
    (async () => {
      const myWallet = await getCurrentWallet();
      try { $("bal").textContent = fmtEth(await provider.getBalance(myWallet || WALLET)); }
      catch { $("bal").textContent = "?"; }
    })();
    $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });
    $("apr").onclick = async () => {
      $("apr").disabled = true;
      $("rej").disabled = true;
      let unlocked = true;
      try {
        const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
        unlocked = !!gate?.ok;
      } catch { unlocked = false; }
      if (!unlocked) {
        $("apr").disabled = false; $("rej").disabled = false;
        return;
      }
      $("apr").style.background = "#2ecc71";
      $("apr").style.color = "#fff";
      $("apr").textContent = "\u2713";
      signing = true;
      try {
        await doSign();
      } catch (e) {
        finish({ kind: "done", error: e?.message || String(e) });
      }
    };
    armConfirmFit();
    return;
  }
  document.body.innerHTML = isMsg ? `
    <h1>Sign Message?</h1>
    <div class="addr" id="bal">${pc.origin ? pc.origin : ""}</div>
    <div class="row"><span>message</span><span class="v">${pc.messagePreview || ""}</span></div>
    <div class="note">The dapp asks for a signature (sign-in / personal_sign). No transaction, no gas, no broadcast: your device signs the message with the current crown key. Beware blanket approvals — read what you sign.</div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Message</button></div>` : `
    <h1>Sign Transaction?</h1>
    <div class="addr" id="bal">${pc.walletBalance ? fmtEth(pc.walletBalance) : "…"}</div>
    <div class="row"><span>to</span><span class="v">${pc.to || ""}</span></div>
    <div class="row"><span>value</span><span class="v">${pc.value != null ? fmtEth(pc.value) : "0 ETH"}</span></div>
    <div class="row"><span>from site</span><span class="v">${pc.origin || ""}</span></div>
    <div class="note">Approve here, then the device: one transaction, atomically — the reigning key signs, the crown passes, the stipend follows, and this send executes. This window closes after your choice; the extension icon shows the outcome.</div>
    <div class="btns"><button id="rej">Cancel</button><button id="apr">Sign Transaction</button></div>`;

  // Same watermark on the confirm window.
  attachWatermark();

  (async () => {
    const myWallet = await getCurrentWallet();
    try { $("bal").textContent = fmtEth(await provider.getBalance(myWallet || WALLET)); }
    catch { $("bal").textContent = "?"; }
  })();

  // Underfunding pre-warning: the confirm
  // window is the one moment the human is present with intent; the danger
  // must be named where the rubber-stamp lands. Chain values only.
  if (!isMsg) {
    (async () => {
      const myWallet = await getCurrentWallet();
      try {
        const uf = await underfundCheck(provider, myWallet || WALLET, BigInt(pc.value || "0"));
        if (uf.underfunded) {
          const warn = document.createElement("div");
          warn.className = "row";
          warn.style.cssText = "border:1px solid #d73a49;border-radius:6px;padding:6px 8px;margin-top:6px;background:#2d1216;color:#ffb3ba;font-size:11px;";
          warn.innerHTML = `<span>\u26A0 Your wallet is low on ether</span>
            <div style="grid-column:1/-1;margin-top:4px;">Fund it now to avoid needing to rehabilitate your wallet.</div>
            <div style="grid-column:1/-1;margin-top:4px;">Spends leave the stipend with the next key; a spend larger than the balance minus the stipend <b>will not deliver</b> and the funds stay in the wallet.</div>`;
          document.querySelector(".btns").before(warn);
        }
      } catch (e) {
        obslog("confirm", "underfundPreCheck", String(e?.message || e));
      }
    })();
  }

  armConfirmFit();

// STAGE AT MODULE SCOPE (fix of the send night, — "stage is not
// defined"): doSign is top-level but the stage announcer used to be
// declared inside the confirm-window closure, invisible to it. The moment
// the device-sign path ran, the announcer was out of scope and the whole
// send died with a ReferenceError AFTER the user clicked Approve.
//
// SECOND FIX, same night (steal law): rather than invent a module-scope
// announcer, STEAL the proven pattern from popup-tab.js:77 — the SW-twin
// passes a CONSOLE-LOG announcer directly into signPending as its log and
// finish callbacks. doSign now does the same: (m) => stage(m) where stage
// exists (module scope, this file), console fallback guaranteed valid in
// every context. No closure-scope dependency remains.
const stage = (m) => {
  const n = $("stage"); if (n) n.textContent += m + "\n";
  // ONE WRITER: the window does NOT obslog directly — it sends the
  // stage to the worker, whose serialized mirror writes it. Two contexts
  // read-modify-writing the same swlog array raced and ate lines (the
  // FAILED: line of the failed sign vanished). The worker is the writer.
  chrome.runtime.sendMessage({ kind: "window-stage", stage: m }).catch?.(() => {});
};


  $("rej").onclick = () => finish({ kind: "done", error: "User rejected the transaction" });

  $("apr").onclick = async () => {
    // THE TIMELINE T0: the click is t0 for the whole
    // click→signing measurement. Every phase (anchor … blob) stamps
    // Date.now into __signTimeline; the line items land in swlog at the end.
    __signTimeline = { t0: Date.now(), phases: {} };
    // THE BUTTON GOES INACTIVE ON CLICK
    // "feedback, you understand"): the very first act, before any await,
    // so no second click can double-fire during the gate roundtrip.
    $("apr").disabled = true;
    $("rej").disabled = true;
    const prevAprText = $("apr").textContent;
    // SIGN-TIME UNLOCK: the password is demanded
    // HERE, at the sign gesture — a cached dapp (CoW) never re-asks for
    // connect, so the wallet's credential gate lives on the button that
    // moves money. The SW owns the predicate and the notify window; the
    // window owns only the button's face while the gate runs.
    let unlocked = true;
    try {
      const gate = await chrome.runtime.sendMessage({ kind: "signUnlockGate" });
      unlocked = !!gate?.ok;
    } catch { unlocked = false; } // SW unreachable = treat as refusal
    if (!unlocked) {
      // Refusal / timeout / closed window: the button wakes, the human
      // decides again. The window is untouched otherwise — no false green.
      $("apr").disabled = false;
      $("rej").disabled = false;
      $("apr").textContent = prevAprText;
      stage("unlock failed or declined — press Sign to try again");
      return;
    }
    // Unlocked: the button turns green and its text becomes a check
    //  — visible acknowledgement that the gesture was
    // registered, while the device consult / signing runs.
    $("apr").style.background = "#2ecc71";
    $("apr").style.color = "#fff";
    $("apr").textContent = "\u2713";
    signing = true;
    stage("consulting device… (if the Ledger is unpaired, Chrome's chooser appears - pick it)");
    // THE WINDOW SIGNS: signPending/signMessagePending run HERE
    // with direct WebUSB. Every device call originates from this click - the
    // industry pattern. The worker only resolves the dapp's promise from our
    // done message.
    try {
      await doSign();
    } catch (e) {
      // : on failure the window STAYS OPEN - the error stays readable
      // until the human closes it. The old 3s auto-close destroyed the only
      // copy of the failure reason (: five failed runs, zero captured
      // reasons). done still goes out immediately so the dapp isn't stalled.
      stage("FAILED: " + (e?.message || String(e)));
      stage("(this window stays open - close it when done)");
      finish({ kind: "done", error: e?.message || String(e) });
    }
  };
}

let pairUiShown = false;

chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.kind === "sign-progress") stage(msg.stage);
    // the offscreen pool's ticks (the bar's only real fraction). Not
    // silent: a throw here once made the bar stay at 0% with the ticks
    // arriving (report); the counter + the log are the
    // receipt that the branch ran.
    if (msg?.kind === "proof-progress") {
      try {
        document.documentElement.dataset.pp = String((Number(document.documentElement.dataset.pp) || 0) + 1);
        if (typeof __proofProgress !== "function") console.log("[proof-progress] hook not set yet (", msg.done, "/", msg.total, ")");
        __proofProgress?.(msg.done, msg.total);
      } catch (e) { console.log("[proof-progress] ERROR:", e?.message || String(e)); }
    }
    // THE STAGE LAW: the proof's stage names (the long
    // sweep has no leaf ticks) — the label follows the stage.
    if (msg?.kind === "proof-stage") {
      try { __proofStage?.(msg.stage); } catch (e) { console.log("[proof-stage] ERROR:", e?.message || String(e)); }
    }
    if (msg?.kind === "pair-request" && !pairUiShown) {
      pairUiShown = true;
      stage("");
      document.getElementById("stage").textContent =
        "Ledger not yet paired with this extension.\nClick Pair, pick the Ledger in Chrome's chooser, then signing continues.";
      const pairBtn = document.createElement("button");
      pairBtn.textContent = "Pair Ledger";
      pairBtn.style.cssText = "width:100%;margin-top:8px;padding:9px;border:0;border-radius:6px;background:#6d4aff;color:#fff;font-size:13px;cursor:pointer;";
      pairBtn.onclick = async () => {
        pairBtn.disabled = true;
        pairBtn.textContent = "Choose the Ledger in Chrome's dialog…";
        try {
          // const t = await TransportWebUSB.request();
          await t.close();
          stage("Paired \u2713 — handing back to the signer");
          chrome.runtime.sendMessage({ kind: "pair-done" });
        } catch (e) {
          pairBtn.textContent = "Pairing failed — click to retry";
          pairBtn.disabled = false;
          stage("PAIR FAILED: " + (e?.message || String(e)));
        }
      };
      document.body.appendChild(pairBtn);
    }
    return false;
  });


// THE SERIAL PIPELINE: runs in the confirm window after the Sign
// click, same gesture-anchor law as doSign. Loads the schedule artifact
// from local storage (written at deployment; wallet-of-record gated),
// restores the software device from the session unlock, derives
// scheduleOrigin from the artifact, and calls serialSignPersonal. The result
// is the ABI-encoded blob string — relayed back to the dapp verbatim.
async function doSerialSign(pc) {
  const announce = (m) => { try { stage(m); } catch { console.log("[confirm-stage]", m); } };
  const stored = await getCurrentWallet();
  if (!stored) throw new Error("No wallet of record — deploy a kingdom before signing.");

  // THE SCHEDULE IS NOT STATE
  // is retired): identity derives; only the TREE is memory. The signing
  // lane is one derivation chain:
  //  mnemonic → firstSigner → Registry.walletOf → wallet (must equal the
  //  wallet of record — the chain itself performs the ownership check)
  //  → the wallet's scheduleOrigin (the contract's immutable)
  //  → the mined schedule (stemXpub/width/root) from session.
  // A browser restart loses session — the refusal says re-mine, loudly.
  const DEVICE = await effectiveDevice(CHAIN_ID);
  const mnemonic = (await chrome.storage.session.get(["softwareMnemonic"])).softwareMnemonic
    ?? (await chrome.storage.local.get(["softwareMnemonicLocal"])).softwareMnemonicLocal;
  if (!mnemonic) throw new Error("Wallet secret unavailable — unlock failed or expired; press Sign to retry.");

  const p = new ethers.JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  // The registry is keyed by the REGISTRY KEY — the pointer: the
  // mnemonic's canonical m/44'/60'/0'/0/0 address (family-independent
  // recovery entry). The seat height is read from the wallet
  // (hdPathIndex), not assumed.
  const funder = await DEVICE.getAddress("44'/60'/0'/0/0");
  const walletOfData = new ethers.Interface([
    "function walletOf(address) view returns (address)",
  ]).encodeFunctionData("walletOf", [funder]);
  const chainWallet = ethers.getAddress("0x" + (await p.call({ to: REGISTRY, data: walletOfData })).slice(26));
  if (chainWallet === ethers.ZeroAddress)
    throw new Error("The registry holds no wallet for this device's funder key — the kingdom is not on the ledger lane.");
  if (chainWallet.toLowerCase() !== stored.toLowerCase())
    throw new Error(`Identity mismatch: the wallet of record is ${stored} but the registry says ${chainWallet} for this device.`);

  const bhData = new ethers.Interface(["function scheduleOrigin() view returns (uint64)"]).encodeFunctionData("scheduleOrigin", []);
  const scheduleOrigin = Number(BigInt(await p.call({ to: stored, data: bhData })));

  // THE ONLY MEMORY, THREE COPIES, ONE WRITER: local working copy (mine-
  // authored), the write-once shadow (origin — read ONLY when the working
  // copy fails its anchor check), session mirror. The anchor check
  // (root == live serialRoot) is the validator: no copy can produce a
  // live-looking lie; an unsound pair refuses and demands a re-mine.
  const get = (k) => chrome.storage.local.get([k]).then(r => r[k]);
  // The anchor validator speaks the lean dialect (kind/width/root); the
  // mined schedule carries the same truths — hand it the wrapper with its
  // own fields filled.
  const asAnchorable = (sched) => ({
    kind: "lean",
    width: sched.width,
    root: sched.root,
  });
  // a schedule record is usable when it carries a root (the anchor's truth)
  const hasRoot = (sched) => !!sched?.root;
  let minedSchedule = (await get("minedSchedule"))
    ?? (await chrome.storage.session.get(["minedSchedule"])).minedSchedule;
  // THE HEAL (first-rig lesson): artifacts minted by an earlier path stored
  // the bare {root,width} record — correct truths, wrong dialect. The sign
  // gate needs FAT or LEAN; a bare record is neither and dies as "schedule
  // artifact missing". Heal in place: the stem is derivable from the
  // mnemonic we already hold (the lane's hardened stem — the same xpub the
  // mine consumed), so a bare record is UPGRADED to lean rather than
  // refused. Idempotent: lean artifacts pass through untouched.
  if (hasRoot(minedSchedule) && !minedSchedule.kind && !minedSchedule.stemXpub && !minedSchedule.addresses?.length) {
    minedSchedule = makeLeanArtifact({
      stemXpub: xpubForLane(mnemonic),
      width: minedSchedule.width,
      root: minedSchedule.root,
    });
    await chrome.storage.local.set({ minedSchedule });
    await chrome.storage.session.set({ minedSchedule });
    announce("bare schedule healed to lean in place ✓");
  }
  if (hasRoot(minedSchedule)) {
    try {
      await anchorArtifact(p, stored, asAnchorable(minedSchedule));
    } catch (e) {
      announce("working schedule failed its anchor check — trying the shadow origin…");
      const shadow = await get("minedScheduleShadow");
      if (!hasRoot(shadow))
        throw new Error("The schedule's working copy is unsound and no shadow exists — re-run the mine (genesis Next).");
      await anchorArtifact(p, stored, asAnchorable(shadow)); // refuses loudly if the origin is also unsound
      minedSchedule = shadow;
      announce("restored from the shadow origin ✓");
    }
  } else {
    const shadow = await get("minedScheduleShadow");
    if (!hasRoot(shadow))
      throw new Error("No mined schedule stored — re-run the mine (genesis Next) to restore the voice.");
    await anchorArtifact(p, stored, asAnchorable(shadow));
    minedSchedule = shadow;
    announce("restored from the shadow origin ✓");
  }

  const signCfg = {
    RPC: await getRpc(), CHAIN_ID, WALLET: stored, FAMILY, MNEMONIC: mnemonic,
  };
  // THE POOL IS REMOTE (the offscreen-pool fix): the confirm
  // window's own renderer ran the 8 workers serially on one thread (83 s,
  // bar frozen at 16%); the same code in Node ran the 8 in parallel. The
  // proof pool therefore lives in the OFFSCREEN document — a different
  // renderer — and the builder below is the remote call (pageProofParallel
  // → proof:parallel). The ticks come back as `proof-progress` runtime
  // messages (see the onMessage listener below) so the bar still moves on
  // real work.
  //
  // THE FAST PROOF OVER THE WIRE (Dec 29): the builder passes the
  // artifact's partRoots (and root/partSize) through the message; the
  // offscreen side runs parallelProofFast — the upper path is READ, only
  // the leaf's part folds, fineSplit 8 on the pool. The remote proof
  // returns the same {leafIndex, siblings}. The pool itself stays REMOTE
  // (the offscreen document's workers), so the builder is
  // makeProofBuilder({proof}) — the wire is the spawn.
  const buildProof = makeProofBuilder({
    // the proof fan-out's worker count: 8 (the offscreen pool's cap).
    cap: 8,
    proof: async (args) => {
      const r = await chrome.runtime.sendMessage({
        kind: "pageProofParallel",
        args: {
          xpub: args.xpub, width: args.width, leafIndex: args.leafIndex,
          partLeaves: args.partLeaves ?? minedSchedule.partSize, cap: args.cap,
          partRoots: minedSchedule.partRoots, root: minedSchedule.root,
          partSize: minedSchedule.partSize, fineSplit: 8,
        },
      });
      if (!r?.ok) throw new Error(r?.error || "proof:parallel (offscreen) failed");
      // the proof crossed a message boundary: the wire carries plain JSON
      // (leafIndex is a number, siblings are hex strings) — nothing to
      // restore.
      return r.proof;
    },
  });
  // THE PROGRESS BAR: the message-signing window
  // shows where the pipeline is. Driven by serialSignPersonal's onProgress
  // facts — phase names, and during the proof the per-sub-mountain
  // fraction (done/total). No timer pretends to know; the device wait is
  // an indeterminate stripe because the human's confirm is unbounded.
  // The stripe animation is injected once (a <style> in this document).
  (() => {
    if (document.getElementById("barStyle")) return;
    const st = document.createElement("style");
    st.id = "barStyle";
    st.textContent = "@keyframes barStripe { from { background-position: 0 0; } to { background-position: 24px 0; } }";
    document.head.appendChild(st);
  })();
  // THREE BARS: the pipeline has three distinct
  // steps and one bar pretending to cover all of them read as "frozen at
  // 16%" — a long proof, then an unbounded device wait, then an instant
  // blob. Each bar carries its own label and its own truth: bar 1 is the
  // proof's real fraction (leaves folded), bar 2 is indeterminate
  // (a human is pressing buttons — no honest percentage), bar 3 is instant.
  const setBar = (n, pct, label, indeterminate) => {
    const fill = $("bar" + (n === 1 ? "" : n) + "Fill");
    const lab = $("bar" + (n === 1 ? "" : n) + "Label");
    if (!fill || !lab) return;
    if (indeterminate) {
      fill.style.transition = "none";
      fill.style.width = "100%";
      fill.style.background = "repeating-linear-gradient(90deg,#6d4aff 0 12px,#4a2fbb 12px 24px)";
      fill.style.animation = "barStripe .8s linear infinite";
      lab.textContent = label;
      return;
    }
    fill.style.transition = "width .15s linear";
    fill.style.animation = "none";
    fill.style.background = "#6d4aff";
    fill.style.width = pct + "%";
    lab.textContent = label;
  };
  // THE STAGE LAW, FAST EDITION: bar 1's label = the proof's stage
  // (roots → part → path) plus, when sub-block ticks arrive, the count of
  // sub-blocks landed. The bar's fraction comes from the SUB-BLOCK ticks
  // only: each fineSplit sub-block is one step of the leaf's part, so
  // done/total counts sub-blocks — not leaves (the fast proof folds ~256
  // leaves per worker; the old whole-tree fan-out ticked in leaves of the
  // ENTIRE width, a scale that no longer arrives).
  let __proofStageName = "";
  let __proofSub = "";
  let __proofSubDone = 0;
  let __proofSubTotal = 0;
  let __proofLastTick = null;
  const proofLabel = () => {
    const parts = [];
    if (__proofStageName) parts.push(__proofStageName);
    if (__proofSub) parts.push(__proofSub);
    return parts.join("  ·  ") || "building the proof…";
  };
  const STAGE_TEXT = {
    roots: "reading the artifact's part roots…",
    part: "folding the window's part (split across workers)…",
    path: "walking the path to the root…",
  };
  const showBar = (phase, done, total) => {
    const bar = $("bar");
    if (!bar) return;
    bar.style.display = "block";
    // phase → which bar, and the state of that bar
    switch (phase) {
      case "anchor": setBar(1, 4, "checking the schedule is anchored to the chain…"); break;
      case "ceiling": setBar(1, 8, "checking the height against the ceiling…"); break;
      case "window": setBar(1, 12, "deriving the window…"); break;
      case "key": setBar(1, 16, "deriving the signing key…"); break;
      case "proof":
        // the fraction is the sub-block count; the stage word maps to its
        // sentence (the library's stage names are terse, the window isn't).
        setBar(1,
          __proofSubTotal ? Math.round((__proofSubDone / __proofSubTotal) * 100) : (STAGE_TEXT[__proofStageName] ? 20 : 0),
          (STAGE_TEXT[__proofStageName] || __proofStageName || "building the proof…")
            + (__proofSub ? `  ·  ${__proofSub}` : ""));
        break;
      case "digest": setBar(2, 0, "digesting the message…"); break;
      case "device": setBar(2, 100, "waiting for the signature…", true); break;
      case "blob":
        // the signature has come back: bar 2 is done, bar 3 is instant
        setBar(2, 100, "signed ✓");
        setBar(3, 100, "assembling the blob…");
        break;
      default: break;
    }
  };
  signCfg.onProgress = (e) => {
    try {
      // THE TIMELINE: every phase transition stamps Date.now.
      // First occurrence of each phase wins (the proof phase emits many
      // ticks — only the FIRST marks "proof started"; the last tick before
      // "digest" ends it).
      const tl = __signTimeline;
      if (tl) {
        if (!(e.phase in tl.phases)) tl.phases[e.phase] = Date.now();
        tl.lastPhase = e.phase;
        tl.lastAt = Date.now();
      }
      showBar(e.phase, e.done, e.total);
    } catch { /* never break signing */ }
  };
  // THE STAGE LAW: the proof's stage names come from the proof
  // (proof-stage messages) — mapped to their sentences in bar 1's label.
  // The sub-block ticks (proof-progress) set the bar's fraction.
  __proofStage = (name) => {
    try {
      __proofStageName = String(name || "");
      // stage timestamps ride the sign timeline (diag): proofStages[name] = Date.now
      try {
        const tl = __signTimeline;
        if (tl) {
          if (!tl.proofStages) tl.proofStages = {};
          tl.proofStages[String(name)] = Date.now();
        }
      } catch {}
      showBar("proof");
    } catch {}
  };
  // the offscreen pool's ticks (runtime messages) drive the same bar.
  // FAST SHAPE: parallelProofFast emits one tick per landed sub-block,
  // (done = subSize leaves, total = partSize) — a repeated (256, 256), NOT
  // a growing fraction of the whole width. The window therefore counts
  // TICKS (sub-blocks landed), not leaves: bar fraction = ticks/expected.
  // The expected count comes from the artifact's geometry (partSize /
  // fineSplit); unknown, the label still reads and the bar pulses by stage.
  __proofProgress = (done, total) => {
    try {
      const last = __proofLastTick || {};
      const sameAsLast = last.done === Number(done) && last.total === Number(total);
      __proofLastTick = { done: Number(done), total: Number(total) };
      if (sameAsLast && __proofSubTotal) __proofSubDone += 1;
      else if (__proofLastTick.total && __proofLastTick.total !== __proofSubTotal) {
        // first tick (or geometry changed): calibrate from the tick itself
        __proofSubTotal = Math.round(Number(total) / Math.max(1, Number(done))) || 0;
        __proofSubDone = 1;
      }
      __proofSub = __proofSubTotal
        ? `sub-block ${__proofSubDone} / ${__proofSubTotal}`
        : "";
      showBar("proof");
    } catch { /* never break signing */ }
  };
  announce("building the proof…");
  // THE TYPED LANE (typed_data branch): when the pending confirm
  // carries typedData (serial_signTypedData), the wallet hashes the EIP-712
  // digest here and passes it down; everything after is the same pipeline.
  const { encoded } = pc.typedData
    ? await serialSignTypedData(
        { typedData: pc.typedData, height: pc.height },
        signCfg, announce, DEVICE, minedSchedule, scheduleOrigin, VALIDITY_WINDOW_BLOCKS, buildProof,
      )
    : await serialSignPersonal(
        { messageHex: pc.messageHex, height: pc.height },
        signCfg, announce, DEVICE, minedSchedule, scheduleOrigin, VALIDITY_WINDOW_BLOCKS, buildProof,
      );
  announce("blob assembled and signed ✓");
  // THE SIGN TIMELINE SUMMARY (: click → signing,
  // with the line items — proof, digest, device, blob — and the pre-proof
  // anchor/ceiling/window/key chain.
  //
  // AWAITED BEFORE finish (second attempt): the first version fired
  // obslog/set/sendMessage and returned — finish closes the window in
  // 250 ms and the writes lost the race (no signTimeline record, no swlog
  // line). The summary is now a plain message to the SW, which owns the
  // swlog writer and answers; the window waits for it before closing.
  try {
    const tl = __signTimeline;
    if (tl) {
      const tEnd = Date.now();
      const p = tl.phases;
      const at = (k) => (k in p ? p[k] : null);
      const span = (a, b) => (a != null && b != null ? b - a : null);
      // phase boundaries: a phase ends when the next begins
      const anchor0 = at("anchor") ?? tl.t0;
      const proof0 = at("proof"), digest0 = at("digest"), device0 = at("device"), blob0 = at("blob");
      const items = {
        preProof: span(anchor0, proof0 ?? digest0),
        proof: span(proof0, digest0 ?? device0),
        digest: span(digest0, device0),
        device: span(device0, blob0),
        blob: span(blob0, tEnd),
        total: tEnd - tl.t0,
      };
      await chrome.runtime.sendMessage({
        kind: "sign-timeline",
        timeline: { ...items, t0: tl.t0, tEnd, phases: p, proofStages: tl.proofStages || {} },
      }).catch?.(() => {});
      await chrome.storage.local.set({ signTimeline: { ...items, t0: tl.t0, tEnd, phases: p, proofStages: tl.proofStages || {} } }).catch?.(() => {});
    }
  } catch { /* a timeline never breaks a sign */ }
  finish({ kind: "done", blob: encoded });
}

async function doSign() {
  // THE TWIN'S LAW, FULLY APPLIED (steal from popup-tab.js:77): the log and
  // finish callbacks passed into signPending must be DEPLOYED IN THIS SCOPE —
  // self-contained, no cross-closure references. The 0.3.59 lesson: the
  // bundler scoping hoisted the announcer into the confirm closure, leaving
  // doSign's `stage` unresolved even though source had it at module scope.
  // A locally-defined announcer cannot be hoisted away from its user.
  const announce = (m) => { try { stage(m); } catch { console.log("[confirm-stage]", m); } };
  // WALLET-OF-RECORD IN THE CONFIRM WINDOW (same send-night disease, one
  // layer down): module CFG.WALLET is the HARNESS constant — empty code on
  // a fresh ritual chain (
  // read with invalid-address-0x). The sign must run against the USER'S
  // wallet: resolve from storage. Build the cfg HERE, per sign — never
  // trust module CFG.
  const stored = await getCurrentWallet();
  const signCfg = {
    RPC: await getRpc(),
    CHAIN_ID,
    WALLET: stored || (() => { throw new Error("No wallet of record — deploy a kingdom before sending."); })(),
    FAMILY,
  };
  const { pendingConfirm: pc } = await chrome.storage.session.get(["pendingConfirm"]);
  if (pc.lock) {
    const hash = await lockPending(signCfg, announce, await effectiveDevice(CHAIN_ID));
    announce("SUBMITTED: " + hash);
    // LINGER: unlike the other modes the lock window does NOT close on
    // submit — it stays up showing the tx as PENDING until the worker's
    // tx-watch sees the receipt (or the revert). Steps:
    //  1. tell the worker the hash (its waitFor("done") resolves, it arms
    //     the tx watch and the receipt poller);
    //  2. paint the pending state and keep the window open;
    //  3. the worker sends { kind: "lock-mined", ok, hash } when the
    //     receipt lands — the listener closes the window then.
    chrome.runtime.sendMessage({ kind: "done", hash }).catch?.(() => {});
    abandoning = true; // our own close must not read as a rejection
    window.__lockPending?.(hash);
    window.__lockHash = hash;
    await new Promise((resolve) => {
      window.__lockMined = resolve;
      setTimeout(() => resolve({ kind: "lock-timeout" }), 600000);
    });
    return;
  } else if (pc.setStipend) {
    const hash = await setStipendPending(signCfg, pc.newStipend, announce, await effectiveDevice(CHAIN_ID));
    announce("SUBMITTED: " + hash);
    finish({ kind: "done", hash });
  } else if (pc.scrape) {
    const hash = await scrapePending(pc.to, signCfg, announce, await effectiveDevice(CHAIN_ID));
    announce("SUBMITTED: " + hash);
    finish({ kind: "done", hash });
  } else if (pc.messageHex != null) {
    const sig = await signMessagePending(pc, signCfg, announce, await effectiveDevice(CHAIN_ID));
    announce("SIGNATURE: " + sig.slice(0, 30) + "…");
    finish({ kind: "done", signature: sig });
  } else {
    const hash = await signPending(pc, signCfg, announce, announce, await effectiveDevice(CHAIN_ID));
    announce("SUBMITTED: " + hash);
    finish({ kind: "done", hash });
  }
}

function finish(msg) {
  abandoning = true;
  chrome.runtime.sendMessage({ kind: "done", ...msg }).catch?.(() => {});
  setTimeout(() => window.close(), 250);
}

// A real confirm WINDOW can be dismissed with the OS close button, which
// fires no Cancel click. Abandonment IS a decision: reject, so the dapp
// hears an answer instead of hanging until the worker's 5-min timeout.
// Exception: while signing is in flight (post-Sign), the window must stay
// alive — it anchors the WebUSB gesture chain ().
window.addEventListener("beforeunload", () => {
  if (!abandoning && !signing) chrome.runtime.sendMessage({ kind: "done", error: "Window closed without signing" }).catch?.(() => {});
});

// ============================================================== dispatch ====

(async () => {
  if (!location.pathname.endsWith("confirm.html")) {
    // The one voice this bundle serves is confirm.html. Anything else is a
    // misnavigation — log it loudly, render nothing (popup.html is retired).
    obslog("confirm", "misroute", { href: location.href });
    document.body.innerHTML = "<h1>This page has retired</h1><div class='note'>The wallet lives on the setup tab — click the toolbar icon.</div>";
    return;
  }
  const { pendingConfirm: pc } = await chrome.storage.session.get(["pendingConfirm"]);
  if (pc) await confirmMode(pc);
  else await balanceDataBare(); // confirm window opened with nothing pending: benign
})();

const provider = new Proxy({}, {
  get: (_t, prop) => async (...args) => {
    const p = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
    return p[prop](...args);
  },
});
