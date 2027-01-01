// balance.js — the balance page: its scaffold, its chain reads, its live
// widgets (balance, tokens, wallet fields, lock status), the two activity
// lists (pending requests, recent transactions) and the button set.
//
// The page is one scaffold (ensureBalanceScaffold) filled by balanceData on
// a poll; enterBalanceMode is the single entry point that wires the buttons
// and the timers. Everything else here is a helper it calls.
//
// ONE SCREEN AT A TIME: flows elsewhere replace document.body wholesale, so
// the scaffold is rebuilt whenever it is missing — a flow screen never has
// to know about the balance page's DOM.

import { getRpc, getCurrentWallet, CHAIN_ID } from "../core/mode.js";
import { MESSAGE_LANE_ROOT, windowStartJS } from "succession-library-js";
import { ethers, JsonRpcProvider } from "ethers";
import { TOKENS } from "../core/constants.gen.js";
import { hasSoftwareDevice } from "../crypto/devices.js";
import { obslog } from "../core/obs.js";
import { $, trace, NET_NAME } from "./screens-internals.js";

// ---- shared plumbing ------------------------------------------------------

// The lazy RPC provider. The URL is a promise (the user's node comes from
// the sepoliaSetup gate), so construction is async and cached.
let _provider = null;
export const makeRpcProvider = async () => {
  if (!_provider) {
    _provider = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  }
  return _provider;
};
// Method-by-method async proxy: `provider.call(...)` awaits first.
export const provider = new Proxy({}, {
  get: (_t, prop) => async (...args) => {
    const p = await makeRpcProvider();
    return p[prop](...args);
  },
});

const fmtEth = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";
const ERC20_BAL = "0x70a08231"; // balanceOf(address)
const fmtToken = (raw, decimals) =>
  (Number(raw) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 6 });

// The chain's own name, read from the node (never a constant).
async function chainNameFromProvider() {
  try {
    const net = await new JsonRpcProvider(await getRpc()).getNetwork();
    const n = net.name && String(net.name).toLowerCase() !== "unknown" ? String(net.name) : null;
    return n || `Chain ${net.chainId}`;
  } catch (e) {
    obslog("popup", "netNameProbeFail", String(e?.message || e));
    return NET_NAME[CHAIN_ID] || `Chain ${CHAIN_ID}`;
  }
}

// The chain's name across the page: large, pale, rotated, click-through.
// Shared by the balance page and the send/scrape dialogs.
export function attachWatermark() {
  const wm = document.createElement("div");
  wm.id = "watermark";
  wm.style.cssText = "position:fixed;inset:0;pointer-events:none;user-select:none;overflow:hidden;" +
    "display:flex;align-items:center;justify-content:center;z-index:0;";
  const wmt = document.createElement("div");
  wmt.id = "watermarkText";
  wmt.style.cssText = "font:900 15vw/1 system-ui,sans-serif;letter-spacing:0.08em;white-space:nowrap;" +
    "color:rgba(210,255,225,0.10);transform:rotate(-45deg);text-transform:uppercase;";
  wm.appendChild(wmt);
  document.body.appendChild(wm);
  chainNameFromProvider().then((n) => { if (wmt.isConnected) wmt.textContent = n; });
  return wmt;
}

// pagePoll — the marker-timer pattern: an interval, a DOM marker whose
// absence means the screen was replaced, and a post-await recheck so an
// in-flight tick never writes into a page the user has moved past.
// The tick returns true to stop. Returns a stop function.
function pagePoll(markerId, tick, { ms = 5000, immediate = true } = {}) {
  let timer = null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const run = async () => {
    const marker = document.getElementById(markerId);
    if (!marker) return stop();
    try { if (await tick(marker)) stop(); }
    catch (e) { trace("pagePoll.tickError", String(e?.message || e)); }
  };
  timer = setInterval(run, ms);
  timer.unref?.(); // never holds a node test process open
  if (immediate) run();
  return stop;
}

// ---- the scaffold ---------------------------------------------------------

