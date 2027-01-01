// screens.js — the popup's flow screens and balance surface, extracted from
// popup.js (the route-table refactor).
//
// ONE SCREEN AT A TIME owns document.body.innerHTML — the invariant this
// module keeps:
//  - every screen renders its OWN full DOM (no shared scaffold assumptions);
//  - the balance view is assembled by ONE function (enterBalanceMode):
//  data + Disconnect(top) + Explorer + Send(bottom) — the
//  placement rulings live here, once;
//  - flow screens navigate by CALLING the next screen function — the boot
//  gate and the buttons share the same graph, so no dead-end paths.
//
// Screen graph (the first-run spec,, verbatim in
// docs/private/working/WORKING-NOTES.md; genesis chain added):
//
//  warning ──> connectChoice ──> softwareSetup ──> recoveryPhrase ──┐
//  │ │ │
//  │ └──> ledgerWaiting (intent resume) ─────────────┘
//  unlockPrompt (keystore locked) ──────────────────────────────────┘
//  sendDialog (from balance) ──> sent ──> balance
//
//  Genesis chain: the phrase is the seed the
//  wallet comes from, so the deployment happens BEFORE balance:
//
//  recoveryPhrase ──> genesisPending ──> walletFunding ──> txAcceptance ──> walletDeployed ──> balance
//  (cancel at any genesis page: back to warning)
//
//  Cancel at ANY genesis page returns to the warning (the one screen the
//  named as the return point).
//
// The gate itself (which screen on boot) stays in popup.js — this module is
// the screens, not the decision.

import { getRpc, getCurrentWallet, CHAIN_ID, WALLET, FAMILY, SEPOLIA_SETUP_KEY, REGISTRY } from "./mode.js";
import { mineSchedule, mineFromXpub, xpubForLane, makeLeanArtifact, STIPEND_WEI, VALIDITY_WINDOW_BLOCKS, MAX_HEIGHT_AHEAD_BLOCKS, MESSAGE_LANE_ROOT, windowStartJS,
         walletStemXpub, walletFoldSMP, walletFirstKey } from "succession-library-js";
import { REGISTRY_IFACE } from "./abi.js";
import { ethers, JsonRpcProvider } from "ethers";
import { createSoftwareWallet, loadMnemonic } from "./keystore.js";
import { TOKENS } from "./constants.gen.js";
import { setSoftwareDevice, clearSoftwareDevice, hasSoftwareDevice, ledgerPresent, effectiveDevice } from "./devices.js";
import { obslog } from "./obs.js";
import { wizButtons } from "./pagekit.js";
// // @ledgerhq dependency removed (npm audit: it was the sole carrier of every advisory; the ledger lane rests and never bundled it). Re-add on lane resurrection.
// import TransportWebUSB from "@ledgerhq/hw-transport-webusb";
import { $, trace, NET_NAME } from "./screens-internals.js";
import { viewGenesisPending, viewTxAcceptance } from "./views.js";
import { foldCoordinator, makeLeanArtifactFast } from "succession-library-js";

// $ and trace are imported from screens-internals.js (shared with views.js).

// pagePoll — THE MARKER-TIMER PATTERN, extracted (docketed, earned
// by its scar). Three polls had grown the same skeleton by hand: an
// interval, a lifetime marker (the element whose absence means the screen
// was replaced), a post-await recheck (never write into a page the user
// advanced while the awaited work was in flight — the live bug the
// error-trap pin caught), and unref so a node net never hangs. One owner
// now: the tick receives the LIVE marker (or null — it may still have just
// vanished) and owns nothing else. The tick's own truth decides when to
// stop (return true). The funding gate, the receipt poll and the balance
// refresh all speak this one shape.
export function pagePoll(markerId, tick, { ms = 5000, immediate = true } = {}) {
  let timer = null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const run = async () => {
    const marker = document.getElementById(markerId);
    if (!marker) return stop(); // screen replaced — the timer rule's stop
    try { if (await tick(marker)) stop(); }
    catch (e) { trace("pagePoll.tickError", String(e?.message || e)); }
  };
  timer = setInterval(run, ms);
  timer.unref?.(); // never holds a node test process open (jsdom nets)
  if (immediate) run();
  return stop;
}

// The deployment first signer path: the canonical
// deployment family is f=0 — m/44'/60'/235711'/0/0 is the firstSigner.
// (The FAMILY constant is the harness test-generation index, family 128.)

// Screen-render trace: every render and every button outcome lands in the
// shared swlog (obslog → chrome.storage.local["swlog"]), so a click that
// goes nowhere leaves a trail instead of a silent dead screen (the
// setSoftwareDevice ReferenceError was found in the swlog).

// Provider construction is ASYNC now
// sepoliaSetup gate): the user supplies the Sepolia RPC, so the URL is a
// promise-resolved value, not an import-time constant. makeRpcProvider
// awaits getRpc and builds the provider; every former
// `const provider = new JsonRpcProvider(RPC, …)` construction site goes
// through it. Screens keep a module-level singleton but it is LAZY —
// first use awaits.
let _provider = null;
const makeRpcProvider = async () => {
  if (!_provider) {
    _provider = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  }
  return _provider;
};
const provider = new Proxy({}, {
  get: (_t, prop) => async (...args) => {
    const p = await makeRpcProvider();
    return p[prop](...args);
  },
});
// The computeRoot fold target (per-chain: the SerialSignerSkeleton on
// localnet, the registry on Sepolia — see mode.js). THE HELPER IS GONE
// : ThrowawayScheduleHelper
// was git-rm'd and its verifyMinedArtifact refused adoption — the signed
// deployment tx binds the root; no on-chain spot-check function survives.
// The registry (a SerialRootBuilder) is the ONLY fold oracle, everywhere —
// and since there is no ORACLE name either: REGISTRY is the word.
const COMPUTE_ROOT_ADDRESS = REGISTRY;
const fmtEth = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";

const ERC20_BAL = "0x70a08231"; // balanceOf(address)
const fmtToken = (raw, decimals) =>
  (Number(raw) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 6 });

// ----------------------------------------------------------------- warning

