// views.js — THE SHARED VIEWS (the lane split law, epiphany):
// duplicate any PAGE where the logic splits by lane; extract the COMMON VIEW
// once so both lanes render literally the same markup machinery. Views cannot
// drift — there is one of each. The DIFFERING parts (signer source, connect
// button, mine flavor) stay per-page: those are the lane's own logic.
//
// Grammar: each view paints its full body and wires its buttons; it takes
// its callbacks as arguments and returns nothing. One screen at a time owns
// document.body.innerHTML (the invariant screens.js keeps; these views are
// the body-painters the lane pages delegate to).

import { trace, $, FAMILY_STEM, NET_NAME } from "./screens-internals.js";

// ---------------------------------------------------------------------------
// VIEW: the tx-acceptance table + Sign/Cancel latch
//
// The real variables of createWallet(firstSigner, stipend, validityWindow,
// scheduleWidth, scheduleRoot, maxHeightAhead) + msg.value. Shared by
// renderTxAcceptance (keystore/Ledger signer) and renderSoftwareTxAcceptance
// (the injected MetaMask/Rabby signer). The SIGNER IS INJECTED (opts.signer):
// an async => address the page awaits at the click — the lane's one
// difference, and the only logic in the page that is not this view.
// opts.heading overrides the h1 (the ledger page says who signs).
export function viewTxAcceptance(opts = {}) {
  trace("viewTxAcceptance");
  const fmtEth4 = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";
  const firstSignerPath = opts.firstSignerPath || `${FAMILY_STEM}<hdPathIndex>`;
  const firstSigner = opts.firstSigner || "";
  const firstSignerVal = firstSigner ? `${firstSignerPath} → ${firstSigner}` : `${firstSignerPath} → (deriving…)`;
  const rows = opts.rows || [];
  const rowHtml = rows
    .map(([k, v]) => `<div class="row"><span>${k}</span><span class="v" data-k="${k}">${v}</span></div>`)
    .join("");
  document.body.innerHTML = `
    <h1>${opts.heading || "SuccessionWallet Deployment"}</h1>
    <div class="note">${opts.note || "These are the values that will be submitted. Sign authorises the wallet to be deployed."}</div>
    ${rowHtml}
    <div id="taStatus" class="note" style="display:none;color:#2ecc71;"></div>
    <div class="btns">
      <button id="taCancel" style="background:#c0392b;color:#fff;flex:1;">Cancel</button>
      <button id="taSign" style="background:#6d4aff;color:#fff;flex:1;">Sign</button>
    </div>`;
  // LATCH AT THE CLICK (rule): the Sign handler is async
  // (first-signer derive, then the whole deployment), so mashing Sign
  // re-enters it and re-signs. Disable BOTH buttons the instant the first
  // click lands — before any await — and leave them disabled; the caller
  // (the route handler) owns the failure path and re-enables on its errors.
  $("taCancel").onclick = () => { trace("viewTxAcceptance.cancel"); opts.onCancel(); };
  $("taSign").onclick = async () => {
    $("taSign").disabled = true;
    $("taCancel").disabled = true;
    trace("viewTxAcceptance.sign");
    await opts.onSign(); // the lane's signer: async => the deployment act
  };
}