// The page's full DOM. Rebuilt only when it is missing (see file header).
function ensureBalanceScaffold() {
  if ($("eth")) return;
  document.body.innerHTML = `
    <h1>Succession Wallet</h1>
    <div style="color:#aaa;font-size:13px;">Wallet address:</div>
    <div style="display:flex;align-items:center;gap:6px;">
      <div class="addr" id="wallet" style="flex:1;">&#8203;</div>
      <button id="copyAddr" title="Copy address"
        style="background:none;border:1px solid #444;border-radius:4px;color:#9a8fd8;
               cursor:pointer;font-size:12px;padding:2px 6px;line-height:1;flex:none;">⧉</button>
      <button id="etherscanBtn" title="View on Etherscan"
        style="background:#222;border:0;border-radius:4px;color:#9a8fd8;
               cursor:pointer;font-size:12px;padding:2px 6px;line-height:1;flex:none;">etherscan</button>
    </div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div id="lockBanner" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:8px;background:#22203a;border:1px solid #2a2440;">
      <div style="flex:1;text-align:left;">
        <div id="lockState" style="font-weight:bold;font-size:18px;letter-spacing:0.02em;">—</div>
        <div id="lockStateSub" style="font-size:12px;color:#aaa;"></div>
      </div>
      <div id="lockTimer" style="flex:1;text-align:center;font-size:16px;font-variant-numeric:tabular-nums;color:#aaa;">—</div>
      <div style="flex:1;text-align:right;">
        <button id="lockBtn" style="background:#6d4aff;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:13px;cursor:pointer;flex:none;" title="Hand the wallet to the next key in its committed list. The new key becomes the signer; the old one can no longer spend.">Lock</button>
      </div>
    </div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div class="row"><span id="netLabel">ETH</span><span class="bal" id="eth">—</span></div>
    <div id="tokens"></div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div style="font-weight:bold;font-size:16px;margin-bottom:6px;">Transaction wallet</div>
    <div id="fields"></div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div style="font-weight:bold;font-size:16px;margin-bottom:6px;">Signer</div>
    <div id="signerFields"></div>
    <div id="sendSlot"></div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div style="font-weight:bold;font-size:16px;margin-bottom:6px;">Pending signing requests</div>
    <div id="pendingIntents"></div>
    <hr style="border:0;border-top:1px solid #2a2440;margin:12px 0;">
    <div style="font-weight:bold;font-size:16px;margin-bottom:6px;">Recent transactions</div>
    <div id="txLog"></div>`;
  attachWatermark();

  // The address buttons read #wallet at click time, never a cached value.
  $("etherscanBtn").onclick = async () => {
    const addr = $("wallet")?.textContent?.trim();
    if (addr && addr.startsWith("0x")) window.open(`https://sepolia.etherscan.io/address/${addr}`, "_blank");
  };
  $("copyAddr").onclick = async () => {
    const addr = $("wallet")?.textContent?.trim();
    if (!addr || !addr.startsWith("0x")) return;
    try {
      await navigator.clipboard.writeText(addr);
      const b = $("copyAddr");
      if (b) { b.textContent = "✓"; setTimeout(() => { if ($("copyAddr") === b) b.textContent = "⧉"; }, 1200); }
      obslog("popup", "copyAddress", { addr });
    } catch (e) {
      obslog("popup", "copyAddressFail", String(e?.message || e));
    }
  };
}

// ---- the two activity lists ----------------------------------------------

function pendingRoom(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ kind: "pendingIntents", ...msg }, (res) => {
      if (chrome.runtime.lastError) return resolve({ error: { message: chrome.runtime.lastError.message } });
      resolve(res || {});
    });
  });
}

function txLogRoom(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ kind: "txLog", ...msg }, (res) => {
      if (chrome.runtime.lastError) return resolve({ error: { message: chrome.runtime.lastError.message } });
      resolve(res || {});
    });
  });
}

// Recent transactions — the plugin's own sent-tx log (worker txLog room).
// A failed row can be opened for the inner-call cause (the node's trace,
// when it has one). Open digs survive the poll: the poll rebuilds the list,
// so results are cached per hash and re-shown.
const _txDig = new Map(); // hash → { open, html }

// One-line summary of what a tx did, from the enriched entry. Uses the
// decoded call when present, falls back to the payload snapshot's target.
function txAction(e) {
  if (e.fn === "transact") {
    const a = e.fnArgs || {};
    const v = a.value ? fmtEth(a.value) : null;
    const to = a.to ? String(a.to).slice(0, 10) + "…" : "?";
    return `transact → ${to}${v ? " · " + v : ""}${a.data && a.data !== "0x" ? "" : ""}`;
  }
  if (e.fn === "lock") return `lock → next signer ${String(e.fnArgs?.nextSigner || "").slice(0, 10)}…`;
  if (e.fn === "setStipend") return `setStipend → ${fmtEth(e.fnArgs?.newStipend || 0)}`;
  if (e.fn === "scrape") return `scrape → ${String(e.fnArgs?.to || "").slice(0, 10)}…`;
  if (e.fn) return `${e.fn}()`;
  if (e.to) return `to ${String(e.to).slice(0, 10)}…`;
  if (e.selector) return `call ${e.selector}`;
  return "(no target recorded)";
}

// The value moved by the outer tx, if non-zero (a plain ETH send or a
// transact with value).
function txOuterValue(e) {
  const v = e.txValue ?? e.value;
  if (v == null) return "";
  try { return BigInt(v) > 0n ? fmtEth(v) : ""; } catch { return ""; }
}