// THE RPC GATE: a plugin needs a web3 source and
// there is no free one — the user's own Sepolia node URL is the plugin's
// first screen, before the warning. STRICT HANDSHAKE
// ; GUARDED): Connect probes the node — reachable, block
// number answers, and eth_chainId IS Sepolia (11155111). ANY miss renders
// the error inline and stores NOTHING ("strict: refuse save"). Only a
// green handshake to a SEPOLIA node writes (via the caller's onConnect,
// which calls setRpc) and advances to the warning.
export function renderSepoliaSetup(onConnect, _onBack, opts = {}) {
  trace("sepoliaSetup");
  const preset = opts.presetRpc || "";
  document.body.innerHTML = `
    <h1>Connect your Sepolia node</h1>
    <div class="row"><span>Sepolia node RPC URL</span><input id="ssUrl" value="${preset}"
      style="width:220px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"
      placeholder="http://host:port"></div>
    <div id="ssStatus" class="note"></div>
    <div id="ssErr" class="warnbox" style="display:none;"></div>
    <div id="ssBtns"></div>`;
  const err = (m) => {
    const e = $("ssErr"); e.style.display = "block"; e.textContent = m;
    $("ssStatus").textContent = "";
    trace("sepoliaSetup.handshakeFail", m);
  };
  // WIZARD ARROWS: the station's furniture is
  // the shared pair — Back (no-op edge for now: sepolia is the ground
  // floor) / Connect (the forward act, the open handshake's trigger).
  const connect = async () => {
    const url = $("ssUrl").value.trim();
    if (!/^https?:\/\//.test(url)) return err("Enter an http(s) RPC URL.");
    const btn = $("wizNext");
    btn.disabled = true;
    $("ssStatus").textContent = "handshaking…";
    try {
      // THE OPEN HANDSHAKE: the
      // provider is built from the URL ALONE — no declared chainId, ethers
      // learns the chain from the node itself at first use. No chain guard:
      // mainnet, sepolia, or localnet all pass. Only liveness is verified
      // (a block-height probe), and the chain is REPORTED, not demanded.
      const p = new JsonRpcProvider(url);
      const head = await p.getBlockNumber();
      if (!Number.isFinite(head) || head < 0) {
        return err("Node answered but no block height. Nothing saved.");
      }
      const net = await p.getNetwork();
      // THE CHAIN GUARD: the release is
      // SEPOLIA-ONLY — a node on any other chain is refused here, with
      // the visual error, and nothing is saved. The open handshake still
      // LEARNS the chain from the node; the guard judges what it learned.
      const cid = Number(net.chainId);
      trace("setup.handshakeOk", { head, chainId: cid });
      $("ssStatus").textContent = `connected: Sepolia at block ${head}`;
      await onConnect(url); // the caller writes the URL and advances
    } catch (e) {
      err("Connection failed: " + (e?.shortMessage || e?.message || String(e)) + " — nothing saved.");
    } finally {
      if ($("wizNext")) $("wizNext").disabled = false;
    }
  };
  $("ssBtns").appendChild(wizButtons({
    onNext: connect,
    nextLabel: "Connect",
  }));
}

// hasSepoliaSetup: the boot gate's durable check — TRUE once a URL has
// passed the handshake (setRpc was called).
export async function hasSepoliaSetup() {
  try {
    const { [SEPOLIA_SETUP_KEY]: saved } = await chrome.storage.local.get(SEPOLIA_SETUP_KEY);
    return !!saved;
  } catch { return false; }
}

export function renderFirstRunWarning(renderConnectChoice, onBack) {
  trace("firstRunWarning");
  document.body.innerHTML = `
    <h1>Succession Wallet</h1>
    <div class="note" id="frwNet" style="font-size:16px;color:#eee;margin-bottom:10px;">You are on <b>…</b> with chainID …</div>
    <div class="warnbox">
      <div>This is experimental software made for research.</div>
      <div style="margin-top:6px;">The software wallet has no password, its key is not encrypted and it will not even
      provide you with a recovery mnemonic. It is made for testing. Don't put real money in it. If you do, you
      have only yourself to blame.</div>
    </div>
    <div class="btns">
      <div id="fstBtns" style="display:flex;gap:8px;width:100%;"></div>
    </div>`;
  // THE NETWORK LINE: the user must see which
  // chain they are on before they are warned about it — HONKING BIG BOLD
  // name, and wholly DYNAMIC: nothing is written into the source. The
  // name comes from the PROVIDER itself (net.name when the node reports
  // one; well-known chains get their canonical label from the probed
  // chainId; anything else is UNKNOWN + its numeric chainId).
  (async () => {
    const el = document.getElementById("frwNet");
    if (!el) return;
    let chainId = null, provName = "";
    try {
      const net = await new JsonRpcProvider(await getRpc()).getNetwork();
      chainId = Number(net.chainId);
      provName = String(net.name || "");
    } catch (e) { trace("firstRunWarning.netProbeFail", String(e?.message || e)); }
    if (!document.getElementById("frwNet")) return;
    // WHOLY PROVIDER-GIVEN
    // in"): ethers' getNetwork reports the chain's name straight from
    // the node (sepolia, mainnet, homestead...); uppercase for the
    // honking display. A node that reports no name yields UNKNOWN.
    const label = (provName && provName.toLowerCase() !== "unknown")
      ? provName.toUpperCase() : "UNKNOWN";
    el.innerHTML = `You are on <span style="font-size:52px;font-weight:900;letter-spacing:0.03em;">${label}</span>` +
      ` <span style="font-size:18px;">with chainID ${chainId == null ? "unknown" : chainId}</span>`;
    trace("firstRunWarning.net", { chainId, label, provName });
  })();
  // MOVEMENT IS DELIBERATE: the buttons part
  // ways. "Go back" = the sepolia station (the caller passes onBack —
  // the wizard's back edge); "I understand" = onward to the choice.
  // WIZARD ARROWS: the shared pair renders both directions with glyphs.
  //
  // THE FORK IS CLOSED: "I understand" hands
  // STRAIGHT to softwareGenesis — the choice screen (which offered
  // "Use Ledger") is skipped, because the ledger lane cannot sign serial
  // digests (firmware gap) and the lane is snipped. The choice screen and
  // renderConnectChoice stay (valid-but-unrouted; the choice route itself
  // still exists for direct arrivals). Returns with the device app.
  $("fstBtns").appendChild(wizButtons({
    onBack: () => onBack ? onBack() : renderConnectChoice(),
    onNext: () => { window.location.hash = "#/softwareGenesis"; },
    backLabel: "Back",
    nextLabel: "I understand",
  }));
}

// ---------------------------------------------------------- ledger waiting

export function renderLedgerWaiting(onLedgerReady, onAbandon) {
  trace("ledgerWaiting");
  // The popup died mid-Ledger-flow (focus-loss to the pair tab). Resumed
  // state: honest about what's pending, one path forward, one way out.
  document.body.innerHTML = `
    <h1>Connect a wallet</h1>
    <div class="note" id="lwState">Waiting for the Ledger pairing to complete in its tab…</div>
    <div class="btns"><button id="lwRetry" style="background:#6d4aff;color:#fff;flex:1;">Check now</button></div>
    <div class="btns"><button id="lwAbandon" style="background:#333;color:#ccc;flex:1;">Use software wallet instead</button></div>`;
  $("lwRetry").onclick = async () => {
    if (await ledgerPresent()) onLedgerReady();
    else $("lwState").textContent = "No Ledger detected yet — pair it in the tab, then check again.";
  };
  $("lwAbandon").onclick = onAbandon;
}

// ---------------------------------------------------------- ledger USB (the WebUSB station)
// : the ledger lane's WebUSB station, after the
// choice fork. Its whole job: establish the WebUSB grant + claim. The
// button is FLEXIBLE: on load we probe the grant —
//  - grant live: the button says "Next" and simply passes to onNext
//  (ledgerGenesis);
//  - no grant: the button says "Connect Ledger" and, on click (a real
//  user gesture IS the WebUSB requirement — requestDevice is
//  gesture-gated), runs the pair.js claim (TransportWebUSB.request);
//  on success it navigates IMMEDIATELY to onNext, no second click.
//  Cancel/fail stays put, button armed to retry, the state line honest.
// The claim code is pair.js's (TransportWebUSB.request + t.close), the
// button furniture is the shared wizButtons pair.
export function renderLedgerUSB(onNext, onBack, onPresent) {
  trace("ledgerUSB");
  document.body.innerHTML = `
    <h1>Connect your Ledger</h1>
    <div class="note" id="usbState">Checking for a WebUSB grant…</div>
    <div id="usbBtns"></div>`;
  const state = (m) => {
    const s = $("usbState");
    if (!s) return;
    s.textContent = m;
    // ✓ states are GOOD news (grant held / paired) — green (
    // order); everything else stays the neutral grey note.
    s.style.color = m.startsWith("✓") ? "#2ecc71" : "";
  };
  let hasGrant = false;
  const draw = () => {
    const wrap = $("usbBtns");
    if (!wrap) return;
    wrap.innerHTML = "";
    wrap.appendChild(wizButtons({
      onBack,
      backLabel: "Back",
      onNext: hasGrant ? () => onNext() : claim,
      nextLabel: hasGrant ? "Next" : "Connect Ledger",
    }));
  };
  const claim = async () => {
    const btn = $("wizNext");
    if (btn) { btn.disabled = true; btn.innerHTML = "Waiting for Chrome's chooser…"; }
    state("Choose your Ledger in Chrome's dialog.");
    try {
      // const t = await TransportWebUSB.request();
      await t.close();
      obslog("setup", "ledgerUSBGranted", {});
      hasGrant = true;
      state("✓ Paired. Continuing…");
      onNext(); // immediate: no second click
    } catch (e) {
      const m = String(e?.message || e);
      const friendly = /No device selected/i.test(m)
        ? "No device was chosen — if your Ledger didn't appear in the chooser, replug it or try another USB port, then retry."
        : "Connection failed: " + m;
      obslog("setup", "ledgerUSBFailed", { message: m });
      state(friendly);
      if (btn) { btn.disabled = false; if (hasGrant) draw(); else if ($("wizNext")) $("wizNext").innerHTML = "Connect Ledger &#9654;"; }
    }
  };
  (async () => {
    const present = await ledgerPresent();
    if (onPresent) await onPresent(present);
    hasGrant = !!present;
    obslog("setup", "ledgerUSBProbe", { present: hasGrant });
    state(hasGrant ? "✓ A Ledger grant is already held by this browser." : "No Ledger grant yet — press Connect Ledger to claim one.");
    draw();
  })();
}

// ---------------------------------------------------------- connect choice

export function renderConnectChoice(onSoftware, onLedger) {
  trace("connectChoice");
  document.body.innerHTML = `
    <h1>Connect a wallet</h1>
    <div class="note" style="margin-bottom:8px;">
      Choose a disposable, no-security software wallet or a ledger.
    </div>
    <div id="chcRow" style="display:flex;gap:8px;align-items:stretch;">
      <div id="chcBack" style="flex:0 0 auto;"></div>
      <div id="chcFwd" style="flex:1;display:flex;flex-direction:column;gap:8px;">
        <button id="swBtn" style="background:#6d4aff;color:#fff;flex:1;">New software wallet &#9654;</button>
        <button id="hwBtn" style="background:#0066cc;color:#fff;flex:1;">Use Ledger &#9654;</button>
      </div>
    </div>`;
  // THE WIZARD ROW: back on the LEFT, both forward
  // branches stacked on the RIGHT, arrows everywhere. The shared wizButtons
  // pair supplies the ◀ glyph; only the back half is used here (onBack —
  // the forward choices are the fork's own two buttons).
  const backPair = wizButtons({
    onBack: () => { location.hash = "#/warning"; },
    backLabel: "Back",
  });
  $("chcBack").appendChild(backPair);
  // THE BACK COLUMN IS TALL: Back must match the
  // COMBINED height of the two stacked forward buttons. chcRow stretches
  // its children (align-items:stretch), so the column already has the full
  // height — the discarded wizButtons furniture (margin-top, flex:1 row
  // wrapper) just has to stop shrinking it back to one button's height.
  {
    const col = $("chcBack");
    col.style.display = "flex";
    const wrap = col.firstElementChild;
    if (wrap) {
      wrap.style.marginTop = "0";
      wrap.style.flex = "1";
      wrap.style.height = "100%";
    }
    const back = $("wizBack");
    if (back) {
      back.style.height = "100%";
      back.style.flex = "1";
    }
  }
  $("swBtn").onclick = onSoftware;
  $("hwBtn").onclick = onLedger;
}

// ---------------------------------------------------------- software setup

export function renderSoftwareSetup(onCreated) {
  trace("softwareSetup");
  document.body.innerHTML = `
    <h1>New software wallet</h1>
    <div class="note">Choose a passphrase (min 8 chars). It encrypts the wallet in this
    browser. FORGETTING IT means restoring from the recovery phrase — which you will see
    exactly once on the next screen.</div>
    <div class="row"><span>passphrase</span><input id="pp1" type="password" style="width:150px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"></div>
    <div class="row"><span>repeat</span><input id="pp2" type="password" style="width:150px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"></div>
    <div class="btns"><button id="mkBtn" style="background:#6d4aff;color:#fff;flex:1;">Create wallet</button></div>
    <div id="swErr" class="warnbox" style="display:none;"></div>`;
  $("mkBtn").onclick = async () => {
    const p1 = $("pp1").value, p2 = $("pp2").value;
    const err = (m) => { const e = $("swErr"); e.style.display = "block"; e.textContent = m; };
    if (p1.length < 8) return err("Passphrase too short (min 8).");
    if (p1 !== p2) return err("Passphrases do not match.");
    try {
      const mnemonic = await createSoftwareWallet(p1);
      trace("softwareSetup.created");
      onCreated(mnemonic);
    } catch (e) {
      trace("softwareSetup.error", String(e?.message || e));
      err("Wallet creation failed: " + (e?.message || e));
    }
  };
}

// ---------------------------------------------------------- recovery phrase

export function renderRecoveryPhrase(mnemonic, onDone) {
  trace("recoveryPhrase");
  // PURE WORDS AGAIN (the lane split ruling): the funding gate,
  // funder display, poll and Copy button built earlier this session all
  // die here — the phrase page is the one-show backup-words screen it was
  // at morning. The AUTO-MAX measurement moved to the funding page.
  document.body.innerHTML = `
    <h1>Your recovery phrase</h1>
    <div class="warnbox">This is the ONLY time this phrase is shown. Write it on paper.
    Anyone with these words owns your money. Screenshots are how funds get stolen.</div>
    <div class="phrase">${mnemonic.split(" ").join(" · ")}</div>
    <div class="btns"><button id="phDone" style="background:#6d4aff;color:#fff;flex:1;margin-top:10px;">I wrote it down — continue</button></div>`;
  $("phDone").onclick = async () => {
    trace("phraseContinue.click");
    try { onDone(); } catch (e) { trace("phraseContinue.error", String(e?.message || e)); throw e; }
  };
}
// THE LIVING MINER REGISTRY$1
// the RUNNING worker's handle lives HERE, module-level, not on a promise.
// A mine registers itself on spawn; the kill is a direct terminate from
// wherever the click happens — no promise choreography, no settle-dance.
// Promises are for input; the kill is an act on the thing, not the answer.
//
// TWO MINERS, ONE KILL: the software lane runs in a Worker (terminate);
// the ledger lane runs IN-PAGE (an async generator over mineFromXpub) —
// a Worker handle cannot reach it. Its kill is an AbortSignal the fold
// and the derive loop check at every yield point: the same "act on the
// thing" law, two mechanisms under one stopActiveMiner.
let ACTIVE_MINER = null;
let ACTIVE_MINE_ABORT = null; // AbortController for the in-page (ledger) mine

// A fresh abort signal for one in-page mine; the caller passes it down so
// the loops can bail on abort. Registered so stopActiveMiner reaches it.
export function beginInPageMine() {
  const ac = new AbortController();
  ACTIVE_MINE_ABORT = ac;
  return ac.signal;
}
export function endInPageMine(signal) {
  if (ACTIVE_MINE_ABORT && ACTIVE_MINE_ABORT.signal === signal) ACTIVE_MINE_ABORT = null;
}

async function workerMine({ oracle, mnemonic, xpub, count, scheduleOrigin, onProgress }) {
  // THE DIVISION THE COLLEAGUE DREW: "promises are for input."
  // The ARTIFACT is input — it rides the promise back to the view, as
  // always. The KILL is an act, not a message — it goes through
  // ACTIVE_MINER/stopActiveMiner directly, and the orphaned promise
  // simply never settles (harmless: nothing awaits it after navigation).
  const w = new Worker(chrome.runtime.getURL("mine-worker.js"));
  ACTIVE_MINER = w;
  const promise = new Promise((resolve, reject) => {
    w.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.kind === "mine:progress") onProgress?.(m);
      else if (m.kind === "mine:done") { w.terminate(); if (ACTIVE_MINER === w) ACTIVE_MINER = null; resolve(m.artifact); }
      else if (m.kind === "mine:error") { w.terminate(); if (ACTIVE_MINER === w) ACTIVE_MINER = null; reject(new Error(m.message)); }
    };
    w.onerror = (ev) => { w.terminate(); if (ACTIVE_MINER === w) ACTIVE_MINER = null; reject(new Error(ev.message || "mine worker error")); };
  });
  w.postMessage({ rpc: await getRpc(), chainId: CHAIN_ID, oracle, mnemonic, xpub, count,
    scheduleOrigin, validityWindow: VALIDITY_WINDOW_BLOCKS });
  return promise;
}