// ---------------------------------------------------------------------------
// VIEW: the genesis progress page (bar + % + gated Next)
//
// Shared by the ledger and software genesisPending pages. The MINE IS
// INJECTED (opts.runMine): async (onProgress) => artifact — the lane's one
// difference. Everything else (paint, progress, gating, the artifact handoff)
// is this view's, once.
export function viewGenesisPending(opts = {}) {
  trace("viewGenesisPending");
  document.body.innerHTML = `
    <h1>Preparing your wallet</h1>
    <div class="note" id="gpNote">${opts.note || "Your wallet is being prepared. The schedule of message keys will be mined, and the deployment transaction will be prepared."}</div>
    <div id="gpStatus"></div>
    <div style="margin-top:10px;">Message keys</div>
    <div id="gpBarWrap" style="background:#333;border-radius:6px;height:18px;margin-top:10px;overflow:hidden;">
      <div id="gpBar" style="background:#6d4aff;height:100%;width:0%;transition:width 0.2s;"></div>
    </div>
    <div id="gpPct" style="font-size:12px;color:#aaa;margin-top:4px;">0% done</div>
    <div style="margin-top:14px;">Wallet keys</div>
    <div id="gwBarWrap" style="background:#333;border-radius:6px;height:18px;margin-top:10px;overflow:hidden;">
      <div id="gwBar" style="background:#2ecc71;height:100%;width:0%;transition:width 0.2s;"></div>
    </div>
    <div id="gwPct" style="font-size:12px;color:#aaa;margin-top:4px;">0% done</div>
    <div class="btns">
      <button id="gpCancel" style="background:#333;color:#ccc;flex:1;">&#9664; Back</button>
      <button id="gpNext" style="background:#6d4aff;color:#fff;flex:1;" disabled>Next &#9654;</button>
    </div>`;
  // THE WALLET BAR: the second product (its own fold, its own progress).
  // Kept separate so each bar reports its own work, never a blended number.
  const _gw = { width: null, pct: null };
  const wpct = (f, text) => {
    const b = $("gwBar"), l = $("gwPct");
    if (!b || !l) return;
    const p = Math.max(0, Math.min(100, f * 100));
    const width = p.toFixed(1) + "%";
    if (_gw.width !== width) { _gw.width = width; b.style.width = width; }
    const label = text ?? (Math.round(p) + "% done");
    if (_gw.pct !== label) { _gw.pct = label; l.textContent = label; }
  };
  const onWalletProg = (p) => {
    const frac = p.total ? p.done / p.total : 0;
    wpct(frac, Math.round(frac * 100) + "% done");
  };
  // THE WIZARD PAIR: ◀ Back always available (the
  // mine keeps running in the background — backing out is not destroying);
  // Next ▶ INACTIVE until the mine's product exists (the view enables it
  // at mine-done — the gate is the artifact, not a timer).
  $("gpCancel").onclick = () => { trace("viewGenesisPending.cancel"); opts.onCancel(); };
  const status = (m) => { const s = $("gpStatus"); if (s && s.textContent !== m) s.textContent = m; };
  // Shadow-write (same pattern as the balance readout): progress events
  // arrive every chunk, far faster than the rounded label changes. Write
  // only what actually changed; the bar's own CSS transition smooths width.
  // The bar is READY FROM PAINT: visible at 0% the
  // moment the page opens, before the mine's first progress event lands.
  const _seen = { shown: true, width: null, pct: null };
  const pct = (f, text) => {
    const w = $("gpBarWrap"), b = $("gpBar"), l = $("gpPct");
    if (!w || !b || !l) return;
    if (!_seen.shown) { w.style.display = "block"; l.style.display = "block"; _seen.shown = true; }
    const p = Math.max(0, Math.min(100, f * 100));
    const width = p.toFixed(1) + "%";
    if (_seen.width !== width) { _seen.width = width; b.style.width = width; }
    const label = text ?? (Math.round(p) + "% done");
    if (_seen.pct !== label) { _seen.pct = label; l.textContent = label; }
  };
  const fmtEta = (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return "";
    const total = Math.round(ms / 1000);
    const m = Math.floor(total / 60), s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  };
  const onProg = (p) => {
    const frac = p.total ? p.done / p.total : 0;
    // LIVE ETA: under the bar, minutes:seconds.
    // Rate = elapsed ms / done; remaining = rate * (total - done). The
    // payload's own `ms` clocks the whole mine, so the estimate is
    // end-to-end, not per-phase.
    let eta = "";
    if (p.done > 0 && p.total > p.done && Number.isFinite(p.ms)) {
      eta = ` — ETA ${fmtEta(p.ms * (p.total - p.done) / p.done)}`;
    }
    pct(frac, Math.round(frac * 100) + "% done" + eta);
    if (p.phase === "derive") status(`mining: deriving addresses ${p.done}/${p.total}`);
    else status(`mining: folding the schedule tree ${p.done}/${p.total} (${Math.round(p.ms)} ms)`);
  };
  (async () => {
    try {
      const art = await opts.runMine(onProg);
      opts.artifact = art; // Next hands the REAL artifact downstream
      pct(1);
      status(`Schedule mined: root ${art.root.slice(0, 10)}… width ${art.width}`);
      trace("viewGenesisPending.mined", { width: art.width, root: art.root });
      // THE WALLET TREE (the second product): folded after the schedule when
      // the lane supplies it. Its bar is its own; Next waits for both.
      if (opts.runWalletTree) {
        const wt = await opts.runWalletTree(onWalletProg);
        opts.walletTree = wt;
        wpct(1);
        status(`Wallet keys committed: root ${wt.transactionRoot.slice(0, 10)}… width ${wt.width}`);
        trace("viewGenesisPending.walletTree", { width: wt.width, root: wt.transactionRoot });
      }
      const nb = $("gpNext"); if (nb) nb.disabled = false;
      opts.onMined?.(art);
    } catch (e) {
      status("mining failed: " + (e?.message || e));
      trace("viewGenesisPending.mineError", String(e?.message || e));
    }
  })();
  $("gpNext").onclick = () => {
    // BELT AND BRACES: the disabled attribute is
    // the UI gate; this is the ENFORCED one — no artifact, no passage,
    // whatever the DOM claims. Next literally cannot act before the mine
    // has produced its product.
    if (!opts.artifact) { trace("viewGenesisPending.nextRefused"); return; }
    trace("viewGenesisPending.next");
    opts.onNext(opts.artifact);
  };
}