export async function renderTxLog() {
  const box = $("txLog");
  if (!box) return;
  const res = await txLogRoom({ verb: "list" });
  const error = res?.error;
  const list = res?.list || res?.result?.list || [];
  box.innerHTML = "";
  if (error) {
    box.innerHTML = `<div style="color:#888;font-size:12px;">tx log unavailable: ${error.message || ""}</div>`;
    return;
  }
  if (!list.length) {
    box.innerHTML = `<div style="color:#888;font-size:12px;">no transactions sent from this plugin yet</div>`;
    return;
  }
  for (const e of list) {
    const row = document.createElement("div");
    row.style.cssText = "border:1px solid #2a2440;border-radius:6px;padding:6px 8px;margin:6px 0;font-size:12px;";
    const when = new Date(e.at).toLocaleString();
    const verdict = e.verdict === true ? `<span style="color:#4caf50;">success</span>`
      : e.verdict === false ? `<span style="color:#d73a49;">FAILED</span>`
      : `<span style="color:#e67e22;">reverted before cargo</span>`;
    const val = txOuterValue(e);
    const what = txAction(e);
    row.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;">
        <span style="color:#fff;">${what}${val ? " · " + val : ""} — ${verdict}</span>
        <span style="color:#888;flex:none;">block ${e.block ?? "?"}</span>
      </div>
      <div style="color:#888;">${e.hash.slice(0, 18)}… · ${when}${e.gasUsed ? " · gas " + e.gasUsed : ""}${e.feeWei ? " · fee " + fmtEth(e.feeWei) : ""}</div>`;
    // The details panel: everything the chain could tell us — for any tx,
    // not only failures (failures still get the trace dig appended).
    const det = document.createElement("button");
    det.textContent = "details";
    det.style.cssText = "margin-top:6px;background:#333;color:#9a8fd8;border:0;border-radius:4px;padding:4px 10px;font-size:12px;cursor:pointer;";
    const out = document.createElement("div");
    out.style.cssText = "color:#aaa;margin-top:6px;white-space:pre-wrap;font-size:11px;padding-left:14px;";
    const remembered = _txDig.get(e.hash);
    if (remembered?.html) out.textContent = remembered.html;
    det.onclick = async () => {
      const cur = _txDig.get(e.hash);
      if (cur?.open) { _txDig.set(e.hash, { open: false, html: "" }); out.textContent = ""; return; }
      det.disabled = true; det.textContent = "reading…";
      // Enrich on demand if the entry predates the chain detail.
      const { result: full } = await txLogRoom({ verb: "detail", hash: e.hash });
      const x = full && full.hash ? full : e;
      const lines = [];
      lines.push(`hash: ${x.hash}`);
      if (x.block != null) lines.push(`block: ${x.block}${x.blockTime ? "  (" + new Date(x.blockTime).toLocaleString() + ")" : ""}`);
      if (x.txFrom) lines.push(`from: ${x.txFrom}`);
      if (x.txTo) lines.push(`to:   ${x.txTo}`);
      if (x.fn) lines.push(`call: ${x.fn}(${x.fnArgs ? JSON.stringify(x.fnArgs) : ""})`);
      else if (x.selector) lines.push(`call: selector ${x.selector}`);
      if (x.txValue && BigInt(x.txValue) > 0n) lines.push(`value: ${fmtEth(x.txValue)}`);
      if (x.gasUsed) lines.push(`gas used: ${x.gasUsed}${x.gasPriceWei ? " @ " + x.gasPriceWei + " wei" : ""}${x.feeWei ? "  fee " + fmtEth(x.feeWei) : ""}`);
      if (x.signerChanged) lines.push("emitted: SignerIsChanged()");
      if (x.logCount != null) lines.push(`logs: ${x.logCount}${(x.transfers || []).length ? " (" + x.transfers.length + " transfer)" : ""}`);
      for (const t of x.transfers || []) {
        lines.push(`  transfer ${t.amount} of ${t.token} from ${t.from} to ${t.to}`);
      }
      if (x.txNonce != null) lines.push(`nonce: ${x.txNonce}  type: ${x.txType ?? "?"}`);
      let html = lines.join("\n");
      // Failures also ask the trace API for the inner call error (if the
      // node has one); that is the existing dig path.
      if (x.verdict === false || x.verdict === null) {
        const { result: d, error: err } = await txLogRoom({ verb: "dig", hash: x.hash });
        if (err) html += "\n\ndig failed: " + (err.message || "");
        else if (d?.notFailed) html += "\n\nthis tx did not fail";
        else if (!d?.available) html += "\n\n" + (d?.pruned ? "cause not available: node pruned this tx's state" : "cause not available: node exposes no trace API");
        else if (d.error) html += "\n\ninner call failed: " + d.error
          + (d.revertData ? "\nrevert data: " + String(d.revertData).slice(0, 200) : "");
        else html += "\n\ntrace available, but no failing frame was found.";
      }
      _txDig.set(e.hash, { open: true, html });
      out.textContent = html;
      det.disabled = false; det.textContent = "details";
    };
    row.appendChild(det);
    row.appendChild(out);
    box.appendChild(row);
  }
}

// Pending signing requests: undecided requests the worker parked after the
// confirm window closed without an answer. Review & sign reopens the
// original confirm window; Drop removes the entry.
export async function renderPendingIntents() {
  const box = $("pendingIntents");
  if (!box) return;
  const { result, error } = await pendingRoom({ verb: "list" });
  const list = result?.list || [];
  box.innerHTML = "";
  if (error) {
    box.innerHTML = `<div class="pi-empty" style="color:#888;font-size:12px;">pending list unavailable: ${error.message || ""}</div>`;
    return;
  }
  if (!list.length) {
    box.innerHTML = `<div class="pi-empty" style="color:#888;font-size:12px;">no undecided signing requests</div>`;
    return;
  }
  for (const item of list) {
    const row = document.createElement("div");
    row.style.cssText = "border:1px solid #2a2440;border-radius:6px;padding:6px 8px;margin:6px 0;font-size:12px;";
    const age = Math.max(0, Math.round((Date.now() - item.addedAt) / 1000));
    const min = Math.floor(age / 60), sec = age % 60;
    const what = item.isMessage
      ? `sign message — ${item.messagePreview || "personal_sign"}`
      : `send — to ${(item.to || "").slice(0, 10)}… value ${Number(item.value || 0) / 1e18} ETH`;
    row.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;">
        <span style="color:#fff;">${what}</span>
        <span style="color:#888;flex:none;">${min}m${String(sec).padStart(2, "0")}s ago</span>
      </div>
      <div style="color:#888;">${item.origin || "unknown origin"}</div>`;
    const btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:6px;margin-top:6px;";
    const replay = document.createElement("button");
    replay.textContent = "Review & sign";
    replay.style.cssText = "background:#6d4aff;color:#fff;border:0;border-radius:4px;padding:4px 10px;font-size:12px;cursor:pointer;flex:1;";
    replay.onclick = async () => {
      replay.disabled = true; replay.textContent = "Opening…";
      const r = await pendingRoom({ verb: "replay", id: item.id });
      if (r?.error) { replay.textContent = r.error.message || "failed"; setTimeout(() => renderPendingIntents(), 1500); }
      else { obslog("setup", "pendingReplayed", { id: item.id }); renderPendingIntents(); }
    };
    const drop = document.createElement("button");
    drop.textContent = "Drop";
    drop.style.cssText = "background:#333;color:#ccc;border:0;border-radius:4px;padding:4px 10px;font-size:12px;cursor:pointer;flex:none;";
    drop.onclick = async () => { await pendingRoom({ verb: "clear", id: item.id }); renderPendingIntents(); };
    btns.appendChild(replay); btns.appendChild(drop);
    row.appendChild(btns);
    box.appendChild(row);
  }
}