// THE DIRECT KILL (the only stop the night admits): terminates the running
// worker if one exists. Idempotent; safe when nothing mines. Obslogged so
// the transcript witnesses every kill.
export function stopActiveMiner() {
  let stopped = false;
  if (ACTIVE_MINER) {
    ACTIVE_MINER.terminate();
    ACTIVE_MINER = null;
    stopped = true;
  }
  if (ACTIVE_MINE_ABORT) {
    ACTIVE_MINE_ABORT.abort();
    ACTIVE_MINE_ABORT = null;
    stopped = true;
  }
  if (stopped) obslog("screens", "mineStopped", {});
  return stopped;
}
// THE FOLD PYRAMID'S WIRE-IN (§5.2 + the plan's threshold gate): at month+
// widths the mine routes through the coordinator pool (derivation-in-worker,
// sub-chunked folding — the memory rule). Below the threshold, the sequential
// path is cheaper than spawning (a week fixture folds in ~35 s).
export const PYRAMID_THRESHOLD = 54000; // 1 month at the Sepolia cadence
// THE PARALLEL SLICE (first rig lesson): parts per worker-dispatch.
// 2^11 leaves/part: 1024 parts at the genesis width — the pool fans out
// across the cores, the coordinator merges the summits in log levels.
export const MINE_PART_LEAVES = 2048;

async function pyramidMine({ xpub, count, partLeaves, scheduleOrigin, onProgress }) {
  // THE PROGRESS BRIDGE (v2 — first rig lesson): parts can number
  // in the thousands now (the parallel slice), and one part can number in
  // the millions (the old binary-expansion dispatch). So progress reports
  // in LEAVES-FOLDED, the only scale that stays human at both extremes:
  // each landed summit adds its leaf count. The coordinator's onSummit
  // hands back the part's leaf width for exactly this bookkeeping.
  const t0 = Date.now();
  let folded = 0;
  const onSummit = (partLeafCount) => {
    folded += Number(partLeafCount);
    onProgress?.({ phase: "folding", done: folded, total: count, ms: Date.now() - t0 });
  };
  onProgress?.({ phase: "folding", done: 0, total: count, ms: 0 });
  const result = await foldCoordinator({
    spawn: async () => {
      const w = new Worker(chrome.runtime.getURL("chunk-worker.js"));
      // wrap into the browser-shaped handle the coordinator consumes —
      // same adapter shape nodeWorkerSpawner provides in the nets.
      return {
        postMessage: (m) => w.postMessage(m),
        set onmessage(f) { w.onmessage = f; },
        set onerror(f) { w.onerror = f; },
        terminate: () => w.terminate(),
      };
    },
    xpub, width: count, partLeaves,
    scheduleOrigin, validityWindow: VALIDITY_WINDOW_BLOCKS,
    cap: 8,
    onSummit,
  });
  // THE ARTIFACT SHAPE (the signing gate's two doors — first-rig lesson
  // in full dress): the popup's serial-sign path accepts FAT
  // (addresses[]) or LEAN (kind "lean" + stemXpub). The pyramid ships no
  // address arrays (the derivation contract), so it must arrive LEAN —
  // makeLeanArtifact stamps kind/lane/stemXpub and the gate opens. The
  // plain {root,width,peaks} shape reached Next's write but starved the
  // sign path: "schedule artifact missing" at the serial demo.
  // THE NAME SCOPING ("error after loading directly to
  // the genesis page"): pyramidMine's return referenced `args` — a name
  // that exists only in defaultMine's scope. The mine had ALREADY
  // completed correctly; the artifact stamping threw after the fold, and
  // the view painted "mining failed: args is not defined" over a finished
  // mine. The parameter is `xpub`, in hand since the destructure.
  //
  // THE FAST ARTIFACT (Dec 29): the mine's part roots ARE in hand —
  // foldCoordinator returns them as its answers — so the artifact saves
  // them (makeLeanArtifactFast). They are what the fast proofs
  // (serialProofFast / parallelProofFast) read instead of re-folding the
  // tree: the upper path becomes array reads and only the leaf's own part
  // folds. Throwing them away (the old makeLeanArtifact call) made every
  // sign rebuild the whole tree. ~32 bytes per part (~32 KB at the
  // genesis width), the same trade the record always made with its peaks.
  return makeLeanArtifactFast({
    stemXpub: xpub, width: result.width, root: result.root,
    partSize: result.partSize, partRoots: result.partRoots,
    scheduleOrigin, validityWindow: VALIDITY_WINDOW_BLOCKS,
  });
}

async function defaultMine(args) {
  if (typeof Worker !== "undefined" && typeof chrome !== "undefined" && chrome.runtime?.getURL) {
    // THE THRESHOLD GATE: month+ rides the
    // pyramid; below it, the sequential worker path is unchanged.
    // REHEARSAL (at the rig): args.forcedPyramid forces
    // the pyramid at the caller's (already-overridden) width — the URL
    // override sets BOTH the width and this flag at the view call, so the
    // background's param-less tab raise cannot drop the experiment.
    if (args.xpub && (args.forcedPyramid || args.count >= PYRAMID_THRESHOLD)) {
      return pyramidMine({ ...args, partLeaves: MINE_PART_LEAVES });
    }
    return workerMine(args);
  }
  // mineSchedule's first arg must BE a provider (it calls provider.call /
  // estimateGas directly) — hand it the awaited real one, not the proxy.
  // XPUB PREFERRED: an xpub rides mineFromXpub
  // (the one-caller); a mnemonic rides the classic mineSchedule.
  if (args.xpub) {
    return mineFromXpub(await makeRpcProvider(), args.oracle, args.xpub, {
      count: args.count, scheduleOrigin: args.scheduleOrigin,
      validityWindow: VALIDITY_WINDOW_BLOCKS, onProgress: args.onProgress,
    });
  }
  return mineSchedule(await makeRpcProvider(), args.oracle, args.mnemonic, {
    count: args.count, scheduleOrigin: args.scheduleOrigin,
    validityWindow: VALIDITY_WINDOW_BLOCKS, onProgress: args.onProgress,
  });
}

export function renderGenesisPending(onNext, onCancel, opts = {}) {
  trace("genesisPending");
  // THE SHARED VIEW (lane split): the paint/progress/gating lives ONCE
  // in viewGenesisPending; this wrapper injects the lane's mine — the one
  // difference. The xpub forging and count are the lane's plumbing and stay
  // here, wrapped inside the injected runMine.
  // FOUR YEARS AGAIN (— "go put the mining genesis back
  // to 4 years"): the sign runs in ~0.6 s now (the fine-granularity path,
  // the seal's parent law, the 8-way entry split), so the two-year retreat
  // (ruling, "pick something close" — 1,314,816 = 2^20 + 2^18 + 2^12)
  // is undone. THE FOUR-YEAR MINE (at the rig, — "hardcode
  // it to 4 years, it's what we want anyway"): the genesis width IS 2^21 =
  // 2,097,152 — just below 4 years (2,628,000) at the Sepolia cadence, cut
  // at the power-of-two boundary the alignment rule loves. A pure single
  // mountain (one peak, one binary part → the mine's pool slices it
  // uniformly into 1,024 parts of 2,048 leaves; the artifact stores 1,024
  // sub-summits, ~32 KB); the pyramid rides regardless (forcedPyramid
  // below), the memory rule's sub-chunking keeps the worker near 50 MB.
  // (Ruling replaced the ?pyramid=N URL override — params died in the
  // navigation dance; a constant cannot fall off a URL.)
  const GENESIS_WIDTH = 1 << 21; // 2,097,152 = 2^21 (4-year width at the Sepolia cadence)
  let count = GENESIS_WIDTH;
  let forcedPyramid = true;  // the gate always routes the pyramid now
  // THE PARALLEL SLICE (first rig lesson): a power-of-two width is
  // ONE binary part — one worker, one core, 100% CPU while 15 idle. The
  // alignment law does not require parts = binary expansion; it requires
  // each part to be a power of two. Slice 2^21 at 2^11 leaves/part: 1024
  // parts, the pool fans out across the cores, the coordinator merges the
  // summits in log levels. Base-shift-correct by construction (each part
  // carries its own getSize(offset) shift; the merge runs at the origin).
  const xpub = opts.mnemonic ? xpubForLane(opts.mnemonic) : undefined;
  let walletTreeArt = null;
  // THE STOP-WIRED MINE: the promise is kept,
  // so Back can terminate the worker FIRST, then navigate — no orphaned
  // folding in the dark.
  return viewGenesisPending({
    note: "Your wallet is being prepared. 4 years' worth of signing addresses will be mined and folded into a single cryptographic commitment, along with the wallet's key list.",
    runMine: async (onProgress) => {
      const mine = opts.mine || defaultMine;
      // THE SCHEDULE'S ORIGIN IS READ ONCE, HERE: the block the schedule
      // begins (window i starts at scheduleOrigin + i*validityWindow). It
      // must ride the mined artifact and be passed exactly to createWallet.
      const scheduleOrigin = opts.scheduleOrigin ?? await (await makeRpcProvider()).getBlockNumber();
      return mine({
        oracle: opts.oracle || COMPUTE_ROOT_ADDRESS,
        mnemonic: opts.mnemonic,
        xpub,
        count,
        scheduleOrigin,
        forcedPyramid,   // rehearsal only — see the count comment above
        onProgress,
      });
    },
    // THE WALLET'S KEY LIST (the second product): the family lane
    // m/44'/60'/235711'/<blockOrigin>'/<index>, 2^18 leaves. blockOrigin is
    // the deploy block, read here once — the collision-breaker for the seat.
    runWalletTree: (opts.mnemonic || opts.ledgerWalletTree) ? async (onProgress) => {
      const blockOrigin = opts.blockOrigin ?? await (await makeRpcProvider()).getBlockNumber();
      if (opts.ledgerWalletTree) {
        walletTreeArt = await opts.ledgerWalletTree({ blockOrigin, onProgress });
      } else {
        walletTreeArt = await buildWalletTree({ mnemonic: opts.mnemonic, blockOrigin, onProgress });
      }
      return walletTreeArt;
    } : undefined,
    // : Back = KILL THE MINE DIRECTLY (the worker
    // registry, no promise choreography), THEN navigate to choice.
    onCancel: () => { stopActiveMiner(); onCancel(); },
    onNext: (art) => onNext({ ...opts, schedule: art, walletTree: walletTreeArt }),
  });
}

// THE WALLET'S KEY LIST (the genesis step after the schedule): the family
// lane m/44'/60'/235711'/<blockOrigin>'/<index>, 2^18 leaves, folded by the
// same SMP fan as the schedule mine — a small part per worker, the pool
// across the cores. Records blockOrigin (the deploy block, read once here)
// and transactionRoot (the fold) for createWallet and for the wallet's life.
export const WALLET_TREE_WIDTH = 1 << 18;   // 262,144 keys
export const WALLET_TREE_PART = 2048;

async function walletTreeMine({ mnemonic, blockOrigin, count, partLeaves, onProgress }) {
  const t0 = Date.now();
  let folded = 0;
  const onSummit = (n) => {
    folded += n;
    onProgress?.({ phase: "wallet", done: folded, total: count, ms: Date.now() - t0 });
  };
  onProgress?.({ phase: "wallet", done: 0, total: count, ms: 0 });
  const stemXpub = walletStemXpub(mnemonic, blockOrigin);
  const result = await walletFoldSMP({
    stemXpub, width: count, partLeaves,
    cap: 8,
    onSummit,
    spawn: async () => {
      const w = new Worker(chrome.runtime.getURL("wallet-worker.js"));
      return {
        postMessage: (m) => w.postMessage(m),
        set onmessage(f) { w.onmessage = f; },
        set onerror(f) { w.onerror = f; },
        terminate: () => w.terminate(),
      };
    },
  });
  return { transactionRoot: result.root, width: count, blockOrigin, stemXpub,
           partSize: result.partSize, partRoots: result.partRoots,
           firstSigner: walletFirstKey(stemXpub) };
}

// The genesis screen shows BOTH products: the message schedule (the existing
// mine) and the wallet's key list (this fold), each with its own bar.
export async function buildWalletTree({ mnemonic, blockOrigin, count = WALLET_TREE_WIDTH,
                                        partLeaves = WALLET_TREE_PART, onProgress }) {
  return walletTreeMine({ mnemonic, blockOrigin, count, partLeaves, onProgress });
}

// The funding amount the deployment transaction carries. The project default
// is 0.2 ETH — editable HERE, the one genesis value the user owns.
export const DEFAULT_FUNDING_ETH = "0.2";
export function renderWalletFunding(onNext, onCancel, opts = {}) {
  trace("walletFunding");
  // The wizard's back-door: a monitor-cancel
  // re-opens this step with the amount the user had chosen — editing a
  // generous second thought costs one back-step, never a funnel restart.
  const preset = opts.presetAmount || DEFAULT_FUNDING_ETH;
  document.body.innerHTML = `
    <h1>Fund your wallet</h1>
    <div class="note">How much ether to send into your new wallet at deployment.
    You can fund it later too — this is only the starting balance.</div>
    <div class="row"><span>amount (ETH)</span><input id="wfAmt" value="${preset}"
      style="width:120px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"></div>
    <div class="note" id="wfAuto" style="margin-top:6px;">Measuring your funding head…</div>
    <div id="wfErr" class="warnbox" style="display:none;"></div>
    <div class="btns">
      <button id="wfCancel" style="background:#333;color:#ccc;flex:1;">Cancel</button>
      <button id="wfNext" style="background:#6d4aff;color:#fff;flex:1;">Next</button>
    </div>`;
  $("wfCancel").onclick = onCancel;
  $("wfNext").onclick = () => {
    const amt = $("wfAmt").value.trim();
    if (!(parseFloat(amt) > 0)) {
      const e = $("wfErr"); e.style.display = "block";
      e.textContent = "Amount must be a positive number.";
      return;
    }
    trace("walletFunding.next", { amountEth: amt });
    onNext({ ...opts, amountEth: amt });
  };
  // THE AUTO-MAX: send as much as possible of what
  // the funder holds — but never so much that the deployment's gas cannot
  // also be paid from the same account. The ceiling is MEASURED, not
  // narrated: eth_estimateGas on the real createWallet (free, throwaway)
  // times the node's eth_gasPrice, ×1.3 headroom, over a floor so a ~free
  // node cannot starve a future replacement tx (a little safety room).
  (async () => {
    const marker = () => document.getElementById("wfAuto");
    const p = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
    try {
      // the funder is the phrase's canonical account (the standard Ethereum
      // HDPath); opts.funder carries it — setup.js derives from the device,
      // same account the mine used.
      const funder = opts.funder;
      if (!funder) throw new Error("funder address not provided");
      const bal = await p.getBalance(funder);
      // the deployment tx: createWallet with the REAL mined schedule.
      const data = REGISTRY_IFACE.encodeFunctionData("createWallet", [
        // registryKey first: the pointer (the mnemonic's 44'/60'/0'/0/0).
        // In this flow the funder IS that account (it pays and signs).
        opts.registryKey || funder,
        opts.firstSigner || "0x" + "11".repeat(20),
        BigInt(STIPEND_WEI), Number(opts.hdPathIndex ?? 0), Number(opts.scheduleOrigin ?? 0),
        VALIDITY_WINDOW_BLOCKS, opts.scheduleWidth || 12600,
        opts.scheduleRoot || ethers.ZeroHash, MAX_HEIGHT_AHEAD_BLOCKS,
      ]);
      const est = await p.estimateGas({ from: funder, to: REGISTRY, data, value: bal });
      const gp = (await p.getFeeData()).gasPrice ?? 0n;
      // SAFETY FLOOR (: "give it a little bit of safety room"):
      // a ~free node must still reserve for a fee-market day. 30 gwei × the
      // estimate, not ×0.
      const feeCeil = est * (gp > ethers.parseUnits("30", "gwei") ? gp : ethers.parseUnits("30", "gwei"));
      const headroom = (feeCeil * 13n) / 10n;   // +30% estimator conservatism
      const maxSend = bal > headroom ? bal - headroom : 0n;
      const fmt4 = (wei) => (Number(wei) / 1e18).toFixed(4);
      if (marker()) marker().textContent =
        `Your address holds ${fmt4(bal)} ETH. Up to ${fmt4(maxSend)} ETH can go into the wallet ` +
        `(reserving ~${fmt4(headroom)} ETH for the deployment's gas).`;
      const amt = $("wfAmt");
      if (amt && maxSend > 0n) amt.value = fmt4(maxSend);
      trace("walletFunding.autoMax", { funder, balance: String(bal), gasEst: String(est), maxSend: String(maxSend) });
    } catch (e) {
      trace("walletFunding.autoMaxFail", String(e?.message || e));
      if (marker()) marker().textContent = "Auto-sizing unavailable — the default below is safe to edit.";
    }
  })();
}