// ---- the wallet's public fields ------------------------------------------

// Every public field read on the balance page, in display order. One
// eth_call per getter per poll.
const WALLET_FIELDS = ["signer", "hdPathIndex", "blockOrigin", "stipend", "scheduleOrigin",
  "validityWindow", "maxHeightAhead", "serialRoot", "scheduleWidth", "messageSigner"];

// Last value written per field, so the poll only touches a row whose value
// changed (no flicker). Keyed on the box element too: a rebuilt scaffold
// makes a fresh #fields and stale node references would write nowhere.
const _fields = { box: null, wallet: null, nodes: {}, shadow: {} };

// The rolling text effect: a clipped window over a column of lines. On a
// change the old and new values are shown together and the column slides
// up one line (the CSS animation), then settles on the new line.
function rollPath(hp, prev, next) {
  const col = hp.querySelector ? hp.querySelector(".rollcol") : null;
  if (!col) return;
  if (prev == null) {                    // first paint — no animation
    col.innerHTML = `<span class="line">${next}</span>`;
    return;
  }
  col.innerHTML = `<span class="line">${prev}</span><span class="line">${next}</span>`;
  hp.classList.remove("sliding");
  void hp.offsetWidth;                   // restart the CSS animation
  hp.classList.add("sliding");
  const done = () => {
    hp.classList.remove("sliding");
    col.innerHTML = `<span class="line">${next}</span>`;
  };
  col.addEventListener("animationend", done, { once: true });
}

// Tooltips: what each field is, in plain language.
const FIELD_TIPS = {
  "signer": "The account currently in charge of the wallet's transactions — it signs sends and contract calls. Changes on its own as the schedule advances — one key per time window, retired automatically.",
  "messageSigner": "The address that signs serial message signatures RIGHT NOW — valid only while its window is current. It changes on its own every validityWindow blocks as the schedule advances (not tied to hdPathIndex).",
  "hdPathIndex": "Position in the wallet's committed key list that the current signer holds (0 = the first). Advances one step per lock.",
  "blockOrigin": "The block height read at deployment — the family segment of the key derivation, m/44'/60'/235711'/<blockOrigin>'/<hdPathIndex>. Two wallets from one seed get different families, so the same index names different keys.",
  "stipend": "The per-action allowance the contract pays from its own balance, so schedule signatures never need ETH of their own.",
  "scheduleOrigin": "The block the wallet was created at. Every schedule window is counted from here.",
  "validityWindow": "How long each signing key is valid: one window, one key. When the window closes the key is retired and the next one takes over.",
  "maxHeightAhead": "Break-glass ceiling: how far into the future a signature may claim to speak. Bounds expiry drift.",
  "serialRoot": "The one-line cryptographic commitment over every address in the schedule. The chain stores only this; the keys stay with you.",
  "scheduleWidth": "How many addresses the schedule pre-committed — each one is a future window's signing key, hashed into the root.",
};

// The message signer is not a contract read: it is derived from the
// mnemonic at the current window's index. (Comment kept for the record: a
// production plugin should not hold a mnemonic this way — descriptive only.)
async function deriveMsgSigner(height) {
  try {
    const m = (await chrome.storage.session.get(["softwareMnemonic"])).softwareMnemonic
      ?? (await chrome.storage.local.get(["softwareMnemonicLocal"])).softwareMnemonicLocal;
    if (!m) return "—";
    const root = ethers.HDNodeWallet.fromSeed(ethers.Mnemonic.fromPhrase(m).computeSeed());
    return root.derivePath(`${MESSAGE_LANE_ROOT}${Number(height)}`).address;
  } catch (e) { obslog("popup", "fieldRead", { field: "messageSigner", err: String(e?.message || e) }); return "—"; }
}

// The window clock: which window is current, from the chain.
async function currentWindowIndex(scheduleOrigin, validityWindow) {
  try {
    const p = await makeRpcProvider();
    const now = Number(await p.getBlockNumber());
    const bh = Number(scheduleOrigin), vw = Number(validityWindow);
    if (!Number.isFinite(now) || !(bh >= 0) || !(vw > 0)) return null;
    return { idx: Math.floor(Math.max(0, now - bh) / vw), now, bh, vw };
  } catch (e) {
    obslog("popup", "windowIndexFail", String(e?.message || e));
    return null;
  }
}

async function fieldRows(myWallet) {
  const box = $("fields");
  const sbox = $("signerFields");
  if (!box) return;
  if (_fields.box !== box || _fields.wallet !== myWallet) {
    _fields.box = box; _fields.wallet = myWallet; _fields.nodes = {}; _fields.shadow = {};
    box.innerHTML = "";
    if (sbox) sbox.innerHTML = "";
    for (const name of WALLET_FIELDS) {
      const el = document.createElement("div");
      el.className = "row";
      const LABEL = { signer: "signer (transactions)", messageSigner: "current valid message signer" };
      el.innerHTML = name === "messageSigner"
        ? `<span title="${FIELD_TIPS[name] || ""}">${LABEL[name] || name}</span><span class="v" title="${FIELD_TIPS[name] || ""}"><span class="roller" id="msgSignerVal"><span class="rollcol"><span class="line">…</span></span></span></span>`
        : name === "signer"
        ? `<span title="${FIELD_TIPS[name] || ""}">${LABEL[name] || name}</span><span class="v" title="${FIELD_TIPS[name] || ""}"><span class="roller" id="signerVal"><span class="rollcol"><span class="line">…</span></span></span></span>`
        : `<span title="${FIELD_TIPS[name] || ""}">${LABEL[name] || name}</span><span class="v" title="${FIELD_TIPS[name] || ""}">…</span>`;
      // The message signer belongs in the Signer section (below the rule);
      // the transaction wallet fields stay above it.
      (name === "messageSigner" && sbox ? sbox : box).appendChild(el);
      _fields.nodes[name] = name === "messageSigner" ? el.querySelector("#msgSignerVal")
        : name === "signer" ? el.querySelector("#signerVal") : el.querySelector(".v");
      if (name === "hdPathIndex") {
        const hp = document.createElement("div");
        hp.className = "row";
        hp.innerHTML = `<span style="color:#90ee90;" title="The derivation path of the TRANSACTION signer — the key signing sends and contract calls right now. Read-only; advancing hdPathIndex advances it.">transaction signer HDPath</span><span class="v" id="hdPathVal" style="color:#90ee90;" title="m/44'/60'/235711'/<blockOrigin>'/<hdPathIndex> — the family segment is the deploy block (blockOrigin), the last segment is the position in the committed key list. Distinct from the message lane below: messages and transactions speak with different keys.">—</span>`;
        box.appendChild(hp);
      }
      if (name === "messageSigner") {
        const hp = document.createElement("div");
        hp.className = "row";
        hp.innerHTML = `<span style="color:#90ee90;" title="The derivation path of the MESSAGE signer — the key signing serial message signatures in the CURRENT window. Read-only; the window clock advances it every validityWindow blocks.">current valid message signer HDPath</span><span class="v" style="color:#90ee90;" title="m/44'/60'/23571113'/0/<n> — the <n> is the CURRENT window index: (current block − scheduleOrigin) / validityWindow, read from the chain. Distinct from the transaction lane above: messages and transactions speak with different keys of the same schedule."><span class="roller" id="msgHdPathVal"><span class="rollcol"><span class="line">—</span></span></span></span>`;
        el.insertAdjacentElement("afterend", hp);
      }
      if (name === "signer") {
        const b = document.createElement("button");
        b.id = "copySigner"; b.title = "Copy signer";
        b.textContent = "⧉";        b.style.cssText = "background:none;border:1px solid #444;border-radius:4px;color:#9a8fd8;cursor:pointer;font-size:12px;padding:2px 6px;line-height:1;flex:none;";
        b.onclick = async () => {
          const addr = _fields.nodes.signer?.textContent?.trim();
          if (!addr || !addr.startsWith("0x")) return;
          try {
            await navigator.clipboard.writeText(addr);
            b.textContent = "✓"; setTimeout(() => { if (b.isConnected) b.textContent = "⧉"; }, 1200);
            obslog("popup", "copyAddress", { addr, which: "signer" });
          } catch (e) { obslog("popup", "copyAddressFail", String(e?.message || e)); }
        };
        el.style.cssText = "display:flex;align-items:center;gap:6px;";
        el.querySelector(".v").style.flex = "1";
        el.appendChild(b);
      }
    }
  }

  const results = await Promise.all(WALLET_FIELDS.map((name) =>
    (name === "messageSigner")
      ? null
      : provider.call({ to: myWallet, data: ethers.id(name + "()").slice(0, 10) })
          .then((raw) => {
            const [v] = ethers.AbiCoder.defaultAbiCoder().decode(
              [name === "signer" ? "address" : name === "serialRoot" ? "bytes32" : "uint256"], raw);
            return name === "stipend" ? fmtEth(v) : String(v);
          })
          .catch((e) => { obslog("popup", "fieldRead", { field: name, err: String(e?.message || e) }); return "—"; })));
  WALLET_FIELDS.forEach((name, i) => {
    const node = _fields.nodes[name];
    if (!node) return;
    if (name === "messageSigner") return; // handled in the async pass below
    if (_fields.shadow[name] === results[i]) return;
    const prev = _fields.shadow[name];
    _fields.shadow[name] = results[i];
    if (name === "signer") rollPath(node, prev, results[i]); // the signer rolls on rotation
    else node.textContent = results[i];
  });
  // The HDPath row is written from both values after the loop (reading the
  // shadow mid-loop raced the field order and showed "undefined").
  {
    const hp = document.getElementById("hdPathVal");
    const bo = _fields.shadow["blockOrigin"];
    const hd = _fields.shadow["hdPathIndex"];
    if (hp && bo != null && hd != null) hp.textContent = `m/44'/60'/235711'/${bo}/${hd}`;
  }
  // The message signer pass: window index from the chain, address derived
  // from the mnemonic. Writes the address and its HDPath together.
  {
    const node = _fields.nodes["messageSigner"];
    const hp = document.getElementById("msgHdPathVal");
    if (node) {
      const bh = _fields.shadow["scheduleOrigin"];
      const vw = _fields.shadow["validityWindow"];
      const clk = (bh != null && vw != null) ? await currentWindowIndex(bh, vw) : null;
      if (clk == null) {
        const col = node.querySelector(".rollcol");
        if (col) col.innerHTML = `<span class="line">…</span>`;
        const pcol = hp && hp.querySelector(".rollcol");
        if (pcol) pcol.innerHTML = `<span class="line">…</span>`;
      } else {
        const windowHeight = windowStartJS(clk.bh, clk.vw, clk.idx);
        const addr = await deriveMsgSigner(windowHeight);
        if (_fields.shadow["messageSigner"] !== addr) {
          const prevAddr = _fields.shadow["messageSigner"];
          _fields.shadow["messageSigner"] = addr;
          rollPath(node, prevAddr, addr);
        }
        if (hp) {
          const pathText = `m/44'/60'/23571113'/0/${windowHeight}`;
          if (_fields.shadow["messageSignerPath"] !== pathText) {
            const prev = _fields.shadow["messageSignerPath"];
            _fields.shadow["messageSignerPath"] = pathText;
            rollPath(hp, prev, pathText);
          }
        }
      }
    }
  }
}