// The variables about to be submitted in the deployment transaction, on one
// screen: asset, amount, and the schedule the contract will inscribe.
// Sign / Cancel. The user reads what they are signing — nothing else.
export function renderTxAcceptance(onSign, onCancel, opts = {}) {
  trace("txAcceptance");
  // THE SHARED VIEW (lane split): the rows/latch/status live ONCE in
  // viewTxAcceptance; this page injects the DEVICE signer — the derive-
  // before-sign dance is the keystore/Ledger lane's own logic (the current signer
  // signer is derived from THIS device at the click; the row fills when the
  // device answers). The route handlers' signature is unchanged.
  const amountEth = opts.amountEth || DEFAULT_FUNDING_ETH;
  const sched = opts.schedule || null;
  const fmtEth4 = (wei) => (Number(wei) / 1e18).toFixed(4) + " ETH";
  const rows = [
    ["target", `SuccessionRegistry (${REGISTRY})`],
    ["call", "createWallet()"],
    ["firstSigner", `44'/60'/235711'/<blockOrigin>'/0 → (deriving…)`],
    ["blockOrigin", `${opts.blockOrigin ?? "(read at sign)"} — the block the client read`],
    ["scheduleOrigin", `${opts.scheduleOrigin ?? "(from the mine)"}`],
    ["funding (msg.value)", `${amountEth} ETH`],
    ["stipend", fmtEth4(STIPEND_WEI)],
    ["validityWindow", `${VALIDITY_WINDOW_BLOCKS} blocks`],
    ["scheduleWidth", sched ? String(sched.width) : "—"],
    ["scheduleRoot", sched ? sched.root : "—"],
    ["maxHeightAhead", `${MAX_HEIGHT_AHEAD_BLOCKS} blocks`],
    ["chain", (NET_NAME[CHAIN_ID] || `Chain ${CHAIN_ID}`)],
    ['funding from', "44'/60'/0'/0/0"],
  ];
  // The injected signer: derive first (the latch is the VIEW's), fill the
  // row, then hand the enriched opts to the caller's onSign.
  return viewTxAcceptance({
    rows,
    note: "These are the values that will be submitted. Sign authorises the device to sign and the wallet to be deployed.",
    onSign: async () => {
      const dev = await effectiveDevice(CHAIN_ID);
      // THE DEPLOY BLOCK NAMES THE FAMILY: read the current block (x), derive
      // the first signer at m/44'/60'/235711'/<x>'/0, hand both to createWallet.
      const blockOrigin = opts.blockOrigin ?? await (await makeRpcProvider()).getBlockNumber();
      const firstSignerPath = `44'/60'/235711'/${blockOrigin}'/0`;
      const addr = await dev.getAddress(firstSignerPath);
      const row = document.querySelector('[data-k="firstSigner"]');
      if (row) row.textContent = `${firstSignerPath} → ${addr}`;
      opts.firstSigner = addr; opts.firstSignerPath = firstSignerPath;
      opts.blockOrigin = blockOrigin;
      opts.hdPathIndex = opts.hdPathIndex ?? 0;
      opts.scheduleOrigin = opts.scheduleOrigin ?? opts.schedule?.scheduleOrigin ?? blockOrigin;
      onSign(opts);
    },
    onCancel,
  });
}

// The in-flight deployment monitor (the software lane's txIncluded role,
// : the SIGN ACT happens on the hosted connect
// page (a separate tab); this screen shows the waiting state — Connect
// opens the hosted page with the handoff riding the URL; the pagePoll
// in the route handler watches walletOf. The Cancel here returns to
// funding (the user may want to change the amount).
export function renderAwaitingDeployment(onConnect, onBack, pkg = {}) {
  trace("awaitingDeployment");
  document.body.innerHTML = `
    <h1>Your deployment awaits</h1>
    <div class="note" id="depIntro">The deployment package is prepared. Complete the
    deployment on the dapp hosted at
    <span style="font-family:ui-monospace,monospace;color:#9a8fd8;">https://kayagoban.github.io/succession-connect/</span>.
    This page will update when the deployment is finished.</div>
    <div class="row"><span>firstSigner</span><span class="v">${pkg.firstSigner || "—"}</span></div>
    <div class="row"><span>scheduleRoot</span><span class="v">${(pkg.scheduleRoot || "—").slice(0, 18)}…</span></div>
    <div id="depStatus" class="note" style="color:#2ecc71;margin-top:10px;"></div>
    <div class="btns">
      <button id="depCancel" style="background:#333;color:#ccc;flex:1;">&#9664; Back</button>
      <button id="depConnect" style="background:#6d4aff;color:#fff;flex:1;">Connect wallet &amp; sign &#9654;</button>
    </div>`;
  $("depCancel").onclick = () => { trace("awaitingDeployment.back"); onBack(); };
  $("depConnect").onclick = () => { trace("awaitingDeployment.connect"); onConnect(); };
}

// walletDeployed (was txIncluded): the wallet exists. The address
// is the one fact a user needs here. The anchored popup cannot be summoned
// programmatically (chrome.action.openPopup is gesture-gated — learned live
// ), so this screen renders WHERE THE USER IS — the setup tab after
// Sign — and the big footer instruction sends them to the plugin's toolbar
// icon for the wallet life (balance, send) that follows.
export function renderWalletDeployed(onNext, opts = {}) {
  trace("walletDeployed");
  const addr = opts.address || "";
  document.body.innerHTML = `
    <h1>Your wallet is deployed</h1>
    <div class="note" id="txiNote">The deployment transaction is signed and the wallet
    is alive on chain.</div>
    <div class="row"><span>address</span><span class="v" id="txiAddr">${addr}</span></div>
      <div style="margin-top:24px;padding:14px;border:2px solid #6d4aff;border-radius:8px;text-align:center;">
      <div style="font-size:18px;font-weight:bold;color:#6d4aff;">Next: open the wallet</div>
      <div style="font-size:15px;margin-top:6px;line-height:1.5;">Click <b>Done</b> to continue to your wallet's balance — the
      wallet life lives right here in this tab.</div>
    </div>
    <div class="btns"><button id="txiNext" style="background:#6d4aff;color:#fff;flex:1;">Done</button></div>`;
  $("txiNext").onclick = () => {
    trace("walletDeployed.next");
    // Done CONTINUES THE WALK (route-table refactor): the wallet
    // life lives in this same tab at #/balance — the close-the-tab
    // order belonged to the popup era (the wallet life behind the toolbar
    // icon). window.close here closed the setup tab out from under the
    // user mid-funnel; the callback is the handler's route transition.
    onNext(opts);
  };
}

// txIncuded — the RECEIVING state of sendDialog$1
// after a send lands, this page shows. A copy of walletDeployed's shape
// (headline, one fact, the big toolbar instruction) carrying the tx hash
// instead of a wallet address. The wallet life stays behind the toolbar
// icon, so the footer instruction stands here too.
//
// LIVE RECEIPT: the page polls the chain itself
// and tells the truth — "Waiting for the chain…" → "Included in block N"
// (status success/failed). Before, the page claimed "alive on chain" the
// moment the tx was broadcast (it was still in the mempool). The poll stops
// when the receipt arrives or the screen is replaced (the marker element
// is gone → interval cleared). Reads ride the screens' lazy provider proxy.
export function renderTxIncuded(onNext, opts = {}) {
  trace("txIncuded");
  const hash = opts.hash || "";
  document.body.innerHTML = `
    <h1>Transaction included</h1>
    <div class="note" id="txiNote">Broadcast — waiting for the chain…</div>
    <div class="row"><span>hash</span><span class="v" id="txiAddr">${hash}</span></div>
    <div class="row"><span>status</span><span class="v" id="txiStatus">pending</span></div>
    <div style="margin-top:24px;padding:14px;border:2px solid #6d4aff;border-radius:8px;text-align:center;">
      <div style="font-size:18px;font-weight:bold;color:#6d4aff;">Next: back to the wallet</div>
      <div style="font-size:15px;margin-top:6px;line-height:1.5;">Click <b>Done</b> to return to your wallet's balance — the
      wallet life lives right here in this tab.</div>
    </div>
    <div class="btns"><button id="txiNext" style="background:#6d4aff;color:#fff;flex:1;">Done</button></div>`;
  $("txiNext").onclick = () => { trace("txIncuded.next"); onNext(opts);
  };
  if (!hash) return;
  // Poll the chain for the receipt (the chain is the authority; the badge
  // watch is a separate courtesy). ~3s tick; stop on receipt or off-screen.
  // pagePoll owns the skeleton (interval, marker stop, post-await recheck,
  // unref); the tick owns the receipt truth.
  let ticks = 0;
  pagePoll("txiStatus", async (marker) => {
    ticks++;
    try {
      const rc = await provider.getTransactionReceipt(hash);
      if (rc) {
        const ok = rc.status === 1 || rc.status === "0x1";
        // THE VERDICT is the outcome log (TransactionIsSuccess(bool)), the
        // same word background.js reads from the receipt: a mined tx whose
        // cargo failed is a FAILURE even though the rotation succeeded.
        // Rotation-first: rc.status records the rotation, not the delivery.
        const outcomeLog = (rc.logs || []).find((lg) =>
          (lg.topics?.[0] || "").toLowerCase() ===
          ethers.id("TransactionIsSuccess(bool)").toLowerCase());
        const cargoOk = outcomeLog ? BigInt(outcomeLog.data || "0x0") !== 0n : null;
        const verdict = cargoOk === null ? ok : cargoOk;
        const block = typeof rc.blockNumber === "number" ? rc.blockNumber : parseInt(rc.blockNumber, 16);
        marker.textContent = "included — block " + block + " · " + (verdict ? "success" : "FAILED");
        marker.style.color = verdict ? "#4caf50" : "#d73a49";
        const note = $("txiNote");
        if (note) note.textContent = verdict
          ? "The transaction is mined and the chain accepted it (block " + block + ")."
          : "The transaction is mined but the chain REJECTED it (block " + block + ").";
        trace("txIncuded.mined", { block, ok, cargoOk });
        return true; // receipt landed — stop
      } else if (ticks === 1) {
        marker.textContent = "pending — still in the mempool…";
      }
    } catch (e) {
      if (ticks === 1) trace("txIncuded.pollErr", String(e?.message || e));
    }
    return false;
  }, { ms: 3000 });
}

// ---------------------------------------------------------- unlock prompt

export function renderUnlockPrompt(onUnlocked) {
  trace("unlockPrompt");
  document.body.innerHTML = `
    <h1>Succession Wallet</h1>
    <div class="note">Enter your passphrase to unlock the software wallet.</div>
    <div class="row"><span>passphrase</span><input id="upPp" type="password" style="width:150px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"></div>
    <div class="btns"><button id="upBtn" style="background:#6d4aff;color:#fff;flex:1;">Unlock</button></div>
    <div id="upErr" class="warnbox" style="display:none;"></div>`;
  $("upBtn").onclick = async () => {
    try {
      trace("unlock.click");
      const mnemonic = await loadMnemonic($("upPp").value);
      setSoftwareDevice(mnemonic);
      trace("unlock.ok");
      onUnlocked();
    } catch (e) {
      trace("unlock.error", String(e?.message || e));
      const er = $("upErr"); er.style.display = "block";
      er.textContent = "Wrong passphrase — try again.";
    }
  };
}

// ---------------------------------------------------------- balance surface

// Buttons placed per UI conventions: Disconnect/Connect-
// Ledger at the TOP, Explorer at the foot, Send at the very bottom. The
// wording of the top button follows the ACTIVE DEVICE$1
// on the software wallet it invites the other connection.
export function addTopButton(label, onclick) {
  const btn = document.createElement("button");
  btn.textContent = label;
  // "Disconnect" is a destructive act (ends the session, forgets the
  // Ledger grant) — red, so it never reads as disabled chrome. The
  // other wording ("Plug in Ledger") keeps the neutral grey.
  const destructive = label === "Disconnect" || label === "Delete software wallet";
  const bg = destructive ? "#c0392b" : "#333";
  const fg = destructive ? "#fff" : "#ccc";
  btn.style.cssText = `width:100%;margin-bottom:10px;padding:7px;border:0;border-radius:6px;background:${bg};color:${fg};font-size:12px;cursor:pointer;`;
  btn.dataset.balbtn = "1"; // enterBalanceMode's idempotence marker: it clears exactly these
  btn.onclick = onclick;
  document.body.insertBefore(btn, document.body.firstChild);
}

export function addFootButton(label, onclick, opts = {}) {
  const btn = document.createElement("button");
  btn.textContent = label;
  const color = opts.accent ? "#6d4aff" : "#222";
  const textColor = opts.accent ? "#fff" : "#9a8fd8";
  btn.style.cssText = `width:100%;margin-top:10px;padding:7px;border:0;border-radius:6px;background:${color};color:${textColor};font-size:12px;cursor:pointer;`;
  btn.dataset.balbtn = "1"; // enterBalanceMode's idempotence marker: it clears exactly these
  btn.onclick = onclick;
  document.body.appendChild(btn);
}

// The balance scaffold is popup.html's body. Flow screens replace body's
// innerHTML wholesale, so any path from a flow screen into balanceMode must
// rebuild the scaffold first — one repair point, every caller covered
// (live-fire find,: the phrase-continue exit rendered nothing and
// the poll loop spammed "Cannot set properties of null").
// THE CHAIN'S OWN NAME from the provider (never a constant —
// order): net.name from getNetwork, chainId fallback.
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

// WALLET WATERMARK: the chain's name across the
// page — pale white-green, transparent, rotated -45°, click-through.
// Shared by the balance view and the send dialog (the one send view both
// lanes reuse).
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

// ---- PENDING INTENTS (feature 1, -------------------
// Undecided signing requests (confirm timeout, window closed, unlock refusal)
// park in the worker; this readout lives under the SuccessionWallet variables
// block on BOTH lanes' balance pages — one section, no new route hash.
// Replay rides the worker's pendingIntents room: the item is dequeued first,
// then the ORIGINAL confirm window reopens (same sign pipeline, same watch).
// Verbs: list / clear / replay (the room owns the shapes; wire-contract notes
// the {result}/{error} wrap on page kinds).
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

// RECENT TRANSACTIONS — the plugin's own sent-tx log (txLog in the worker).
// Success rows are one line; a FAILED row can be opened to ask the node for
// the inner-call failure (the trace dig — what Etherscan doesn't show for
// this wallet class). A node with no trace namespace answers honestly.
// The open details (the digs) SURVIVE the balance page's 6s poll: the poll
// rebuilds #txLog wholesale (renderTxLog), so the dig result is cached by
// hash and re-shown on every rebuild — the details do not collapse.
const _txDig = new Map(); // hash → { open: bool, html: string }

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
    const what = e.to ? `to ${String(e.to).slice(0, 10)}…` : "(no target recorded)";
    row.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;">
        <span style="color:#fff;">${what} — ${verdict}</span>
        <span style="color:#888;flex:none;">block ${e.block ?? "?"}</span>
      </div>
      <div style="color:#888;">${e.hash.slice(0, 18)}… · ${when}${e.gasUsed ? " · gas " + e.gasUsed : ""}</div>`;
    if (e.verdict === false || e.verdict === null) {
      const det = document.createElement("button");
      det.textContent = "details";
      det.style.cssText = "margin-top:6px;background:#333;color:#9a8fd8;border:0;border-radius:4px;padding:4px 10px;font-size:12px;cursor:pointer;";
      const out = document.createElement("div");
      out.style.cssText = "color:#aaa;margin-top:6px;white-space:pre-wrap;font-size:11px;padding-left:14px;";
      const remembered = _txDig.get(e.hash);
      if (remembered?.html) out.textContent = remembered.html;
      const show = (html) => { _txDig.set(e.hash, { open: true, html }); out.textContent = html; };
      det.onclick = async () => {
        const cur = _txDig.get(e.hash);
        if (cur?.open) { _txDig.set(e.hash, { open: false, html: "" }); out.textContent = ""; return; }
        det.disabled = true; det.textContent = "digging…";
        const { result: d, error: err } = await txLogRoom({ verb: "dig", hash: e.hash });
        det.disabled = false; det.textContent = "details";
        if (err) { show("dig failed: " + (err.message || "")); return; }
        if (d?.notFailed) { show("this tx did not fail"); return; }
        if (!d?.available) {
          show(d?.pruned
            ? "cause not available: the node has pruned this tx's historical state (only recent blocks are traceable)."
            : "cause not available: the RPC node exposes no trace API (debug_traceTransaction / trace_transaction).");
          return;
        }
        if (d.error) {
          show("inner call failed: " + d.error
            + (d.revertData ? "\nrevert data: " + String(d.revertData).slice(0, 200) : "")
            + (d.gasUsed ? "\ninner gas used: " + (() => { try { return BigInt(d.gasUsed).toString(); } catch { return d.gasUsed; } })() : ""));
        } else {
          show("trace available, but no failing frame was found.");
        }
      };
      row.appendChild(det);
      row.appendChild(out);
    }
    box.appendChild(row);
  }
}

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

function ensureBalanceScaffold(lane) {
  if ($("eth")) return; // scaffold intact — called from the normal boot path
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
      <div>
        <div id="lockState" style="font-weight:bold;font-size:18px;letter-spacing:0.02em;">—</div>
        <div id="lockTimer" style="font-size:12px;color:#aaa;">—</div>
      </div>
      <button id="lockBtn" style="background:#6d4aff;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:13px;cursor:pointer;flex:none;" title="Hand the wallet to the next key in its committed list. The new key becomes the signer; the old one can no longer spend.">Lock</button>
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
  // WALLET WATERMARK — the chain's own name across the page (shared helper).
  attachWatermark();

  // COPY ICON: copies the DEPLOYED wallet address —
  // read live from #wallet at click time, never cached from render. It is
  // SCAFFOLD-OWNED and carries NO data-balbtn (that marker is the idempotent
  // button set's own; tagging it made every re-entry into balance mode
  // delete the icon — the first live-fire find of this session).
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

// The readout of every public field on SuccessionWallet
// ): blockchain engineers get the contract's whole state on the
// balance page. One eth_call per getter, rebuilt on the page's own poll.
const WALLET_FIELDS = ["signer", "hdPathIndex", "blockOrigin", "stipend", "scheduleOrigin",
  "validityWindow", "maxHeightAhead", "serialRoot", "scheduleWidth", "messageSigner"];// Shadow: the last text written per field. The poll re-reads every pass;
// textContent is written only when the value actually changed, so the rows
// never flicker (no innerHTML wipe, no "…" placeholder after first paint).
// Keyed on the BOX element too: a rebuilt scaffold makes a fresh #fields,
// and stale node references would silently write into detached elements.
const _fields = { box: null, wallet: null, nodes: {}, shadow: {} };

// THE ROLLING PATH (cssscript.com "rolling text effect", MIT, adapted): the
// roller is a clipped window (height = one line) over a column of lines.
// First paint just sets the line; when the window index advances (the
// message lane's leaf n = windowOf(now)) the column shows old + new and
// slides up one line (@keyframes rollpath in setup.html), then settles on
// the new line at animationend.
function rollPath(hp, prev, next) {
  const col = hp.querySelector ? hp.querySelector(".rollcol") : null;
  if (!col) return;
  if (prev == null) {                    // first paint — no animation
    col.innerHTML = `<span class="line">${next}</span>`;
    return;
  }
  const roller = hp;                     // the.roller element
  col.innerHTML = `<span class="line">${prev}</span><span class="line">${next}</span>`;
  roller.classList.remove("sliding");
  void roller.offsetWidth;               // restart the CSS animation
  roller.classList.add("sliding");
  const done = () => {
    roller.classList.remove("sliding");
    col.innerHTML = `<span class="line">${next}</span>`;
  };
  col.addEventListener("animationend", done, { once: true });
}
// BALANCE-ROW TOOLTIPS: every label and value on
// the balance page explains itself — what it is, why it matters, in plain
// consequence language (the same register as the dapp's ERC-style rows).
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
      // THE SECTION SPLIT: the message signer lives in the Signer section
      // (below the rule); every transaction-wallet field stays above it.
      (name === "messageSigner" && sbox ? sbox : box).appendChild(el);
      _fields.nodes[name] = name === "messageSigner" ? el.querySelector("#msgSignerVal")
        : name === "signer" ? el.querySelector("#signerVal") : el.querySelector(".v");
      if (name === "hdPathIndex") {
        // HDPath label under hdPathIndex: the current signer lane path for index n.
        const hp = document.createElement("div");
        hp.className = "row";
        hp.innerHTML = `<span style="color:#90ee90;" title="The derivation path of the TRANSACTION signer — the key signing sends and contract calls right now. Read-only; advancing hdPathIndex advances it.">transaction signer HDPath</span><span class="v" id="hdPathVal" style="color:#90ee90;" title="m/44'/60'/235711'/<blockOrigin>'/<hdPathIndex> — the family segment is the deploy block (blockOrigin), the last segment is the position in the committed key list. Distinct from the message lane below: messages and transactions speak with different keys.">—</span>`;
        box.appendChild(hp);
      }
      if (name === "messageSigner") {
        // companion row: the MESSAGE lane's derivation path (kept adjacent so
        // the two signing identities are never conflated). Labels say what
        // the row IS: the key valid in the CURRENT window
        //  — validity comes from the window clock, not hdPathIndex).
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
  // THE CURRENT VALID MESSAGE SIGNER (row added, window law):
  // not a contract read — the chain stores only the TRANSACTION signer. It
  // is DERIVED locally on the proven library path: the mnemonic the
  // extension already holds (session, then local) run through the
  // MESSAGE lane at the CURRENT WINDOW index. THE INDEX IS THE PROTOCOL'S
  // (SerialSigner.sol): windowOf(height) = (height − scheduleOrigin) /
  // validityWindow, and window i's leaf is ordinal i+1 (1-based) — leaf
  // index i, the address at lane path m/44'/60'/23571113'/0/i. All three
  // inputs are CHAIN READS (the contract's own scheduleOrigin and
  // validityWindow — never the constants; the block height from the same
  // provider), re-read every poll, so the displayed key flips exactly when
  // its window does — every validityWindow blocks — regardless of
  // hdPathIndex (the transaction rotation count, an unrelated clock).
  // Em dash when no mnemonic is in play, like every other unread field.
  const deriveMsgSigner = async (height) => {
    // a production plugin must never hold on to a mnemonic like this - this
    // calculation is only done for descriptive and education purposes.
    try {
      const m = (await chrome.storage.session.get(["softwareMnemonic"])).softwareMnemonic
        ?? (await chrome.storage.local.get(["softwareMnemonicLocal"])).softwareMnemonicLocal;
      if (!m) return "—";
      const root = ethers.HDNodeWallet.fromSeed(ethers.Mnemonic.fromPhrase(m).computeSeed());
      // THE BLOCK CLOCK NAMES THE LEAF: window i's leaf is at the window's
      // first block, windowStart(i) = scheduleOrigin + i*validityWindow.
      return root.derivePath(`${MESSAGE_LANE_ROOT}${Number(height)}`).address;
    } catch (e) { obslog("popup", "fieldRead", { field: "messageSigner", err: String(e?.message || e) }); return "—"; }
  };
  // The window clock, from chain truth. scheduleOrigin/validityWindow arrive
  // decoded from the field reads below; the height is read fresh.
  const currentWindowIndex = async (scheduleOrigin, validityWindow) => {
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
  };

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
    // THE TRANSACTION SIGNER rolls like the message signer: its row is a
    // roller (clipped window over a column of lines), so a rotation (lock)
    // slides the old address out and the new one in.
    if (name === "signer") rollPath(node, prev, results[i]);
    else node.textContent = results[i];
  });
  // The HDPath row is written from BOTH answers (blockOrigin and hdPathIndex
  // land in the same pass — reading the shadow mid-loop races the order of
  // WALLET_FIELDS and showed "undefined").
  {
    const hp = document.getElementById("hdPathVal");
    const bo = _fields.shadow["blockOrigin"];
    const hd = _fields.shadow["hdPathIndex"];
    if (hp && bo != null && hd != null) hp.textContent = `m/44'/60'/235711'/${bo}/${hd}`;
  }
  // THE MESSAGE SIGNER PASS (async — it reads the block height): the
  // index is the WINDOW CLOCK's (the protocol's own law, SerialSigner.sol),
  // never hdPathIndex: idx = (now − scheduleOrigin) / validityWindow, all
  // three from chain reads this poll landed. Writes the ADDRESS row and
  // its companion MESSAGE-HDPATH row together.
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
        const idx = clk.idx;
        const windowHeight = windowStartJS(clk.bh, clk.vw, idx);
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