// ---- token rows -----------------------------------------------------------

// One row per known token, shown only when its balance is > 0. Rows persist
// and are hidden/shown, so the list does not rebuild each poll.
const _tokens = { box: null, wallet: null, rows: {}, shadow: {} };
async function tokenRows(myWallet) {
  const data = ERC20_BAL + myWallet.slice(2).toLowerCase().padStart(64, "0");
  const box = $("tokens");
  if (!box) return;
  if (_tokens.box !== box || _tokens.wallet !== myWallet) {
    _tokens.box = box; _tokens.wallet = myWallet; _tokens.rows = {}; _tokens.shadow = {};
    box.innerHTML = "";
    for (const t of TOKENS) {
      const el = document.createElement("div");
      el.className = "row";
      el.style.display = "none";
      el.innerHTML = `<span>${t.sym}</span><span class="v"></span>`;
      box.appendChild(el);
      _tokens.rows[t.sym] = el;
    }
  }
  const results = await Promise.all(TOKENS.map((t) =>
    provider.call({ to: t.addr, data })
      .then((r) => {
        if (!r || r === "0x") return null; // no code on this chain
        const bal = BigInt(r);
        return bal > 0n ? fmtToken(bal, t.decimals) + " " + t.sym : null;
      })
      .catch((e) => { obslog("popup", "tokenRead", { sym: t.sym, err: String(e?.message || e) }); return null; })));
  TOKENS.forEach((t, i) => {
    const el = _tokens.rows[t.sym];
    if (!el) return;
    const v = results[i];
    if (v === null) { el.style.display = "none"; return; }
    el.style.display = "";
    if (_tokens.shadow[t.sym] === v) return;
    _tokens.shadow[t.sym] = v;
    el.querySelector(".v").textContent = v;
  });
}

// ---- the lock banner ------------------------------------------------------

// SECURED / UNLOCKED, read from the chain: the current signer's account
// nonce is the chain's word on whether it has ever sent. 0 = secured; ≥1 =
// unlocked, and the timer counts from the signer's first transaction.

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
        m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(d)}d${p2(h)}h${p2(m)}m${p2(sec)}s`;
}

const _lockShadow = { state: null, timer: null, sub: null, unlockedAt: null, unlockedBlock: null, unlockedSigner: null };

function paintLockStatus(st) {
  const el = $("lockState"), tm = $("lockTimer");
  if (!el || !tm) return;
  if (st.error || st.unlocked == null) {
    if (_lockShadow.state !== "?") { _lockShadow.state = "?"; el.textContent = "—"; el.style.color = "#aaa"; }
    const subEl = $("lockStateSub");
    if (subEl && _lockShadow.sub !== "?") { _lockShadow.sub = "?"; subEl.textContent = ""; }
    if (_lockShadow.timer !== "?") { _lockShadow.timer = "?"; tm.textContent = "lock status unavailable"; }
    return;
  }
  const state = st.unlocked ? "UNLOCKED" : "SECURED";
  const color = st.unlocked ? "#e74c3c" : "#2ecc71";
  _lockShadow.unlockedAt = st.unlockedAt ?? null;
  if (_lockShadow.state !== state) {
    _lockShadow.state = state;
    el.textContent = state;
    const banner = $("lockBanner");
    if (banner) banner.style.borderColor = color;
  }
  if (el.style.color !== color) el.style.color = color;
  // The sub-line says what the state means; the timer shows the duration.
  let sub = "";
  if (st.unlocked && st.unlockedAt) {
    sub = "the signer has spent";
  } else if (st.unlocked) {
    sub = "the signer has spent";
  } else {
    sub = st.hdPathIndex != null
      ? `signer index ${st.hdPathIndex} has not spent yet`
      : "waiting for the signer's first transaction";
  }
  const subEl = $("lockStateSub");
  if (subEl && _lockShadow.sub !== sub) { _lockShadow.sub = sub; subEl.textContent = sub; }
  let text;
  if (st.unlocked && st.unlockedAt) text = fmtDuration(Date.now() - st.unlockedAt);
  else if (st.unlocked) text = "—";
  else text = "";
  if (_lockShadow.timer !== text) { _lockShadow.timer = text; tm.textContent = text; }
}

async function readLockStatus() {
  try {
    const myWallet = await getCurrentWallet();
    if (!myWallet) return { error: { message: "no wallet" } };
    const p = await makeRpcProvider();
    const iface = new ethers.Interface(["function signer() view returns (address)"]);
    const rawSigner = await p.call({ to: myWallet, data: iface.encodeFunctionData("signer", []) });
    const signer = ethers.getAddress("0x" + rawSigner.slice(26));
    const nonce = await p.getTransactionCount(signer, "latest");
    let unlockedAt = _lockShadow.unlockedAt ?? null;
    let unlockedBlock = _lockShadow.unlockedBlock ?? null;
    if (nonce > 0 && (unlockedAt == null || _lockShadow.unlockedSigner !== signer)) {
      // Find the signer's first tx by scanning back from the head for a tx
      // FROM this signer. Note: ethers' getBlock(bn, true) still yields tx
      // HASHES — full tx objects (with .from) need raw eth_getBlockByNumber.
      const head = await p.getBlockNumber();
      const signerLc = signer.toLowerCase();
      for (let bn = head; bn >= Math.max(0, head - 500); bn--) {
        try {
          const blk = await p.send("eth_getBlockByNumber", ["0x" + bn.toString(16), true]);
          if (!blk || !blk.transactions) continue;
          const tx = blk.transactions.find((t) =>
            (typeof t === "string" ? "" : (t.from || "").toLowerCase()) === signerLc);
          if (tx) { unlockedBlock = bn; unlockedAt = blk.timestamp ? Number(blk.timestamp) * 1000 : null; break; }
        } catch { /* keep scanning */ }
      }
    }
    _lockShadow.unlockedSigner = signer;
    _lockShadow.unlockedBlock = unlockedBlock;
    return { wallet: myWallet, signer, unlocked: nonce > 0, unlockedAt, unlockedBlock };
  } catch (e) {
    return { error: { message: e?.message || String(e) } };
  }
}

async function refreshLockStatus() {
  paintLockStatus(await readLockStatus());
}

// The timer ticks off the shadow anchor without a worker round-trip.
function tickLockTimer() {
  const tm = $("lockTimer");
  if (!tm || _lockShadow.state !== "UNLOCKED" || !_lockShadow.unlockedAt) return;
  const text = fmtDuration(Date.now() - _lockShadow.unlockedAt);
  if (_lockShadow.timer !== text) { _lockShadow.timer = text; tm.textContent = text; }
}

// ---- the poll's data pass -------------------------------------------------

async function balanceData() {
  ensureBalanceScaffold();
  const myWallet = await getCurrentWallet();
  if (!myWallet) {
    obslog("popup", "balanceNoWallet", "no deployed wallet — refusing to render balance");
    return;
  }
  renderPendingIntents(); // fire-and-forget
  renderTxLog();          // fire-and-forget
  try {
    const chainName = await chainNameFromProvider();
    $("netLabel").textContent = chainName + " ETH";
    if ($("watermarkText")) $("watermarkText").textContent = chainName;
    $("wallet").textContent = myWallet;
    const balWei = await provider.getBalance(myWallet);
    $("eth").textContent = fmtEth(balWei);
    // Low-ether warning: below stipend + gas headroom. Cleared when funded.
    try {
      const stipendRaw = await provider.call({ to: myWallet, data: ethers.id("stipend()").slice(0, 10) });
      const need = BigInt(stipendRaw) + 500000n * 1000000000n;
      if (BigInt(balWei) < need) addLowEtherWarning();
      else removeLowEtherWarning();
    } catch (e) {
      obslog("popup", "underfundCheck", String(e?.message || e));
    }
    await tokenRows(myWallet);
    await fieldRows(myWallet);
  } catch (e) {
    obslog("popup", "balanceReadFailed", String(e?.message || e));
    $("eth").textContent = "error";
  }
}

function addLowEtherWarning() {
  if (document.getElementById("lowEthWarn")) return; // idempotent (poll re-reads)
  const warn = document.createElement("div");
  warn.id = "lowEthWarn";
  warn.className = "row";
  warn.style.cssText = "border:1px solid #d73a49;border-radius:6px;padding:6px 8px;margin-top:6px;background:#2d1216;color:#ffb3ba;font-size:11px;";
  warn.innerHTML = `<span>\u26A0 Your wallet is low on ether</span>
    <div style="grid-column:1/-1;margin-top:4px;">Fund it now to avoid needing to rehabilitate your wallet.</div>`;
  $("tokens").before(warn);
}

function removeLowEtherWarning() {
  document.getElementById("lowEthWarn")?.remove();
}

// ---- the button set -------------------------------------------------------

// Placement: the destructive button at the top, Send at the bottom.
// data-balbtn marks every button the balance mode owns, so a re-entry can
// clear the previous set before adding a new one.
export function addTopButton(label, onclick) {
  const btn = document.createElement("button");
  btn.textContent = label;
  const destructive = label === "Disconnect" || label === "Delete software wallet";
  const bg = destructive ? "#c0392b" : "#333";
  const fg = destructive ? "#fff" : "#ccc";
  btn.style.cssText = `width:100%;margin-bottom:10px;padding:7px;border:0;border-radius:6px;background:${bg};color:${fg};font-size:12px;cursor:pointer;`;
  btn.dataset.balbtn = "1";
  btn.onclick = onclick;
  document.body.insertBefore(btn, document.body.firstChild);
}

export function addFootButton(label, onclick, opts = {}) {
  const btn = document.createElement("button");
  btn.textContent = label;
  const color = opts.accent ? "#6d4aff" : "#222";
  const textColor = opts.accent ? "#fff" : "#9a8fd8";
  btn.style.cssText = `width:100%;margin-top:10px;padding:7px;border:0;border-radius:6px;background:${color};color:${textColor};font-size:12px;cursor:pointer;`;
  btn.dataset.balbtn = "1";
  btn.onclick = onclick;
  document.body.appendChild(btn);
}

// The assembled balance page. One entry point wires the buttons, the 6s
// balance poll, the 1s lock timer, and the Lock button.
// hooks: { onSend, onConnectLedger, onDisconnect }.
export async function enterBalanceMode(hooks, _onConnectLedger, _onDisconnect, lane) {
  await balanceData();
  // Clear any previous button set (a second entry must not double them).
  document.querySelectorAll("[data-balbtn]").forEach((b) => b.remove());
  const isLedgerLane = lane === "ledger" || (lane !== "software" && !hasSoftwareDevice());
  addTopButton(isLedgerLane ? "Disconnect" : "Delete software wallet", hooks.onDisconnect);
  // The SerialSigner demo (software lane only: the ledger refuses its
  // signing method): opens the serial dapp aimed at this wallet.
  if (!isLedgerLane) {
    const demo = document.createElement("button");
    demo.dataset.balbtn = "1";
    demo.textContent = "Test the SerialSigner protocol";
    demo.style.cssText = "width:48%;margin-bottom:10px;padding:7px;border:0;border-radius:6px;background:#333;color:#9a8fd8;font-size:12px;cursor:pointer;display:inline-block;";
    demo.onclick = async () => {
      const w = await getCurrentWallet();
      const q = w ? `?wallet=${w}` : "";
      chrome.tabs.create({ url: `https://kayagoban.github.io/succession-connect/serial.html${q}`, active: true });
    };
    const del = document.querySelector("[data-balbtn]");
    if (del) {
      del.style.width = "48%";
      del.style.display = "inline-block";
      del.style.marginRight = "2%";
      document.body.insertBefore(demo, del.nextSibling);
    } else {
      document.body.insertBefore(demo, document.body.firstChild);
    }
  }
  // Send lives in the scaffold's #sendSlot, between the fields and the
  // pending list.
  {
    const btn = document.createElement("button");
    btn.textContent = "Send";
    btn.style.cssText = "width:50%;margin:12px 0;padding:7px;border:0;border-radius:6px;background:#6d4aff;color:#fff;font-size:13px;cursor:pointer;display:block;";
    btn.dataset.balbtn = "1";
    btn.onclick = hooks.onSend;
    $("sendSlot")?.appendChild(btn);
  }
  // Set Stipend sits beside Send: one signed call changes the per-action
  // allowance the contract pays the next signer.
  if (hooks.onSetStipend) {
    const btn = document.createElement("button");
    btn.textContent = "Set Stipend";
    btn.style.cssText = "width:50%;margin:0 0 12px;padding:7px;border:0;border-radius:6px;background:#3a3555;color:#ddd;font-size:13px;cursor:pointer;display:block;";
    btn.dataset.balbtn = "1";
    btn.title = "Change the per-action allowance the contract pays the next signer.";
    btn.onclick = hooks.onSetStipend;
    $("sendSlot")?.appendChild(btn);
  }
  // The balance poll (#eth is the lifetime marker; a stop is returned).
  enterBalanceMode._timerStop?.();
  enterBalanceMode._timerStop = pagePoll("eth", async () => {
    await balanceData();
    await refreshLockStatus();
    return false;
  }, { ms: 6000 });
  // The lock timer ticks every second off its shadow anchor.
  enterBalanceMode._tickStop?.();
  clearInterval(enterBalanceMode._tickId);
  enterBalanceMode._tickId = setInterval(tickLockTimer, 1000);
  enterBalanceMode._tickStop = () => clearInterval(enterBalanceMode._tickId);
  // The Lock button: worker room → confirm window → lockPending.
  const lockBtn = $("lockBtn");
  if (lockBtn) {
    lockBtn.onclick = async () => {
      lockBtn.disabled = true;
      lockBtn.textContent = "Opening…";
      try {
        const r = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ method: "lockRequest" }, (res) => {
            if (chrome.runtime.lastError) return resolve({ error: { message: chrome.runtime.lastError.message } });
            resolve(res || {});
          });
        });
        if (r?.error) throw new Error(r.error.message || String(r.error));
        obslog("setup", "lockRequested", { hash: r?.result ?? null });
        await refreshLockStatus();
      } catch (e) {
        obslog("setup", "lockRequestFailed", String(e?.message || e));
      } finally {
        lockBtn.disabled = false;
        lockBtn.textContent = "Lock";
      }
    };
  }
  await refreshLockStatus();
}

// Bare balance for non-toolbar surfaces (the confirm window with nothing
// pending): scaffold + data, no buttons.
export async function balanceDataBare() {
  await balanceData();
}