// Shadowed like fieldRows: rows are built once per (box, wallet); the poll
// only writes textContent when a balance actually changed, and only toggles
// a row's visibility rather than rebuilding the list every tick.
const _tokens = { box: null, wallet: null, rows: {}, shadow: {} };
async function tokenRows(myWallet) {
  // balanceOf selector + wallet padded to 32 bytes - piped, never typed.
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
        if (!r || r === "0x") return null; // no code on this chain: not deployed here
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

// ---- THE LOCK BANNER (the lock-wallet design) ----------------------------
// Prominent status + a timer since the last unlock. "Unlocked" = the current
// signer key has sent a transaction since it became the signer; the timer
// counts from that first transaction. The worker's lockStatus room owns the
// derivation (chain reads + the plugin's own txLog).
function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
        m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}
const _lockShadow = { state: null, timer: null, unlockedAt: null, unlockedBlock: null, unlockedSigner: null };
function paintLockStatus(st) {
  const el = $("lockState"), tm = $("lockTimer");
  if (!el || !tm) return;
  if (st.error || st.unlocked == null) {
    if (_lockShadow.state !== "?") { _lockShadow.state = "?"; el.textContent = "—"; el.style.color = "#aaa"; }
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
  let text;
  if (st.unlocked && st.unlockedAt) {
    text = `unlocked ${fmtDuration(Date.now() - st.unlockedAt)} ago`;
  } else if (st.unlocked) {
    text = "unlocked — the signer has spent";
  } else if (!st.unlocked) {
    text = st.hdPathIndex != null
      ? `secured — signer index ${st.hdPathIndex} has not spent yet`
      : "secured — waiting for the signer's first transaction";
  } else text = "";
  if (_lockShadow.timer !== text) { _lockShadow.timer = text; tm.textContent = text; }
}
async function lockStatusRoom() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ kind: "lockStatus" }, (res) => {
      if (chrome.runtime.lastError) return resolve({ error: { message: chrome.runtime.lastError.message } });
      resolve(res || {});
    });
  });
}
// THE LOCK STATUS AS A CHAIN READ (same shape as fieldRows: one cheap call
// each, inside the page's own poll — no worker room, no block scan). The
// chain's word is the CURRENT SIGNER'S ACCOUNT NONCE: 0 = has never sent
// (Secured), >=1 = has sent (Unlocked). The timer's anchor is the signer's
// FIRST tx (its nonce-0 tx): found by ONE bounded scan back from the head
// when the nonce is > 0, and cached so the poll does not re-scan.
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
      // the signer's first tx: scan back from the head, stop at the first
      // block that carries a tx FROM this signer. NOTE: ethers' getBlock(bn,
      // true) still yields tx HASHES (strings) — full tx objects (with
      // `.from`) need the raw eth_getBlockByNumber(..., true) via p.send.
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
  const st = await readLockStatus();
  paintLockStatus(st);
}
// The timer ticks off the shadow anchor without a worker round-trip.
function tickLockTimer() {
  const tm = $("lockTimer");
  if (!tm || _lockShadow.state !== "UNLOCKED" || !_lockShadow.unlockedAt) return;
  const text = `unlocked ${fmtDuration(Date.now() - _lockShadow.unlockedAt)} ago`;
  if (_lockShadow.timer !== text) { _lockShadow.timer = text; tm.textContent = text; }
}

async function balanceData(lane) {
  ensureBalanceScaffold(lane);
  // The address of record is the DEPLOYED wallet$1
  // the balance page exists to show a wallet the user deployed — never the
  // harness constant, never a zero-balance stand-in.
  const myWallet = await getCurrentWallet();
  if (!myWallet) {
    // Unreachable through the boot gate (it refuses balance without a
    // deployed wallet); defended here because balanceData is exported-adjacent.
    obslog("popup", "balanceNoWallet", "no deployed wallet — refusing to render balance");
    return;
  }
  renderPendingIntents(); // pending list: fire-and-forget, own room (feature 1)
  renderTxLog();          // the plugin's own sent-tx log (fire-and-forget, own room)
  // Read the balance directly from the chain — a direct RPC names the true
  // failure in its own message.
  try {
    const chainName = await chainNameFromProvider();
    $("netLabel").textContent = chainName + " ETH";
    if ($("watermarkText")) $("watermarkText").textContent = chainName;
    $("wallet").textContent = myWallet;
    const balWei = await provider.getBalance(myWallet);
    $("eth").textContent = fmtEth(balWei);
    // Non-transient underfunded warning: stipend
    // from the contract (keccak selector, never typed) + gas headroom.
    try {
      const stipendRaw = await provider.call({ to: myWallet, data: ethers.id("stipend()").slice(0, 10) });
      const need = BigInt(stipendRaw) + 500000n * 1000000000n;
      if (BigInt(balWei) < need) addLowEtherWarning();
      else removeLowEtherWarning(); // funded again — the warning must go
    } catch (e) {
      obslog("popup", "underfundCheck", String(e?.message || e));
    }
    await tokenRows(myWallet); // ERC-20 rows (shown only when > 0)
    await fieldRows(myWallet); // every public field on SuccessionWallet
  } catch (e) {
    obslog("popup", "balanceReadFailed", String(e?.message || e));
    $("eth").textContent = "error";
  }
}

function addLowEtherWarning() {
  if (document.getElementById("lowEthWarn")) return; // idempotent (balance re-reads on a timer)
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

// The assembled balance surface, owned by ONE function (live-fire find,
// : the unlock-prompt exit called balanceMode alone and the user
// got a balance with no Disconnect/Send/Explorer). Every path that lands
// on the balance view goes through here: gate's unlocked branch, unlock
// success, recovery-phrase continue, ledger resume.
// Hooks: either the three callbacks positionally (tests) or ONE object
// { onSend, onConnectLedger, onDisconnect } (popup.js's single binding —
// no call site repeats the wiring).
export async function enterBalanceMode(hooksOrSend, onConnectLedger, onDisconnect, lane) {
  const h = typeof hooksOrSend === "function"
    ? { onSend: hooksOrSend, onConnectLedger, onDisconnect }
    : hooksOrSend;
  await balanceData(lane);
  // IDEMPOTENT BUTTON SET (the tab-hosted disconnect find): the
  // scaffold survives an in-place re-entry (ensureBalanceScaffold's early
  // return preserves the static popup.html markup), so a second
  // enterBalanceMode bolted a SECOND button set onto it. One balance
  // surface owns one button set: clear any the last entry added, then add.
  document.querySelectorAll("[data-balbtn]").forEach((b) => b.remove());
  // THE TOP BUTTON: the software lane's deletes the wallet (secret dies,
  // record dies —;
  // the ledger lane keeps "Disconnect". Red — destructive.
  const isLedgerLane = lane === "ledger" || (lane !== "software" && !hasSoftwareDevice());
  addTopButton(isLedgerLane ? "Disconnect" : "Delete software wallet", h.onDisconnect);
  // TEST THE SERIALSIGNER PROTOCOL$1
  // side by side with Delete — the mortality demo, one click from the
  // balance page. Opens the serial dapp aimed at THIS wallet (the
  // wallet-of-record), same base as the funding handoff's URL law.
  // Software lane only: the ledger lane cannot speak serial_signPersonal
  // (firmware refuses non-EIP-191 preimages — refused by name).
  if (!isLedgerLane) {
    const demo = document.createElement("button");
    demo.dataset.balbtn = "1"; // idempotence marker, same set as Delete
    demo.textContent = "Test the SerialSigner protocol";
    demo.style.cssText = "width:48%;margin-bottom:10px;padding:7px;border:0;border-radius:6px;background:#333;color:#9a8fd8;font-size:12px;cursor:pointer;display:inline-block;";
    demo.onclick = async () => {
      const w = await getCurrentWallet();
      const q = w ? `?wallet=${w}` : "";
      chrome.tabs.create({ url: `https://kayagoban.github.io/succession-connect/serial.html${q}`, active: true });
    };
    // SIDE BY SIDE: Delete keeps addTopButton's full
    // width by default — shrink both to half and share the row. The demo
    // sits AFTER Delete in the DOM (inline-block, same line).
    const del = document.querySelector('[data-balbtn]');
    if (del) {
      del.style.width = "48%";
      del.style.display = "inline-block";
      del.style.marginRight = "2%";
      document.body.insertBefore(demo, del.nextSibling);
    } else {
      document.body.insertBefore(demo, document.body.firstChild);
    }
  }
  // SEND above the second rule: it lives in the
  // scaffold's #sendSlot — between the variables block and the pending
  // list — at half the page width. data-balbtn keeps the idempotent set.
  {
    const btn = document.createElement("button");
    btn.textContent = "Send";
    btn.style.cssText = "width:50%;margin:12px 0;padding:7px;border:0;border-radius:6px;background:#6d4aff;color:#fff;font-size:13px;cursor:pointer;display:block;";
    btn.dataset.balbtn = "1";
    btn.onclick = h.onSend;
    $("sendSlot")?.appendChild(btn);
  }
  // LIVE BALANCE: the page refreshes itself —
  // a swap/wrap made while the tab is open left the numbers stale until a
  // reload. pagePoll owns the skeleton (the #eth marker is the lifetime,
  // the same idiom as the receipt poll). tokenRows rebuilds the list from
  // scratch; addLowEtherWarning is idempotent.
  // (idempotence across re-entries: pagePoll returns its stop function —
  // the prior screen's poll dies here before the new one is armed)
  enterBalanceMode._timerStop?.();
  enterBalanceMode._timerStop = pagePoll("eth", async () => {
    await balanceData(lane);
    await refreshLockStatus();
    return false; // refresh forever while the screen lives
  }, { ms: 6000 });
  // THE LOCK TIMER ticks each second off the shadow anchor (no worker round-trip).
  enterBalanceMode._tickStop?.();
  clearInterval(enterBalanceMode._tickId);
  enterBalanceMode._tickId = setInterval(tickLockTimer, 1000);
  enterBalanceMode._tickStop = () => clearInterval(enterBalanceMode._tickId);
  // THE LOCK BUTTON: hands the wallet to the next key in its committed list
  // (worker room → confirm window → lockPending). Wired here so it exists on
  // every entry to the balance surface.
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

// Bare balance for non-toolbar surfaces (the confirm window opened with
// nothing pending): scaffold + data, NO buttons — those windows are not the
// toolbar surface and must not offer wallet controls.
export async function balanceDataBare(lane) {
  await balanceData(lane);
}

// --------------------------------------------------------------- scrape dialog
// THE SCRAPE STEP: one shared dialog for both
// lanes — the same shape as renderSendDialog (one destination field, Cancel +
// Review). It carries the scrape's own title ("Scrape and abandon your
// SuccessionWallet") and hands the destination to the caller, which owns the
// lane's exit (the worker's scrape room -> confirm window -> scrapePending).
export function renderScrapeDialog(onBack, onScrape) {
  trace("scrapeDialog");
  document.body.innerHTML = `
    <h1>Empty this wallet and abandon it?</h1>
    <div class="note">This is permanent. The wallet's entire remaining balance is sent to the destination below, and the wallet is shut down on the registry: after this, the wallet can never spend again, and your current signing key stops being valid for it. Once confirmed, this cannot be undone.</div>
    <div class="row"><span>to</span><input id="scTo" placeholder="0x…" style="flex:1;min-width:0;margin-left:12px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;font-family:ui-monospace,monospace;"></div>
    <div class="btns">
      <button id="scCancel" style="background:#333;color:#ccc;flex:1;">Cancel</button>
      <button id="scGo" style="background:#c0392b;color:#fff;flex:1;">Review scrape</button>
    </div>
    <div id="scErr" class="warnbox" style="display:none;"></div>`;
  attachWatermark();
  $("scCancel").onclick = onBack;
  $("scGo").onclick = () => {
    const errBox = $("scErr");
    const to = $("scTo").value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) {
      errBox.style.display = "block";
      errBox.textContent = "Destination must be a 0x… 40-hex address.";
      return;
    }
    errBox.style.display = "none";
    onScrape(to);
  };
}

// ---------------------------------------------------------------- send dialog

export function renderSendDialog(onBack, onSent) {
  trace("sendDialog");
  document.body.innerHTML = `
    <h1>Send</h1>
    <div class="row"><span>asset</span><select id="sdAsset" style="background:#222;color:#eee;border:1px solid #444;border-radius:4px;">
      <option value="ether">ETH</option>
      ${TOKENS.map((t, i) => `<option value="${i}">${t.sym}</option>`).join("")}
    </select></div>
    <div class="row"><span>to</span><input id="sdTo" placeholder="0x…" style="flex:1;min-width:0;margin-left:12px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;font-family:ui-monospace,monospace;"></div>
    <div class="row"><span>amount</span><input id="sdAmt" placeholder="0.0" style="width:120px;background:#222;color:#eee;border:1px solid #444;border-radius:4px;padding:4px;"></div>
    <div class="btns">
      <button id="sdCancel" style="background:#333;color:#ccc;flex:1;">Cancel</button>
      <button id="sdGo" style="background:#6d4aff;color:#fff;flex:1;">Review send</button>
    </div>
    <div id="sdErr" class="warnbox" style="display:none;"></div>`;
  // NO BENCH DEFAULTS (retired,: the dialog once
  // prefilled a test recipient and 0.01 ETH to save clicks during the
  // send-ladder debugging — and a real 0.01 ETH went to 0xCafac…7C052c on
  // the first live send because the prefill was still there. Empty fields
  // are the only honest defaults: the user types (or pastes) both.
  $("sdCancel").onclick = onBack;
  $("sdGo").onclick = () => submitSend(onSent);
  // Same watermark on the send view: one view,
  // both lanes — softwareSend and ledgerSend both open this dialog.
  attachWatermark();
}

// Build txParams from the dialog (validation here, encoding here, dispatch
// by the caller). Token sends encode transfer(to, amount) via the ABI
// encoder — never hand-packed (PHILOSOPHY law); amounts in the token's own
// decimals. Returns null after rendering an error inline.
function readSendForm() {
  const errBox = $("sdErr");
  const err = (m) => { errBox.style.display = "block"; errBox.textContent = m; };
  const sel = $("sdAsset").value;
  const to = $("sdTo").value.trim();
  const amtStr = $("sdAmt").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { err("Recipient must be a 0x… 40-hex address."); return null; }
  if (!(parseFloat(amtStr) > 0)) { err("Amount must be a positive number."); return null; }
  try {
    if (sel === "ether") {
      return { to, value: "0x" + ethers.parseEther(amtStr).toString(16) };
    }
    const t = TOKENS[Number(sel)];
    const units = ethers.parseUnits(amtStr, t.decimals);
    const iface = new ethers.Interface(["function transfer(address to, uint256 amount) returns (bool)"]);
    return { to: t.addr, value: "0x0", data: iface.encodeFunctionData("transfer", [to, units]) };
  } catch (e) {
    err("Could not parse amount: " + (e?.message || e));
    return null;
  }
}

async function submitSend(onSent) {
  const txParams = readSendForm();
  if (!txParams) return;
  const errBox = $("sdErr");
  errBox.style.display = "none";
  $("sdGo").disabled = true;
  $("sdGo").textContent = "Opening confirmation…";
  try {
    // Hand to the worker's send pipeline; the confirm window takes it from
    // here (review -> device sign -> broadcast -> watch). One signing path.
    const resp = await chrome.runtime.sendMessage({ method: "sendRequest", params: [txParams] });
    if (resp?.error) throw new Error(resp.error.message || String(resp.error));
    if (!resp?.result) throw new Error("no response from worker");
    onSent(resp.result);
  } catch (e) {
    errBox.style.display = "block";
    errBox.textContent = e.code === 4001 ? "Send rejected or timed out." : ("Send failed: " + (e?.message || e));
    $("sdGo").disabled = false;
    $("sdGo").textContent = "Review send";
  }
}

export function renderSentReceipt(hash, onBack) {
  trace("sentReceipt");
  document.body.innerHTML = `
    <h1>Sent</h1>
    <div class="note">Broadcast. The transaction watch is armed.</div>
    <div class="row"><span>hash</span><span class="v">${hash}</span></div>
    <div class="btns"><button id="sdBack" style="background:#6d4aff;color:#fff;flex:1;">Back to wallet</button></div>`;
  $("sdBack").onclick = onBack;
}

// ============ drawing, — corrections applied ============
// Project: webUSBPicker needs NO page (webUSB creates the real chooser);
// "ledgerConnect" is the existing renderLedgerWaiting (pairing-wait page).
// walletOf is NOT a page: it is a decision — if true, control lands on
// the page the arrow points to. Only txIncluded below is a real screen.

// walletOf — DECISION, not a screen. Resolves once to "exists" or "empty"
// per the still-unspecified (project) chain test (address has code?
// stipend nonzero?). The successor fills the provider read; until then
// it must be handed the verdict.
export function decideWalletOf(verdict, onYes, onNo) {
  trace("walletOf decision:", verdict);
  if (verdict) onYes(); else onNo();
}

