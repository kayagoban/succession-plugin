// Background service worker — the wallet brain. Holds no keys; consults the
// Ledger (ceremony-initialized) over WebUSB per session. Implements the
// ERC's core translation: dapp eth_sendTransaction -> transact ->
// device-signed succession -> broadcast. Chain scope: whatever mode.js
// says (Sepolia production, localnet exercise — one import, one flip).
//
// MV3 reality: the worker dies after ~30s idle, so state lives in
// chrome.storage.session and the device transport is (re)built on demand.

import { ethers, BrowserProvider, JsonRpcProvider } from "ethers";
import { signPending } from "../signing/pipelines.js";
import { IFACE as PIPE_IFACE } from "../core/abi.js";
import { readKingdom, signerPath } from "../core/chain.js";
import { stringifyErr } from "../core/util.js";
import { ALARMS, WATCH_AFTER_MS, WATCH_REARM_MS, WATCH_STUCK_AFTER_MS, UNDERFUNDED_PERIOD_MIN, GEOM, SK, anchoredRight } from "../core/config.js";
import { makeAudio } from "../core/audio.js";
import { door, roomDoor, appendLine } from "../core/obs.js";

// Event topics, derived at load from the signature strings (BOGEYS: never
// hand-typed — a topic is a regenerated value). The two events transact
// emits: the rotation, and the cargo verdict.
const ROTATION_TOPIC = ethers.keccak256(ethers.toUtf8Bytes("SignerIsChanged()"));
const OUTCOME_TOPIC = ethers.keccak256(ethers.toUtf8Bytes("TransactionIsSuccess(bool)"));

// Device selection in the plugin (GUI): the real Ledger through the offscreen
// hop, or the unlocked software wallet (effectiveDevice lives in devices.js).
// NO mock branch — mock devices are for integration/smoke scripts only
// .

// Chain context: ONE import, whole plugin (mode.js) — Sepolia production.
import { getRpc, CHAIN_ID, WALLET, FAMILY, getCurrentWallet, REGISTRY } from "../core/mode.js";
import { hasKeystore } from "../crypto/keystore.js";
import { setLockBadge, clearLockBadge, SOFTWARE_SESSION_KEYS, softwareDeviceFromLocal } from "../crypto/devices.js";
import { MESSAGE_LANE_STEM } from "../core/lane.js";
// NOTE: the era-constant REGISTRY literal below is retired — the
// registry follows mode.js (the Sepolia registry). Wallet-of-record
// resolution queries THAT registry's walletOf(deviceCrown).

const IFACE = PIPE_IFACE;

// The service worker's provider is LAZY
// sepoliaSetup gate): the user supplies the Sepolia RPC, so the URL is a
// promise-resolved value, not an import-time constant. providerReady
// awaits getRpc and caches; every site that needs the provider awaits it.
let _provider = null;
const providerReady = async () => {
  if (!_provider) {
    _provider = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  }
  return _provider;
};
// DOOR: rpc — the provider proxy is the worker's single RPC exit
// (ether's JsonRpcProvider is the unowned library; this proxy is our choke
// point). One in/out pair per call, id-paired: the method name + args in,
// the answer (or error) out.
const RPC_QUIET = new Set(["getBlockNumber"]);
const provider = new Proxy({}, {
  get: (_t, prop) => door(
    "rpc:" + String(prop),
    async (...args) => (await providerReady())[prop](...args),
    { quiet: RPC_QUIET.has(String(prop)) }
  ),
});


// ---- connect-gate pairing: connect is transactional with pairing.
// No stored flag anywhere: pair.html derives the truth from Chrome's own
// grant store (navigator.usb.getDevices) and reports the verdict here. The
// pending resolvers let eth_requestAccounts wait for that verdict, so a
// dapp can never be "connected but unpaired" — the silent-death state that
// cost the thirdweb session.
const pairWaiters = [];

function pairWaitersActive() { return pairWaiters.length > 0; }

function joinPendingPair() {
  return new Promise((resolve) => { pairWaiters.push(resolve); });
}

// Worker-side grant check (fast path): navigator.usb.getDevices is also
// callable from the worker context - Chrome's own answer, no gesture needed.
async function usbGrantHeld() {
  try {
    const devices = await navigator.usb.getDevices();
    return devices.some((d) => d.vendorId === 0x2c97); // Ledger vendor id
  } catch (e) {
    slog("[pair-gate] getDevices threw (" + (e?.message || e) + "); treating as unpaired");
    return false;
  }
}

function pairAndConnect() {
  return new Promise((resolve) => {
    pairWaiters.push(resolve);
    chrome.tabs.create({ url: "pair.html", active: true });
    slog("[pair-gate] opening pairing tab; connect will resolve when paired");
  });
}

function resolvePairWaiters(paired) {
  const waiters = pairWaiters.splice(0);
  for (const w of waiters) w(paired);
}

// ---- connect-auth (the notify window) ------------------------------
// The dapp-initiated door: eth_requestAccounts on a locked software wallet.
// The pairing gate above concerns the HARDWARE lane; this one concerns the
// SOFTWARE lane's credential. Both are "the wallet is not yet usable" gates;
// both open a surface and park the promise until the human answers.
const NOTIFY_UNLOCK_TIMEOUT_MS = 120000; // 2 min: typing a passphrase takes time

// THE LOCK BADGE: the icon wears a little golden
// lock while the software wallet is locked this lifetime — the user sees
// the wallet's state without opening anything. The badge lives in
// devices.js beside the unlock truth it mirrors (one mechanism for all
// unlock paths); the SW asserts it at boot, next to the session wipe.
// THE LOCK ICON'S SHADOW (notify-window unlock path): devices.js's
// setSoftwareDevice already reverts the icon; the notify-window's distinct
// path needs no second icon call. (Former badge clear retired with the
// badge itself — the icon swap is the whole mechanism now.)

// True when the connect needs an unlock: a software wallet EXISTS (a
// keystore record), the wallet of record is deployed, and the shared
// session truth says LOCKED. A ledger-lane user (no keystore) never sees
// the password prompt — their credential lives on the device.
async function connectAuthNeeded() {
  const { hasKey } = await hasKeystore();
  return !!hasKey && !(await softwareUnlockedInSession());
}

// SIGN-TIME UNLOCK: the password is demanded
// where the money moves — at sign time, from the confirm window's button —
// because a cached dapp (CoW remembers the connect) never re-asks, and a
// locked wallet must not sign. The connect-auth gate stays for dapps that
// DO ask; this is its twin for the gesture that cannot be cached: the
// human pressing Sign. Same predicate, same notify window, same plumbing.
async function signUnlockGate() {
  if (!(await connectAuthNeeded())) return { ok: true }; // unlocked (or ledger): no gate
  slog("[sign-gate] locked at sign time — spawning the unlock window");
  const ok = await notifyUnlockWindow();
  return { ok };
}

async function softwareUnlockedInSession() {
  const { [SK.SOFTWARE_UNLOCKED]: flag } = await chrome.storage.session.get([SK.SOFTWARE_UNLOCKED]);
  return !!flag;
}

// Open the notify window in its unlock state and wait for notifyReady.
// Resolve TRUE on unlock, FALSE on cancel/close/timeout — the caller owns
// the error grammar (4001), the window owns only the answer.
async function notifyUnlockWindow() {
  const ok = await new Promise(async (resolve) => {
    const claim = { resolve };
    INTERESTS.set("notifyReady", claim);
    setTimeout(() => {
      if (INTERESTS.get("notifyReady") === claim) {
        INTERESTS.delete("notifyReady");
        resolve(false); // timeout = refusal, not an error path of its own
      }
    }, NOTIFY_UNLOCK_TIMEOUT_MS);
    chrome.windows.create({
      type: "popup",
      url: "notify.html?state=unlock",
      ...GEOM.NOTIFY,
      ...(await anchoredRight(GEOM.NOTIFY.width)),
      focused: true,
    }).catch?.(() => resolve(false)); // window spawn refused = refusal
  });
  if (ok) {
    slog("[connect-auth] unlock witnessed — resolving the dapp's connect");
    await clearLockBadge(); // unlocked this lifetime — the gold lock comes off
  } else {
    slog("[connect-auth] unlock refused/timeout — rejecting the dapp's connect");
  }
  await notifyClose();
  return ok;
}

// Anchor-of-life: close every notify window (resolve, cancel, timeout,
// supersede all end the same way — the window never lingers).
async function notifyClose() {
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ["popup"] });
    for (const w of wins) {
      for (const t of (w.tabs || [])) {
        if (t.url?.includes("notify.html")) chrome.windows.remove(w.id).catch?.(() => {});
      }
    }
  } catch {}
}


// ---- log mirror: ring buffer readable from the page via getLogs ----
// : also mirrored into chrome.storage.local("swlog") so a page can
// read the log WITHOUT waking the worker log (page contexts die and take
// their LOGBUF questions with them; storage.local survives). Persistent by
// design during live-fire debugging — DO NOT use in production builds.
const LOGBUF = [];
// ONE WRITER PER CONTEXT (re-tightened with the door log):
// slog's mirror and obslog's appends share obs.js's single serialized chain
// (appendLine). Before this, the door lines (obslog) and console lines
// (slog->logMirror) ran two independent get->push->set chains in the same
// worker and clobbered each other — a lost door.deviceCall.err proved it.
function logMirror(line) {
  try { appendLine(line); } catch {}
}
function slog(...parts) {
  const line = new Date().toISOString().slice(11, 23) + " " + parts.map(p =>
    typeof p === "object" ? JSON.stringify(p) : String(p)).join(" ");
  LOGBUF.push(line);
  if (LOGBUF.length > 400) LOGBUF.shift();
  logMirror("[sw] " + line);
  try { origLog("[sw]", line); } catch {}
}
const origLog = console.log.bind(console), origErr = console.error.bind(console);
// obslog already writes its own timed line into the same swlog — re-routing
// its console echo through slog would stamp it twice (and double the log
// entry). Obslog lines start with "HH:MM:SS.mmm [" — pass those through.
const OBSLOG_LINE = /^\d\d:\d\d:\d\d\.\d\d\d \[/;
console.log = (...a) => { origLog(...a); if (!(a.length === 1 && typeof a[0] === "string" && OBSLOG_LINE.test(a[0]))) slog(...a); };
console.error = (...a) => { origErr(...a); slog("ERR", ...a); };



// ---------- device consult via offscreen document ----------
// MV3 workers have no WebUSB; the offscreen document owns the transport
// and speaks for the device. Every call is a message hop.
async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument?.() ?? false;
  if (!has) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification: "Hardware wallet (Ledger) USB transport; WebUSB is unavailable in service workers. AUDIO_PLAYBACK: the offscreen document also sounds the bundled success fanfare — Chrome requires this reason for audio in offscreen contexts.",
    });
    console.log("[succession-send] offscreen document created");
  } else {
    console.log("[succession-send] offscreen document already up");
  }
}

// THE STALE-OFFSCREEN RECOVERY (lived: a Ledger re-enumeration —
// unplug/replug/reboot — left the offscreen document's navigator.usb handing
// back the DEAD device object; every later open answered "The device was
// disconnected" while the page context opened the SAME device fine. A fresh
// document gets a live object: close the offscreen, re-create, retry ONCE.
// Measured: the retry succeeded immediately.
const STALE_OFFSCREEN_RE = /disconnected|open on '?(USBDevice)|device was disconnected/i;

function sendToOffscreen(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (res) => {
      if (chrome.runtime.lastError) {
        return reject(new Error(chrome.runtime.lastError.message));
      }
      if (!res) return reject(new Error("offscreen returned nothing"));
      if (!res.ok) return reject(new Error(res.error || "device error"));
      resolve(res);
    });
  });
}

async function deviceCallRaw(payload) {
  await ensureOffscreen();
  try {
    return await sendToOffscreen(payload);
  } catch (e) {
    if (!STALE_OFFSCREEN_RE.test(String(e?.message || e))) throw e;
    console.log("[succession-send] stale offscreen (device re-enumerated) — rebuilding and retrying once:", e?.message || e);
    slog("[devicereset] stale offscreen — close + recreate + retry", String(e?.message || e));
    try { await chrome.offscreen.closeDocument?.(); } catch {}
    await ensureOffscreen();
    return await sendToOffscreen(payload);
  }
}

// DOOR: deviceCall — the offscreen arbitration hop (the USB boundary).
// The door log's in/out pair replaces the old ad-hoc -> / <- lines: ids
// pair the request and its answer, so the gap is visible (the 470ms
// answer of was the diagnosis; a 1ms answer is the signature of
// something answering other than the door).
const deviceCall = door("deviceCall", deviceCallRaw);

// THE PROOF RELAY (the offscreen-pool fix): same offscreen hop, no
// USB — ensures the document is up (it is created on demand, and a sign
// starts with it down), then sends the proof request there. The offscreen
// document runs parallelProof with its own worker pool and answers the
// proof shape the pipeline expects.
async function deviceCallRelayProof(args) {
  await ensureOffscreen();
  const res = await new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ kind: "proof:parallel", args }, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!r) return reject(new Error("offscreen returned nothing (proof:parallel)"));
      resolve(r);
    });
  });
  if (!res.ok) throw new Error(res.error || "proof:parallel (offscreen) failed");
  return res;
}

// DEVICE adapter: pipeline device ops ride the offscreen hop (WebUSB is
// stripped from service workers — runSigning's first live dapp drive
// died on navigator.usb.requestDevice, which is the offscreen's whole job).
const DEVICE = {
  getAddress: async (path) => (await deviceCall({ kind: "device:getAddress", path })).address,
  // THE STEM READ (the message lane's parent read
  // needs chainCode too — ledgerjs only returns it when boolChaincode is
  // set (Eth.js: getAddress(path, boolDisplay, boolChaincode)). The flag
  // rides the offscreen hop; the stem xpub (§V fast mine) is built from
  // (publicKey, chainCode) by makeFastNode/encodeXpub.
  getStem: async (path) => {
    const r = await deviceCall({ kind: "device:getAddress", path, chaincode: true });
    if (!r.chainCode) throw new Error("device stem read: chainCode missing from the ledger answer");
    return { address: r.address, publicKey: r.publicKey, chainCode: r.chainCode };
  },
  signTransaction: async (path, rawHexNoPrefix) =>
    (await deviceCall({ kind: "device:signTransaction", path, rawHexNoPrefix })).sig,
};

// The device names the signer; we never recall it (derive, never store).
// The lock-wallet path is m/44'/60'/235711'/<blockOrigin>'/<hdPathIndex>.
async function deriveKing(blockOrigin, i) {
  const path = signerPath(blockOrigin, i);
  const r = await deviceCall({ kind: "device:getAddress", path });
  return { path, address: r.address };
}

// wallet state, read from the chain at connect time (: derive, don't configure).
// The read lives in the hoard (succession_library.readKingdom); this wrapper
// keeps background call sites unchanged and maps the field names.
async function resolveWallet() {
  // DEVICE-ANCHORED RESOLUTION$1
  // "you need to query the current SerialRegistry (the balance page knows
  // who it is) and do walletOf, and then you will have the right wallet."
  // The wallet of record is NOT a stored hint — it is whatever the REGISTRY
  // says the DEVICE's current key rules. Ground truth, in order:
  //  1. derive the signer on the DEVICE at the current lane index (the current signer)
  //  2. walletOf(crown) on the SerialRegistry — the answer IS the wallet
  // Fallback: a stored currentWallet may seed the current signer check.
  // Witness that forced this: signer mismatch 0x133c… (chain) vs 0x4bEb…
  // (device) — the stored record named a wallet whose signer the DEVICE does
  // not hold at the queried lane; walletOf(deviceCrown) is the truth.
  const REGISTRY_IFACE_MINI = new ethers.Interface([
    "function walletOf(address) view returns (address)",
  ]);
  // LANE FOR the current signer = 0 (recursion-break fix, — the recursion bug):
  // this function used to ask getKingdom for the lane index, but
  // getKingdom itself begins with resolveWallet — mutual recursion,
  // each cycle re-entering the device mutex, the pipeline parked forever
  // at "Opening confirmation…". the current signer is registered at lane 0 by the
  // ritual (signer-0 IS the current signer); hard-read lane 0 for the walletOf
  // probe. The full signer check (lane from the wallet's hdPathIndex,
  // heir derivation, mismatch refusal) still runs in the sign pipeline.
  // The no-lock software wallet is the default seat: when its secret is in
  // local storage, the current signer derives from IT — never from the Ledger hop.
  // (Ledger-lane handlers call DEVICE directly and stay untouched.)
  const sw = await softwareDeviceFromLocal();
  // The registry is keyed by the REGISTRY KEY — the pointer: the
  // mnemonic's canonical m/44'/60'/0'/0/0 address (the family-independent
  // recovery entry). (The first signer sits at the deploy block's height,
  // which a restored seed cannot know; the pointer is the constant path.)
  const funderAddr = sw ? await sw.getAddress("44'/60'/0'/0/0") : await DEVICE.getAddress("44'/60'/0'/0/0");
  const regAddr = REGISTRY;
  const ret = await provider.call({
    to: regAddr,
    data: REGISTRY_IFACE_MINI.encodeFunctionData("walletOf", [funderAddr]),
  });
  const walletAddr = ethers.getAddress("0x" + ret.slice(26));
  if (walletAddr !== ethers.ZeroAddress) return walletAddr;
  // No wallet registered for this device's signer: fall back per environment.
  const cur = await getCurrentWallet();
  if (cur) return cur;
  throw new Error("No wallet of record — deploy a kingdom before sending.");
}

async function getKingdom() {
  console.log("[succession-send] stage: getKingdom entered");
  try {
    const wallet = await resolveWallet();
    const kd = await readKingdom(provider, wallet);
    console.log("[succession-send] stage: kingdom read", kd);
    return kd;
  } catch (e) {
    console.error("[succession-send] getKingdom FAILED:", e?.stack || e?.message || String(e));
    throw e;
  }
}

// ---------- human confirmation surface ----------
// eth_sendTransaction pauses for a popup preview: what the dapp asked for,
// and what the succession translation will do on-chain. The device screen
// remains the signature authority; this is feedback, not a second guard.
//
// THE ONE-LISTENER LAW (the completion of the route-table refactor):
// exactly ONE chrome.runtime.onMessage listener in the whole worker — the
// dispatcher at the bottom. A flow that needs a message for a while does
// NOT register a listener; it CLAIMS an interest: waitFor(kind) puts its
// promise in the table, the dispatcher resolves it when the message comes.
// The claim's absence is its inertness (a done with nobody waiting falls
// through to the rooms and is a no-op). The claim exists only as a local
// promise in the waiting flow — there is no module-level "is a confirm
// open" state to keep in sync, and the entry is deleted the instant it is
// consumed (one-shot by construction, including the timeout).
const INTERESTS = new Map(); // kind -> { resolve, reject }
function waitFor(kind, timeoutMs) {
  return new Promise((resolve, reject) => {
    const claim = { resolve, reject };
    INTERESTS.set(kind, claim);
    if (timeoutMs) {
      setTimeout(() => {
        if (INTERESTS.get(kind) === claim) {
          INTERESTS.delete(kind);
          chrome.action.setBadgeText({ text: "" });
          reject({ code: 4001, message: "Confirmation timed out" });
        }
      }, timeoutMs);
    }
  });
}
// The dispatcher's one branch: a message whose kind somebody claimed goes
// to the waiter and NOWHERE ELSE (return false — no room, no sendResponse).
function settleInterest(msg, sender) {
  if (!msg?.kind) return false;
  const claim = INTERESTS.get(msg.kind);
  if (!claim) return false;
  if (sender?.id !== chrome.runtime.id) return false;
  INTERESTS.delete(msg.kind);
  claim.resolve(msg);
  return true;
}
// (msgListener/resolveMsgSigning are gone: the message-sign flow now
// claims the same "done" interest the send flow claims — one mechanism
// for both confirm windows.)
// Shared confirmation prelude (milestone): badge on, payload staged, real OS
// window up. The two confirmation surfaces (message-sign, tx-sign) were
// copy-paste twins differing only in resolver mechanics — this prelude is
// the part that was duplicated verbatim. chrome.windows.create, never
// chrome.action.openPopup: a SW-originated openPopup is gesture-gated and
// silently fails on dapp-driven requests (first observed).
async function openConfirmWindow(tag, details) {
  await chrome.action.setBadgeText({ text: "!" });
  await chrome.action.setBadgeBackgroundColor({ color: "#6d4aff" });
  await chrome.storage.session.set({ [SK.PENDING_CONFIRM]: details });
  try {
    await chrome.windows.create({ type: "popup", url: "confirm.html", ...GEOM.CONFIRM, ...(await anchoredRight(GEOM.CONFIRM.width)), focused: true });
  } catch (e) {
    console.error(`[${tag}] confirm window create failed:`, e?.message || String(e));
  }
}

// ---- PENDING INTENTS (feature 1, -------------------
// A signing request the human never decided on (confirm timeout, window
// closed without signing, unlock refused) would simply die — the dapp heard
// a rejection, but the INTENT was real and is replayable. Park it.
//
// Citizen rules: PENDING_CONFIRM is NOT reused (one slot, last-writer-wins —
// the confirm window owns it); this is its own capped session array. Only
// UNDECIDED deaths park (a Cancel or an error is a decision — never parked).
// Replay rides the existing confirmWithUser: same window, same sign pipeline,
// same watch arming. Nothing auto-signs.
const PENDING_INTENTS_CAP = 20;

async function parkPendingIntent(details) {
  try {
    const { [SK.PENDING_INTENTS]: list } = await chrome.storage.session.get([SK.PENDING_INTENTS]);
    const next = Array.isArray(list) ? list : [];
    next.push({
      id: "pi_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      addedAt: Date.now(),
      origin: details.origin ?? null,
      to: details.to ?? null,
      value: details.value ?? "0",
      data: details.data ?? null,
      messageHex: details.messageHex ?? null,
      messagePreview: details.messagePreview ?? null,
      isMessage: details.messageHex != null,
    });
    while (next.length > PENDING_INTENTS_CAP) next.shift(); // cap: oldest evicted
    await chrome.storage.session.set({ [SK.PENDING_INTENTS]: next });
    slog("[pending] parked an undecided signing request (" + next.length + " pending)");
    // Badge only when no confirm window is alive (the "!" belongs to it).
    const { [SK.PENDING_CONFIRM]: live } = await chrome.storage.session.get([SK.PENDING_CONFIRM]);
    if (!live) {
      await chrome.action.setBadgeText({ text: "…" });
      await chrome.action.setBadgeBackgroundColor({ color: "#b5651d" });
    }
  } catch (e) {
    console.error("[pending] park failed:", e?.message || e); // never break the confirm path
  }
}

async function listPendingIntents() {
  const { [SK.PENDING_INTENTS]: list } = await chrome.storage.session.get([SK.PENDING_INTENTS]);
  return Array.isArray(list) ? list : [];
}

async function clearPendingIntent(id) {
  const list = await listPendingIntents();
  const next = id == null ? [] : list.filter((p) => p.id !== id);
  await chrome.storage.session.set({ [SK.PENDING_INTENTS]: next });
  if (!next.length) await chrome.action.setBadgeText({ text: "" });
  return next.length;
}

async function confirmMessageWithUser(details) {
  const done = waitFor("done");
  await openConfirmWindow("succession-msg", details);
  const msg = await done; // the window's done message, as-is
  if (msg.signature) return msg.signature;
  // UNDECIDED deaths park (feature 1); Cancel is a DECISION (never parked).
  if (/closed without signing/i.test(msg.error || "")) {
    await parkPendingIntent({ ...details, origin: details.origin ?? null });
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

// ---- serial_signPersonal: the height-bound blob pipeline ---------
// Shape-validate, capture origin, hand the decision to the human (the same
// confirm window, serial mode), then run serialSignPersonal with the
// artifact the deployment left behind. The ARTIFACT is the schedule memory:
// serialKeystore holds the encrypted mnemonic; the mined schedule
// (addresses/paths/peaks/width) rode the setupHandoff and is persisted to
// THE SCHEDULE IS NOT STATE
// retired): the signing path derives identity on demand (mnemonic →
// firstSigner → Registry.walletOf → wallet, scheduleOrigin from the contract)
// and takes its only memory (the mined schedule's peaks) from session.
// loadSerialArtifact and the SERIAL_ARTIFACT_KEY constant died with it.

async function handleSerialSign(dataArg, heightArg) {
  // message normalization identical to handleSignMessage (hex or utf-8).
  let raw, preview;
  if (typeof dataArg === "string" && /^0x[0-9a-fA-F]*$/.test(dataArg)) {
    const bytes = ethers.getBytes(dataArg);
    raw = dataArg.slice(2).toLowerCase();
    preview = new TextDecoder().decode(bytes);
  } else if (typeof dataArg === "string") {
    raw = ethers.hexlify(ethers.toUtf8Bytes(dataArg)).slice(2);
    preview = dataArg;
  } else {
    throw ({ code: -32602, message: "unsupported message param type" });
  }
  let heightNum;
  try { heightNum = Number(BigInt(heightArg)); } catch { throw ({ code: -32602, message: `height must be an integer (got ${heightArg})` }); }
  if (!Number.isFinite(heightNum) || heightNum < 0)
    throw ({ code: -32602, message: `height must be a non-negative integer (got ${heightArg})` });

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const origin = tabs[0]?.url ? new URL(tabs[0].url).origin : null;

  // THE HUMAN DECIDES FIRST (the confirm window is the signing context):
  // the decision surface shows message, height, window identity, and the
  // perishability note. Only after the Sign click does the pipeline run —
  // the artifact loads INSIDE the window (post-unlock), never in the SW.
  const result = await confirmSerialWithUser({
    serial: true,
    messageHex: raw,
    messagePreview: preview.slice(0, 200),
    height: String(heightArg),
    origin,
  });
  return result; // the ABI-encoded blob string
}

async function confirmSerialWithUser(details) {
  const done = waitFor("done");
  await openConfirmWindow("succession-serial", details);
  const msg = await done;
  if (msg.blob) return msg.blob; // the ABI-encoded blob
  if (/closed without signing/i.test(msg.error || "")) {
    await parkPendingIntent({ ...details, origin: details.origin ?? null });
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

// serial_signTypedData (typed_data branch): the typed sibling of
// handleSerialSign. The payload is the eth_signTypedData_v4 shape; the
// confirm window shows the typed fields (types + domain + message) plus
// the height, and only after the Sign click does the popup hash the
// EIP-712 digest and run the shared serial pipeline (serialSignTypedData).
async function handleSerialTypedSign(typedData, heightArg) {
  if (!typedData || typeof typedData !== "object" || !typedData.types || !typedData.domain || typedData.message == null)
    throw ({ code: -32602, message: "typedData needs { types, domain, message }" });
  let heightNum;
  try { heightNum = Number(BigInt(heightArg)); } catch { throw ({ code: -32602, message: `height must be an integer (got ${heightArg})` }); }
  if (!Number.isFinite(heightNum) || heightNum < 0)
    throw ({ code: -32602, message: `height must be a non-negative integer (got ${heightArg})` });

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const origin = tabs[0]?.url ? new URL(tabs[0].url).origin : null;

  // What the human reviews: the typed fields, rendered field by field (not
  // a JSON dump). types/message are untrusted page input — preview only.
  const typeLines = [];
  try {
    for (const [typeName, fields] of Object.entries(typedData.types || {})) {
      if (typeName === "EIP712Domain") continue;
      typeLines.push(`${typeName}(${(fields || []).map((f) => `${f.type} ${f.name}`).join(",")})`);
    }
  } catch { /* preview only */ }
  const preview = {
    primaryType: typedData.primaryType || Object.keys(typedData.types || {})[0] || "?",
    typeLines,
    domain: typedData.domain,
    message: typedData.message,
  };

  const result = await confirmSerialTypedWithUser({
    serial: true,
    serialTyped: true,
    // display shape for the confirm surface (types left out of the preview)
    preview,
    // the FULL payload the wallet hashes at Sign time (serialSignTypedData
    // needs { types, domain, message }; the preview alone is not enough)
    typedData,
    height: String(heightArg),
    origin,
  });
  return result; // the ABI-encoded blob string
}

async function confirmSerialTypedWithUser(details) {
  const done = waitFor("done");
  await openConfirmWindow("succession-serial-typed", details);
  const msg = await done;
  if (msg.blob) return msg.blob; // the ABI-encoded blob
  if (/closed without signing/i.test(msg.error || "")) {
    await parkPendingIntent({ ...details, origin: details.origin ?? null });
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

async function handleSignMessage(method, from, dataArg) {
  console.log("[succession-msg] stage: entered", method);
  if (!dataArg) throw ({ code: -32602, message: "missing message param" });
  // Normalize to raw hex (no 0x) for the device; preview for the window.
  let raw, preview;
  if (typeof dataArg === "string" && /^0x[0-9a-fA-F]*$/.test(dataArg)) {
    const bytes = ethers.getBytes(dataArg);
    raw = dataArg.slice(2).toLowerCase();
    preview = new TextDecoder().decode(bytes);
  } else if (typeof dataArg === "string") {
    // Some clients send UTF-8 directly; normalize ourselves.
    raw = ethers.hexlify(ethers.toUtf8Bytes(dataArg)).slice(2);
    preview = dataArg;
  } else {
    throw ({ code: -32602, message: "unsupported message param type" });
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const origin = tabs[0]?.url ? new URL(tabs[0].url).origin : null;
  console.log("[succession-msg] stage: opening confirm window, bytes:", raw.length / 2);
  const signature = await confirmMessageWithUser({
    messageHex: raw,
    messagePreview: preview.slice(0, 200),
    origin,
  });
  console.log("[succession-msg] stage: message signed");
  return signature;
}

// ---------- human confirmation surface ----------
// The popup IS the signing context: the Sign click is the user gesture
// WebUSB requires, so the whole device pipeline runs there (D3 + gesture).
async function confirmWithUser(details) {
  const done = waitFor("done", 300000); // 5 min: device review takes time
  await openConfirmWindow("succession-send", details);

  // The window's done message: hash (tx), signature (message-sign), or
  // error. /5 min: the machine was never waited on — the promise is.
  let msg;
  try {
    msg = await done;
  } catch (e) {
    // Timeout is an UNDECIDED death (feature 1): park the intent, then
    // surface the rejection to the dapp as before.
    await parkPendingIntent({ ...details, origin: details.origin ?? null });
    throw e;
  }
  chrome.action.setBadgeText({ text: "" });
  // Snapshot the payload for the clearing-tx path BEFORE removal: the
  // stuck-tx button reconstructs the replacement from it later, and it
  // cannot rely on pendingConfirm surviving (it dies here by design).
  const payloadSnapshot = (await chrome.storage.session.get([SK.PENDING_CONFIRM])).pendingConfirm ?? null;
  chrome.storage.session.remove(SK.PENDING_CONFIRM);
  if (msg.hash) {
    //  fix (now structural): every broadcast arms the watch and
    // persists its payload — the bypass existed only because this path
    // and runSigning had drifted apart. One sequence, no exceptions.
    await afterBroadcast(msg.hash, payloadSnapshot);
    return msg.hash;
  }
  if (msg.signature) return msg.signature;
  // UNDECIDED deaths park (feature 1); Cancel is a DECISION (never parked).
  // "Window closed without signing" = abandonment (popup.js's beforeunload);
  // everything else carrying an error was a human answer.
  if (/closed without signing/i.test(msg.error || "")) {
    await parkPendingIntent({ ...details, origin: details.origin ?? null });
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

// THE SCRAPE PATH: the balance page's scrape
// dialog knocks {method:"scrapeRequest"}; the worker opens the SAME confirm
// window in its scrape mode, the window signs via scrapePending, and the
// worker answers the hash. No parking on an undecided scrape: the intent is
// terminal (a parked scrape replayed through signPending would be a transact
// to the destination — a wrong-verb replay we never want). No payload
// snapshot either: the stuck-tx re-sign is a transact reconstructor.
async function confirmScrapeWithUser(details) {
  const done = waitFor("done", 300000); // 5 min: device review takes time
  await openConfirmWindow("succession-scrape", details);
  const msg = await done;
  chrome.action.setBadgeText({ text: "" });
  chrome.storage.session.remove(SK.PENDING_CONFIRM);
  if (msg.hash) {
    await afterBroadcast(msg.hash, null); // still arms the tx watch
    return msg.hash;
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

async function handleScrapeRequest(params) {
  const to = params?.to;
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(to)))
    throw { code: -32602, message: "scrape destination must be a 0x… 40-hex address" };
  const walletAddr = await resolveWallet();
  const walletBalance = await provider.getBalance(walletAddr);
  return await confirmScrapeWithUser({
    scrape: true,
    to,
    origin: null,
    walletBalance: walletBalance.toString(),
  });
}

// THE LOCK PATH: the balance page's Lock button knocks {method:"lockRequest"};
// the worker opens the SAME confirm window in its lock mode, the window signs
// via lockPending, and the worker answers the hash. No parking on an undecided
// lock (same reasoning as scrape: the intent is terminal).
async function confirmLockWithUser(details) {
  const done = waitFor("done", 300000);
  await openConfirmWindow("succession-lock", details);
  const msg = await done;
  chrome.action.setBadgeText({ text: "" });
  chrome.storage.session.remove(SK.PENDING_CONFIRM);
  if (msg.hash) {
    await afterBroadcast(msg.hash, null);
    return msg.hash;
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

async function handleLockRequest() {
  const walletAddr = await resolveWallet();
  const walletBalance = await provider.getBalance(walletAddr);
  const kd = await readKingdom(provider, walletAddr);
  return await confirmLockWithUser({
    lock: true,
    origin: null,
    hdPathIndex: kd.hdPathIndex,
    walletBalance: walletBalance.toString(),
  });
}

// THE SET-STIPEND PATH: the balance page's Set Stipend button knocks
// {method:"setStipendRequest", params:[newStipendWei]}; the worker opens the
// SAME confirm window in its setStipend mode, the window signs via
// setStipendPending, and the worker answers the hash.
async function confirmSetStipendWithUser(details) {
  const done = waitFor("done", 300000);
  await openConfirmWindow("succession-setstipend", details);
  const msg = await done;
  chrome.action.setBadgeText({ text: "" });
  chrome.storage.session.remove(SK.PENDING_CONFIRM);
  if (msg.hash) {
    await afterBroadcast(msg.hash, null);
    return msg.hash;
  }
  throw { code: 4001, message: msg.error || "rejected" };
}

async function handleSetStipendRequest(newStipendWei) {
  const walletAddr = await resolveWallet();
  const walletBalance = await provider.getBalance(walletAddr);
  const kd = await readKingdom(provider, walletAddr);
  await confirmSetStipendWithUser({
    setStipend: true,
    origin: null,
    newStipend: String(newStipendWei),
    currentStipend: String(kd.stipend ?? "0"),
    hdPathIndex: kd.hdPathIndex,
    walletBalance: walletBalance.toString(),
  });
}

// ---------- the ERC translation (D2): dapp send -> transact ----------
// Dapp tx params arrive as hex strings (EIP-1193 convention). Normalize.
function num(x) {
  if (x == null) return 0n;
  if (typeof x === "bigint") return x;
  if (typeof x === "number") return BigInt(x);
  return BigInt(x); // "0x..." hex or decimal string — BigInt parses both
}

// ONE SEND AT A TIME (the alert-chain stand-down). When a dapp
// retries eth_sendTransaction while the confirm window is open (CoW's
// provider re-sends when its promise lingers), every retry used to re-run
// the pipeline from the top — getKingdom -> DEVICE.getAddress — a
// thundering herd hammering the one offscreen transport while the confirm
// window's own device call was in flight (the failed sign: pageDeviceCall
// got a fast not-ok from a busy transport). The retry JOINS the pending
// send instead: same promise, same confirm window, one device consult.
let pendingSend = null;

function handleSendTransaction(txParams) {
  if (pendingSend) {
    console.log("[succession-send] retry while a send is pending — joining the open confirm");
    return pendingSend;
  }
  pendingSend = handleSendTransactionInner(txParams).finally(() => { pendingSend = null; });
  return pendingSend;
}

async function handleSendTransactionInner(txParams) {
  console.log("[succession-send] stage: entered");
  if (txParams.chainId != null && Number(txParams.chainId) !== CHAIN_ID && parseInt(txParams.chainId, 16) !== CHAIN_ID)
    throw ({ code: 4902, message: "This wallet speaks its configured chain only" });

  console.log("[succession-send] stage: chainId checked");
  const kd = await getKingdom();
  console.log("[succession-send] stage: kingdom read", kd);

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const origin = tabs[0]?.url ? new URL(tabs[0].url).origin : null;
  console.log("[succession-send] stage: handing to popup (gesture context)");
  const walletAddr = await resolveWallet();
  const walletBalance = await provider.getBalance(walletAddr);
  console.log("[succession-send] stage: balance read", walletBalance?.toString());
  console.log("[succession-send] stage: opening confirm popup");
  const hash = await confirmWithUser({
    origin,
    to: txParams.to,
    value: txParams.value != null ? num(txParams.value).toString() : "0",
    data: txParams.data ?? "0x",
    walletBalance: walletBalance.toString(),
  });
  console.log("[succession-send] stage: popup completed, hash", hash);
  return hash;
}

// ---------- popup data: balances only (D6) ----------
async function popupData() {
  const walletAddr = await resolveWallet(); // the wallet of record, not the harness constant
  const kd = await getKingdom();
  const [ethBal, reignCheck] = await Promise.all([
    provider.getBalance(walletAddr),
    kd, // no lineage display; registration check happens per-send, not per-popup
  ]);
  return {
    wallet: walletAddr,
    chainId: CHAIN_ID,
    eth: ethers.formatEther(ethBal),
  };
}

// ---------- EIP-1193 surface ----------
async function handleRequest(method, params) {
  switch (method) {
    // Chain management (EIP-3326 / EIP-3085): we serve exactly one chain.
    // Switching TO Sepolia succeeds trivially (already there — a no-op, per
    // spec: return null, the dapp listens for chainChanged); anything else
    // is refused in the spec's own grammar: 4902 (unrecognized chain) rather
    // than 4200 (method not supported), so dapps treat us as a Sepolia wallet
    // rather than a broken one.
    // Lab/dev power tools: let the operator's automation reload the
    // extension and read the manifest receipt without chrome://extensions.
    // succession_reload: full cold reload - same as the toolbar arrow.
    // NOTE: web-reachable (any site can call it) - acceptable annoyance for
    // the example-plugin era (worst case: a reload); gate behind a dev flag
    // or origin allowlist before any public release.
    case "succession_reload":
      setTimeout(() => chrome.runtime.reload(), 50);
      return "reloading";
    case "succession_version":
      return chrome.runtime.getManifest().version;
    // First-run pairing surface: opens a real window in the
    // extension's own origin - the only context where a click-driven
    // requestDevice stores a grant this extension's offscreen can use.
    case "succession_pair":
      // Regular TAB, not a type:"popup" window (experiment): the
      // chooser renders from regular pages (ceremony.html proved it) but
      // auto-failed in ~3ms from the popup-type window ("No device
      // selected" with no visible chooser). If pairing works here, the
      // confirm window switches to a tab too.
      chrome.tabs.create({ url: "pair.html", active: true });
      return "pairing tab opened";
    case "wallet_switchEthereumChain":
    case "wallet_addEthereumChain": {
      const want = parseInt(params?.[0]?.chainId, 16);
      if (want === CHAIN_ID) return null;
      throw ({ code: 4902, message: `This wallet speaks its configured chain only (requested chainId 0x${want?.toString(16)})` });
    }
    case "eth_requestAccounts":
    case "eth_accounts": {
      // D1: the account IS the wallet contract. But connect is gated on
      // pairing: if Chrome holds no Ledger grant for this
      // extension, the pair tab opens first and this promise resolves only
      // after pair.html reports a grant exists. Already paired -> instant.
      //
      // THE PAIR GATE IS A HARDWARE-LANE CONCERN$1
      // the hosted dapp's connect on a software wallet opened pair.html —
      // a connect that never touches the Ledger. The no-lock software seat
      // (softwareMnemonicLocal, the same truth resolveWallet prefers) has
      // no USB grant to demand; only the Ledger lane does.
      const swSeat = !!(await softwareDeviceFromLocal());
      if (method === "eth_requestAccounts" && !swSeat && pairWaitersActive()) {
        // Another connect is mid-pairing: join it, don't spawn a second tab.
        await joinPendingPair();
      } else if (method === "eth_requestAccounts" && !swSeat && !(await usbGrantHeld())) {
        // No grant held: the pair gate is a hardware-workflow concern.
        await pairAndConnect();
      }
      // THE CONNECT-AUTH GATE: the password opens
      // the WALLET, not each spend — and a dapp's connect is the moment the
      // wallet transitions closed -> open. eth_accounts stays SILENT
      // (report nothing when locked; the standard's politeness). Only the
      // dapp's explicit eth_requestAccounts on a locked software wallet
      // wakes the notify window, and the request waits for the verdict.
      if (method === "eth_requestAccounts" && await connectAuthNeeded()) {
        const ok = await notifyUnlockWindow();
        if (!ok) throw ({ code: 4001, message: "User rejected the connect request" });
      }
      return [await resolveWallet()]; // dapps see the wallet of record, not the harness constant
    }
    case "eth_chainId":
      return "0x" + CHAIN_ID.toString(16); // from mode.js, never hardcoded
    case "net_version":
      return String(CHAIN_ID);
    // Message signing: personal_sign is the SIWE sign-in path.
    // The signature is the current signer key's (device at current index); the
    // wallet contract has no ERC-1271 validator, so contract-level
    // signature verification is not possible today - dapps that verify
    // the recovered address directly work; those that call isValidSignature
    // on the contract will not (recorded, -informed).
    case "personal_sign": {
      const [dataArg, from] = params || [];
      if (from && from.toLowerCase() !== (await resolveWallet()).toLowerCase())
        throw ({ code: -32602, message: "unknown account (this wallet serves only its own contract address)" });
      return handleSignMessage("personal_sign", from, dataArg);
    }
    // Legacy eth_sign: the Ledger app has no raw-hash signing op in its
    // EIP-191 surface, and eth_sign signs ARBITRARY 32-byte hashes - a
    // blanket-approval hazard modern dapps avoid. Refused by name.
    case "eth_sign":
      throw ({ code: 4200, message: "eth_sign (arbitrary hash signing) is refused by this wallet; dapps should use personal_sign" });
    // serial_signPersonal: the height-bound, schedule-bound claim.
    // params: [message (hex or utf-8), height (number/decimal string)].
    // The blob flow runs entirely in handleSerialSign; this case only
    // validates shape and refuses the Ledger lane by name (firmware cannot
    // sign a non-EIP-191 preimage — the message says so,.
    case "serial_signPersonal": {
      const [dataArg, heightArg] = params || [];
      if (dataArg == null || heightArg == null)
        throw ({ code: -32602, message: "serial_signPersonal expects [message, height]" });
      if ((await softwareDeviceFromLocal()) == null)
        throw ({ code: 4200, message: "serial signing needs the software lane — the Ledger does not yet implement serial signing (firmware cannot sign a non-EIP-191 preimage)" });
      return handleSerialSign(dataArg, heightArg);
    }
    // serial_signTypedData (typed_data branch): the typed-data
    // sibling. Same shape law (validate, capture origin, human decides
    // first, pipeline post-Sign), same blob returned. params:
    // [ { types, primaryType, domain, message }, height ] — the payload an
    // eth_signTypedData_v4 dapp already builds.
    case "serial_signTypedData": {
      const [typedData, heightArg] = params || [];
      if (!typedData || typeof typedData !== "object" || !typedData.types || !typedData.domain || typedData.message == null)
        throw ({ code: -32602, message: "serial_signTypedData expects [typedData, height]" });
      if (heightArg == null)
        throw ({ code: -32602, message: "serial_signTypedData expects [typedData, height]" });
      if ((await softwareDeviceFromLocal()) == null)
        throw ({ code: 4200, message: "serial signing needs the software lane — the Ledger does not yet implement serial signing (firmware cannot sign a non-EIP-191 preimage)" });
      return handleSerialTypedSign(typedData, heightArg);
    }
    case "eth_sendTransaction": {
      const [txParams] = params;
      if (!txParams) throw ({ code: -32602, message: "missing tx params" });
      if (txParams.from && txParams.from.toLowerCase() !== (await resolveWallet()).toLowerCase())
        throw ({ code: -32602, message: "unknown account (this wallet serves only its own contract address)" });
      return handleSendTransaction(txParams);
    }
    // Pass-through reads and receipts to the public RPC.
    case "eth_getBalance":
    case "eth_getTransactionReceipt":
    case "eth_getTransactionByHash":
    case "eth_blockNumber":
    case "eth_gasPrice":
    case "eth_getCode":
    case "eth_call":
    case "eth_estimateGas":
      return provider.send(method, params || []);
    case "succession_clear_stuck_tx":
      return clearStuckTx();
    case "succession_getLogs":
      return [...LOGBUF];
    // The hosted connect page tells the extension the deployment landed
    // : the page has the receipt, so it says so —
    // but the REGISTRY is the authority (verify, never trust the page):
    // walletOf(firstSigner) must answer a non-zero wallet before the setup
    // tab is raised. The page then closes itself. The setup tab's own poll
    // is already watching walletOf and will flow to the balance on its beat.
    case "succession_deploymentIncluded": {
      // THE PAGE NAMES THE REGISTRY KEY IT JUST DEPLOYED UNDER: the
      // pointer (the wallet mnemonic's canonical 44'/60'/0'/0/0 address)
      // that createWallet recorded in walletOf[registryKey]. NOT the
      // courier (msg.sender who paid) and NOT firstSigner (the seat at the
      // deploy block) — neither is a registry key.
      const registryKey = params?.[0];
      if (typeof registryKey !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(registryKey))
        throw ({ code: -32602, message: "succession_deploymentIncluded: registryKey (address) required" });
      const ret = await provider.call({
        to: REGISTRY,
        data: new ethers.Interface([
          "function walletOf(address) view returns (address)",
        ]).encodeFunctionData("walletOf", [registryKey]),
      });
      const wallet = ethers.getAddress("0x" + ret.slice(26));
      if (wallet === ethers.ZeroAddress)
        throw ({ code: -32000, message: "succession_deploymentIncluded: registry has no wallet for this registryKey" });
      slog(`[deploymentIncluded] registryKey ${registryKey} walletOf -> ${wallet}`);
      const tabs = await chrome.tabs.query({});
      const setupUrl = chrome.runtime.getURL("setup.html");
      const existing = tabs.find((t) => t.url?.startsWith(setupUrl));
      if (existing?.id !== undefined) {
        await chrome.tabs.update(existing.id, { active: true });
        if (existing.windowId !== undefined) await chrome.windows.update(existing.windowId, { focused: true });
      } else {
        await chrome.tabs.create({ url: "setup.html", active: true });
      }
      return { wallet, raised: true };
    }
    case "succession_probe_device":
      // Live-fire probe (project word): one device:getAddress hop
      // through offscreen onto the funder lane. Returns the device-named
      // address or the honest error. Diagnostic surface only.
      slog("[probe] device:getAddress requested");
      return DEVICE.getAddress("44'/60'/0'/0/0");
    default:
      throw ({ code: 4200, message: `Method ${method} is not supported by this example wallet` });
  }
}

self.addEventListener("unhandledrejection", (ev) => {
  console.error("[succession-send] UNHANDLED", ev.reason?.stack || ev.reason);
});
self.addEventListener("error", (ev) => {
  console.error("[succession-send] WORKER ERROR", ev.message, ev.filename, ev.lineno);
});

// ---------- background-hosted signing ----------
// The popup is a decision surface only: it delegates via {kind:"sign-request"}
// and closes. The worker runs the pipeline here (device transport via the
// offscreen document), and the badge carries the outcome.
// Single flight: exactly one signing pipeline may run at a time. A second
// request arriving mid-run is refused here — the popup that sent it is
// already gone, so this is the only layer that can say no (v21 lesson:
// double-click = double tx = double gas).
let inflight = false;

// ---------- underfunded-wallet watch ------
// NON-TRANSIENT warning: if the wallet cannot fund the next succession
// (stipend + observed gas), the badge goes amber with "$" and stays that
// way until the state resolves — no toast that dies in three seconds, no
// clicking through it. Chain-derived threshold only: stipend read from the
// contract, gas estimated as the current signer would pay it. Checked on startup
// and after every completed signing run — the moments balance changes.
const STIPEND_SEL = ethers.id("stipend()").slice(0, 10);
const REGNANT_SEL = ethers.id("signer()").slice(0, 10);

async function checkUnderfunded() {
  try {
    const stipendWei = BigInt(await provider.call({ to: await resolveWallet(), data: STIPEND_SEL }));
    const signerHex = await provider.call({ to: await resolveWallet(), data: REGNANT_SEL });
    const crown = ethers.getAddress("0x" + signerHex.slice(26));
    const bal = BigInt(await provider.getBalance(await resolveWallet()));
    const need = stipendWei + 500000n * 1000000000n; // stipend + ~0.0005 ETH gas headroom (chain-derived era constant, generous)
    const under = bal < need;
    // badge: amber "$" is sticky until the next check clears it; a tx hash
    // badge from a completed run takes precedence visually until overwritten
    if (under) {
      await chrome.action.setBadgeText({ text: "$" });
      await chrome.action.setBadgeBackgroundColor({ color: "#b5651d" });
      console.log(`[underfunded-watch] wallet BELOW next-succession threshold: ${ethers.formatEther(bal)} ETH < ${ethers.formatEther(need)} needed`);
    } else {
      await chrome.action.setBadgeText({ text: "" }); // clear only if not inflight (a run may have set "…")
      if (!inflight) await chrome.action.setBadgeText({ text: "" });
    }
    return under;
  } catch (e) {
    console.error("[underfunded-watch] check failed:", e?.reason || e?.message || String(e));
    return false;
  }
}

// ---------- tx-mined watcher ---------------
// The grant tx once sat pool-wedged while tooling believed it sent. After
// broadcast, if no receipt within ~25 blocks (~5 min Sepolia), a persistent
// warning carries the HASH — the human rules, the hash is the instrument,
// and NO automatic replacement ever fires (replacement is a control path
// with wrong-actor risk). The hash survives in the log mirror — testimony
// outliving the badge.
// MV3 honesty: the worker dies after ~30s idle, so setTimeout won't survive.
// The watcher re-arms itself: chrome.alarms survive worker death and wake
// us; each wake checks the receipt once. Cleared the moment a receipt lands.
const WATCH_ALARM = ALARMS.TX_WATCH;

// THE POINT QUERY (unification ruling): one truth for both
// instruments. "Did THIS tx carry the rotation?" — a targeted eth_getLogs
// on the wallet + topic, bounded to the tx, immune to listener-cursor
// bootstrap (a fresh worker can ask even if the polling listener has heard
// nothing). Both the tx-watch's moment of judgment and the listener's
// cross-check route through this shape. Receipt-language is retired: the
// question that matters is never "did a receipt land" but "did the current signer
// pass."
async function txCarriedRotation(hash) {
  try {
    const logs = await provider.send("eth_getLogs", [{
      fromBlock: "0x0", toBlock: "latest",
      address: await resolveWallet(),
      topics: [ROTATION_TOPIC],
    }]);
    return logs.some((lg) => (lg.transactionHash || "").toLowerCase() === hash.toLowerCase());
  } catch (e) {
    console.error("[tx-watch] point query failed:", e?.message || String(e));
    return false; // unknown is not witnessed — the warning errs loud
  }
}

// Shared post-broadcast sequence (milestone): EVERY hash that leaves the
// plugin — window-signed or pipeline-signed — rides the same tail:
// arm the watcher (receipt-or-warning), persist the payload snapshot for
// the clearing-tx button, refresh the underfund state. 's bug class
// (a signing path forgetting one of these) is structurally dead: forget
// the tail, forget the broadcast.
async function afterBroadcast(hash, payloadSnapshot) {
  await watchTxMined(hash); // warning #2: receipt or persistent warning
  if (payloadSnapshot != null) {
    // : the clearing button re-signs from this snapshot — it can't
    // depend on pendingConfirm (which dies at sign time by design).
    chrome.storage.session.set({ [SK.WATCHED_PAYLOAD]: payloadSnapshot }).catch?.(() => {});
  }
  await checkUnderfunded(); // warning #1: balance changed — refresh the warning state
}

// Stand the watch down WITHOUT chain truth (dev-only seam): the
// harness/smoke-net stubs can never mine, so their only exit was the popup
// loop. Mirrors the MINED branch's cleanup list exactly — same fields,
// same window and badge teardown — minus the receipt.
async function disarmWatch() {
  await chrome.storage.session.remove([SK.WATCHING_TX, SK.WATCHING_SINCE, SK.WATCHED_PAYLOAD]);
  await chrome.alarms.clear(WATCH_ALARM);
  await chrome.action.setBadgeText({ text: "" });
  closeTxStuckWindows();
  console.log("[tx-watch] disarmed (no chain truth — harness stand-down)");
  return { ok: true };
}

async function watchTxMined(hash) {
  try { await chrome.alarms.clear(WATCH_ALARM); } catch {}
  // Fuse value lives in config.js — the FIRST check is short (seconds): the
  // chain speaks within a block or two and the verdict is reported promptly.
  // The raw values live THERE: config.js stays a flat constant table.
  const fuseMs = WATCH_AFTER_MS;
  await chrome.alarms.create(WATCH_ALARM, { when: Date.now() + fuseMs });
  console.log(`[tx-watch] armed: ${hash} — receipt check in ${fuseMs/1000}s`);
  await chrome.storage.session.set({ [SK.WATCHING_TX]: hash, [SK.WATCHING_SINCE]: Date.now() }).catch?.(() => {});
}

// ---------- the plugin's own sent-tx log (local, TBX-OLD style) ----------
// A short durable ring of the transactions THIS PLUGIN SENT (watched via
// afterBroadcast → watchTxMined), appended when the receipt lands. Each
// entry: hash, block, time, cargo verdict from TransactionIsSuccess(bool),
// and what the user asked for (to/value/data from the watched payload
// snapshot). The verdict is the chain's own word; the WHY (out of gas vs
// revert) is fetched on demand by the details view (see the txLog room).
const TX_LOG_CAP = 25;
async function txLogAppend(entry) {
  const { [SK.TX_LOG]: cur } = await chrome.storage.local.get([SK.TX_LOG]);
  const list = Array.isArray(cur) ? cur : [];
  list.unshift(entry);
  while (list.length > TX_LOG_CAP) list.pop();
  await chrome.storage.local.set({ [SK.TX_LOG]: list });
}

// Chain-side detail for a mined tx, from the receipt, the tx and its block —
// no debug namespace. Returns the extra fields the log entry can show:
// the tx's own to/from, the block time, the real cost, the decoded call
// (selector against the wallet ABI), and the logs it emitted.
async function txChainDetail(hash, rc) {
  const detail = {};
  try {
    const tx = await provider.getTransaction(hash);
    if (tx) {
      detail.txTo = tx.to ?? null;             // the wallet contract (or a plain target)
      detail.txFrom = tx.from ?? null;         // the signer that sent it
      // ethers' Transaction carries the calldata as `data` (raw RPC: `input`).
      detail.txInput = tx.data ?? tx.input ?? null;
      detail.txValue = tx.value != null ? String(tx.value) : null;
      detail.txNonce = tx.nonce != null ? Number(tx.nonce) : null;
      detail.txType = tx.type != null ? Number(tx.type) : null;
    }
    if (rc.blockNumber != null) {
      try {
        const b = await provider.send("eth_getBlockByNumber",
          ["0x" + Number(typeof rc.blockNumber === "number" ? rc.blockNumber : parseInt(rc.blockNumber, 16)).toString(16), false]);
        if (b?.timestamp) detail.blockTime = Number(b.timestamp) * 1000;
      } catch { /* no block time — fine */ }
    }
    if (rc.gasUsed != null) detail.gasUsed = String(rc.gasUsed);
    if (rc.effectiveGasPrice != null) detail.gasPriceWei = String(BigInt(rc.effectiveGasPrice));
    if (rc.gasUsed != null && rc.effectiveGasPrice != null) {
      try { detail.feeWei = (BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice)).toString(); } catch { /* skip */ }
    }
    // The call: decode the top-level input against the wallet ABI when it
    // matches (transact / lock / setStipend / scrape), else keep the selector.
    const input = detail.txInput ?? "";
    if (input.length >= 10) {
      detail.selector = input.slice(0, 10);
      try {
        const iface = PIPE_IFACE;
        const f = iface.getFunction(detail.selector);
        if (f) {
          detail.fn = f.name;
          const args = iface.decodeFunctionData(f, input);
          if (f.name === "transact") {
            detail.fnArgs = { to: args[0], value: String(args[1]), data: args[2] };
          } else if (f.name === "lock") {
            detail.fnArgs = { nextSigner: args[0], proofLen: (args[1] || []).length };
          } else if (f.name === "setStipend") {
            detail.fnArgs = { newStipend: String(args[0]) };
          } else if (f.name === "scrape") {
            detail.fnArgs = { to: args[0] };
          }
        }
      } catch { /* unparseable input — the selector still shows */ }
    }
    // Logs: count plus the decoded ERC-20 Transfer-shaped ones (topic0 ==
    // the canonical Transfer signature). The chain's receipts carry these
    // even when the call succeeded, so they describe what moved.
    const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const logs = rc.logs || [];
    detail.logCount = logs.length;
    detail.transfers = logs
      .filter((lg) => (lg.topics?.[0] || "").toLowerCase() === TRANSFER && (lg.topics || []).length >= 3)
      .map((lg) => ({
        token: lg.address,
        from: "0x" + (lg.topics[1] || "").slice(26),
        to: "0x" + (lg.topics[2] || "").slice(26),
        amount: (() => { try { return BigInt(lg.data || "0x0").toString(); } catch { return "0"; } })(),
      }));
    // The wallet's own event (lock) if present.
    detail.signerChanged = logs.some((lg) =>
      (lg.topics?.[0] || "").toLowerCase() === ROTATION_TOPIC.toLowerCase());
  } catch (e) {
    console.error("[tx-log] chain detail failed:", e?.message || e);
  }
  return detail;
}

// Ask the node for the inner-call failure of a FAILED cargo tx. The trace
// API is namespace-gated (Geth needs --http.api …,debug; many RPCs never
// serve it), so the answer is a small discriminated result: { available:
// false } when the node has no trace API, or { available: true, error,
// revertData, gasUsed } when it does.
async function txTraceDig(hash) {
  const p = await providerReady();
  for (const [method, params] of [
    ["debug_traceTransaction", [hash, { tracer: "callTracer" }]],
    ["trace_transaction", [hash]],
  ]) {
    try {
      const res = await p.send(method, params);
      // callTracer: find the deepest frame that errored (the cargo call).
      if (method === "debug_traceTransaction" && res) {
        const walk = (f) => {
          if (!f) return null;
          for (const c of f.calls || []) {
            const deep = walk(c);
            if (deep) return deep;
          }
          return f.error ? { error: f.error, revertData: f.revertReason || f.output || null, gasUsed: f.gasUsed || null } : null;
        };
        const hit = walk(res);
        return { available: true, ...(hit || { error: null, revertData: null, gasUsed: null }) };
      }
      return { available: true, error: null, revertData: null, gasUsed: null };
    } catch (e) {
      const msg = String(e?.message || e || "");
      if (!/does not exist|not available|-32601|method not found/i.test(msg)) {
        // A node that HAS debug but has pruned the old state (path scheme,
        // default 128-block diff layer) answers "state not available:
        // historical state 0x…". The API exists; this tx is just too old.
        if (/state not available|historical state/i.test(msg)) {
          return { available: false, pruned: true, detail: msg };
        }
        return { available: true, error: msg, revertData: null, gasUsed: null };
      }
    }
  }
  return { available: false };
}

async function checkWatchedTx() {
  const { watchingTx: hash, watchingSince } = await chrome.storage.session.get([SK.WATCHING_TX, SK.WATCHING_SINCE]);
  if (!hash) return;
  try {
    const rc = await provider.getTransactionReceipt(hash);
    if (rc) {
      // THE VERDICT IS THE RECEIPT'S OWN STATUS (lock-wallet design): the old
      // rotation-first contract carried a TransactionIsSuccess(bool) outcome
      // log; the lock-wallet SerialWallet.transact emits no event, and
      // SerialWallet.lock emits SignerIsChanged() only. So a mined receipt
      // with status 1 IS delivery; status 0 is a revert. (An outcome log, if
      // one is present — e.g. from a legacy contract — still wins when it says
      // failure.)
      const outcomeLog = (rc.logs || []).find((lg) =>
        (lg.topics?.[0] || "").toLowerCase() === OUTCOME_TOPIC.toLowerCase());
      const statusOk = (typeof rc.status === "number" ? rc.status : parseInt(rc.status, 16)) === 1;
      const cargoOk = outcomeLog ? (BigInt(outcomeLog.data || "0x0") !== 0n && statusOk) : statusOk;
      // The log entry: verdict from the receipt, what-was-asked from the
      // watched payload snapshot (to/value/data when the send carried one).
      const { [SK.WATCHED_PAYLOAD]: wp } = await chrome.storage.session.get([SK.WATCHED_PAYLOAD]);
      const detail = await txChainDetail(hash, rc);
      const logEntry = {
        hash,
        block: typeof rc.blockNumber === "number" ? rc.blockNumber : parseInt(rc.blockNumber, 16),
        at: Date.now(),
        ok: cargoOk === true,
        verdict: cargoOk,
        gasUsed: rc.gasUsed != null ? String(rc.gasUsed) : null,
        to: wp?.to ?? null,
        value: wp?.value ?? null,
        data: wp?.data ?? null,
        ...detail,
      };
      if (cargoOk === false) {
        console.log(`[tx-watch] MINED with cargo FAILURE: ${hash} (block ${rc.blockNumber})`);
        await txLogAppend(logEntry).catch((e) => console.error("[tx-log] append failed:", e?.message || e));
        await chrome.storage.session.remove([SK.WATCHING_TX, SK.WATCHING_SINCE]);
        await chrome.alarms.clear(WATCH_ALARM);
        await chrome.action.setBadgeText({ text: "!" });
        await chrome.action.setBadgeBackgroundColor({ color: "#d73a49" });
        closeTxStuckWindows();
        // the lingering lock window hears the revert and closes itself
        notifyConfirmWindows({ kind: "lock-mined", hash, ok: false });
        await audio.playSound("failure");
        await checkUnderfunded();
        return;
      }
      // Success is the verdict's own word: TransactionIsSuccess(true) in the
      // receipt's logs. A mined receipt without an outcome log is a tx that
      // reverted before the cargo call (e.g. NotAllowedSigner) — not delivery.
      if (cargoOk === true) await audio.playSound("success");
      await txLogAppend(logEntry).catch((e) => console.error("[tx-log] append failed:", e?.message || e));
      console.log(`[tx-watch] MINED: ${hash} (block ${rc.blockNumber})`);
      await chrome.storage.session.remove([SK.WATCHING_TX, SK.WATCHING_SINCE]);
      await chrome.alarms.clear(WATCH_ALARM);
      await chrome.action.setBadgeText({ text: "" }); // clear '!' — cleared below if underfunded
      closeTxStuckWindows();
      // the lingering lock window hears the receipt and closes itself
      notifyConfirmWindows({ kind: "lock-mined", hash, ok: true });
      await checkUnderfunded(); // balance changed — refresh the warning state
    } else {
      // Still unmined. THE GRACE: before WATCH_STUCK_AFTER_MS the tx is
      // simply "not yet in a block" — check again shortly, no badge, no
      // popup. Only after the grace does the PERSISTENT red-! badge and the
      // late-tx window rise; the alarm stays short either way so the
      // trumpet follows the mint instead of a tick boundary.
      const ageMs = Date.now() - (watchingSince || Date.now());
      const mins = Math.floor(ageMs / 60000);
      console.log(`[tx-watch] UNMINED ${Math.round(ageMs / 1000)}s: ${hash}`);
      if (ageMs >= WATCH_STUCK_AFTER_MS) {
        await chrome.action.setBadgeText({ text: "!" });
        await chrome.action.setBadgeBackgroundColor({ color: "#d73a49" });
        openTxStuckWindow(hash, mins, await txCarriedRotation(hash));
      }
      // re-arm; each alarm re-opens/updates the popup with a fresh count
      await chrome.alarms.create(WATCH_ALARM, { when: Date.now() + WATCH_REARM_MS });
    }
  } catch (e) {
    console.error("[tx-watch] receipt check failed:", e?.message || String(e));
  }
}

// Stuck-tx popup: running minutes + "send a clearing tx now" (
// ruling). The clearing tx REPLACES the stuck payload — same nonce,
// +50% maxFee (the only on-chain cure: sequential nonces queue a fresh tx
// BEHIND the stuck one). Re-signing costs a device gesture by design.
async function openTxStuckWindow(hash, mins, rotationWitnessed) {
  try {
    // NO sound here. The failure trumpet has MOVED to the onRotation hook
    // (north-star design, project approval): the chain's own event —
    // not a timer, not a receipt-absence guess — decides when a tx has lost,
    // and it sounds ONCE. This function now opens/updates the popup only.
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["popup"] });
    for (const w of wins) for (const t of (w.tabs || [])) {
      if (t.url?.includes("txstuck.html")) { // already open — update it
        chrome.tabs.sendMessage(t.id, { kind: "tx-stuck-update", hash, mins }).catch?.(() => {});
        return;
      }
    }
    chrome.windows.create({
      url: "txstuck.html?hash=" + encodeURIComponent(hash) + "&mins=" + mins +
           "&rotated=" + (rotationWitnessed === true ? "1" : "0"),
      type: "popup", ...GEOM.TX_STUCK, ...(await anchoredRight(GEOM.TX_STUCK.width)),
    });
  } catch (e) { console.error("[tx-stuck] window open failed:", e?.message || String(e)); }
}
function closeTxStuckWindows() {
  chrome.windows.getAll({ populate: true, windowTypes: ["popup"] }).then((wins) => {
    for (const w of wins) for (const t of (w.tabs || [])) {
      if (t.url?.includes("txstuck.html")) chrome.windows.remove(w.id).catch?.(() => {});
    }
  }).catch?.(() => {});
}

// Clearing tx: re-sign the stuck payload at the SAME nonce with +50% fee and
// replace-broadcast. The stuck payload is reconstructed from the wallet's
// state (signer, heir, value, data) — not stored, so it always matches what
// the contract will actually accept. Sepolia asks the Ledger — a re-sign of
// a succession SHOULD cost a gesture.
async function clearStuckTx() {
  const { watchingTx: hash, watchingSince } = await chrome.storage.session.get([SK.WATCHING_TX, SK.WATCHING_SINCE]);
  if (!hash) return { ok: false, err: "no watched tx" };
  // : the payload is persisted at broadcast time (watchedPayload);
  // pendingConfirm is only a legacy fallback (it is removed when the window
  // completes, which is exactly when a stuck tx starts needing it).
  const { watchedPayload } = await chrome.storage.session.get([SK.WATCHED_PAYLOAD]);
  const { pendingConfirm } = await chrome.storage.session.get([SK.PENDING_CONFIRM]);
  const pc = watchedPayload ?? pendingConfirm;
  if (!pc) return { ok: false, err: "no stored tx payload to re-sign" };
  // GUI path — no mock device: the plugin always
  // speaks the real Ledger through the offscreen hop. Mock devices belong
  // to integration/smoke scripts only.
  const DEVICE_ACTIVE = DEVICE;
  const provider2 = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  const enc = (sig) => PIPE_IFACE.encodeFunctionData(sig, []);
  const w = await resolveWallet(); // the wallet of record, not the harness constant
  const [signer, idx, origin] = await Promise.all([
    provider2.call({ to: w, data: enc("signer()") }),
    provider2.call({ to: w, data: enc("hdPathIndex()") }),
    provider2.call({ to: w, data: enc("blockOrigin()") }),
  ]);
  const crown = ethers.getAddress("0x" + signer.slice(26));
  const index = Number(idx);
  const blockOrigin = Number(origin);
  const kingPath = signerPath(blockOrigin, index);
  const kingAddr = await DEVICE_ACTIVE.getAddress(kingPath);
  if (kingAddr.toLowerCase() !== crown.toLowerCase())
    return { ok: false, err: `crown mismatch: ${crown} vs ${kingAddr}` };
  // the lock-wallet design: transact is a plain spend, no heir argument
  const data = PIPE_IFACE.encodeFunctionData("transact",
    [pc.to, BigInt(pc.value || "0"), pc.data || "0x"]);
  // Replacement nonce MUST be "latest": a pooled stuck tx inflates the
  // "pending" count by one, building the replacement at n+1 — a fresh tx
  // queued BEHIND the jam that looks successful while curing nothing.
  // Caught live (pending=1 vs latest=0 with a pooled nonce-0 tx).
  const nonce = await provider2.getTransactionCount(kingAddr, "latest");
  const fee = await provider2.getFeeData();
  const base = fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei");
  const bump = (base * 150n) / 100n; // +50% replacement fee
  const gasLimit = 200000n; // same shape as the original; estimator replays the queued tx
  const _w = await resolveWallet(); // the wallet of record, not the harness constant
  const build = (sig) => ethers.Transaction.from({
    nonce, to: _w, value: 0n, data, type: 2, chainId: CHAIN_ID, gasLimit,
    maxFeePerGas: bump, maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    ...(sig ? { signature: sig } : {}),
  });
  const rawHexNoPrefix = build(null).unsignedSerialized.replace(/^0x/, "");
  const dsig = await DEVICE_ACTIVE.signTransaction(kingPath, rawHexNoPrefix);
  const signedTx = build({
    r: "0x" + dsig.r, s: "0x" + dsig.s,
    v: typeof dsig.v === "number" ? dsig.v : parseInt(dsig.v, 10),
  });
  const newHash = await provider2.send("eth_sendRawTransaction", [signedTx.serialized]);
  console.log(`[tx-clear] replacement submitted: ${newHash} (replaces ${hash}, +50% fee)`);
  // point the watcher at the replacement
  await chrome.storage.session.set({ [SK.WATCHING_TX]: newHash, [SK.WATCHING_SINCE]: Date.now() });
  return { ok: true, newHash };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCH_ALARM) checkWatchedTx();
  if (alarm.name === UNDERFUNDED_ALARM) checkUnderfunded();
});

// ICON CLICK -> THE SETUP TAB: clicking the
// toolbar icon opens setup.html in a real tab, every click. This is the
// user's way to reach the funnel WITHOUT the operator loading pages —
// self-service setup. The popup surface (default_popup) is thereby dead:
// a manifest without default_popup makes the click fire THIS event (with
// default_popup set, the popup swallows the click and this never fires).
// Focus behavior: if a setup tab already exists, raise it (chrome.tabs
// .create would pile duplicates); otherwise open one.
chrome.action.onClicked.addListener(async (tab) => {
  const url = chrome.runtime.getURL("setup.html");
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((t) => t.url?.startsWith(url) || t.url?.startsWith(url.split("?")[0]));
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId !== undefined) await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: "setup.html", active: true });
});

// THE SOUND SUBSYSTEM (milestone extraction): one door for every sound.
// ensureOffscreen is injected — audio.js owns no chrome lifecycle.
// The only two sounds are the cargo verdict's, played from the receipt
// path (checkWatchedTx) — TransactionIsSuccess(true) -> success, (false)
// -> failure. Nothing else sounds.
const audio = makeAudio({ ensureOffscreen, log: (line) => console.log(line) });

// Re-check on worker wake: a fresh session inherits the watch state. The
// alarm may have been wiped by a reload while a watch was pending — re-arm
// it from the stored hash so the receipt is still seen.
(async () => {
  try {
    const { [SK.WATCHING_TX]: pending } = await chrome.storage.session.get([SK.WATCHING_TX]);
    if (pending) {
      const al = await chrome.alarms.get(WATCH_ALARM);
      if (!al) {
        await chrome.alarms.create(WATCH_ALARM, { when: Date.now() + WATCH_REARM_MS });
        console.log(`[tx-watch] re-armed after wake: ${pending}`);
      }
    }
  } catch (e) { console.error("[tx-watch] wake re-arm failed:", e?.message || e); }
})();
checkWatchedTx().catch?.(() => {});
const UNDERFUNDED_ALARM = "underfunded-check";
chrome.alarms.create(UNDERFUNDED_ALARM, { periodInMinutes: UNDERFUNDED_PERIOD_MIN }).catch?.(() => {});

// Sign-progress fanout + confirm-window lifecycle: the confirm
// window anchors the WebUSB gesture chain while signing is in flight, so
// it receives live stage updates and closes on completion.
async function notifyConfirmWindows(msg) {
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["popup"] });
    for (const w of wins) for (const t of (w.tabs || [])) {
      if (t.url?.endsWith?.("confirm.html")) chrome.tabs.sendMessage(t.id, msg).catch?.(() => {});
    }
  } catch {}
}
async function closeConfirmWindows() {
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["popup"] });
    for (const w of wins) for (const t of (w.tabs || [])) {
      if (t.url?.endsWith?.("confirm.html")) chrome.windows.remove(w.id).catch?.(() => {});
    }
  } catch {}
}
const stageEmit = (m) => notifyConfirmWindows({ kind: "sign-progress", stage: m });

async function runSigning(pc) {
  const setBadge = async (text, color) => {
    await chrome.action.setBadgeText({ text });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  };
  if (inflight) {
    console.error("[sw] SIGNING REFUSED: another signing run is already in flight");
    await setBadge("🔒", "#b5651d");
    return;
  }
  inflight = true;
  try {
    await setBadge("…", "#6d4aff");
    // Device selection: the plugin always uses the real Ledger through the
    // offscreen hop — no mock branch
    // devices are for integration/smoke scripts, never the GUI).
    const DEVICE_ACTIVE = DEVICE;
    const hash = await signPending(pc, { RPC: await getRpc(), CHAIN_ID, WALLET: await resolveWallet(), FAMILY }, stageEmit, stageEmit, DEVICE_ACTIVE);
    notifyConfirmWindows({ kind: "sign-progress", stage: "SUBMITTED: " + hash });
    await closeConfirmWindows();
    await setBadge(hash.slice(0, 6), "#1a7f37");
    console.log("[sw] SIGNING SUCCEEDED", hash);
    // afterBroadcast(hash, snapshot): the OLD runSigning tail persisted no
    // watchedPayload (that was the window path's job, snapshot in scope
    // there). Passing null keeps runSigning's behavior EXACTLY as before —
    // the class dies for watch+underfund; payload persisting stays
    // where it always was.
    await afterBroadcast(hash, null); // both warnings ride one sequence
  } catch (e) {
    const m = stringifyErr(e);
    notifyConfirmWindows({ kind: "sign-progress", stage: "FAILED: " + m });
    await closeConfirmWindows();
    await setBadge("✗", "#d73a49");
    console.error("[sw] SIGNING FAILED", m);
  } finally {
    inflight = false;
  }
}

// ---------- DISPATCH TABLE (milestone) ------------------------------
// The former 100-line if-chain, inverted into a handler map. Each kind's
// handler is individually readable/testable, and every response SHAPE is
// the one the characterization net pinned (wire-contract.md): {ok,...} for
// page kinds, {accepted} for sign-request, {result}/{error} wraps for the
// dapp relay. Quirks are deliberate — normalization is a separate, sealed
// change, never smuggled through a refactor.
const PAGE_HANDLERS = {
  // SIGN-TIME UNLOCK: the confirm window's Sign
  // button knocks with {kind:"signUnlockGate"}; the SW enforces the lock
  // (predicate + notify window) and answers {ok:true|false}. This room —
  // NOT the dapp relay switch, whose tab-only gate the window can never
  // pass (sender.tab null, false).
  "signUnlockGate": async (msg, sender, sendResponse) => {
    sendResponse(await signUnlockGate());
    return true; // async contract: the answer went out via sendResponse
  },
  // PENDING INTENTS (feature 1,: the setup tab's
  // pending list. One room, three verbs: list / clear / replay.
  // Replay rebuilds the ORIGINAL request shape from the parked record and
  // rides the SAME confirmWithUser (same window, same sign pipeline, same
  // watch arming — no bypass). Replay resolves the parked item first so a
  // dying replay doesn't double-park it.
  // ---------- the plugin's own sent-tx log: list + on-demand trace dig ----
  // list: the local ring (newest first). dig: for a FAILED entry, ask the
  // node for the inner-call failure (debug/trace namespace); a node without
  // it answers { available: false } and the page says so honestly.
  // LOCK STATUS (the balance page's Secured/Unlocked banner): CHAIN-DERIVED,
  // not from the local txLog. "Unlocked" = the current signer key has sent a
  // transaction since it became signer; the chain's word is its ACCOUNT
  // NONCE: 0 = has never sent (Secured), >=1 = has sent (Unlocked). The
  // timer's anchor is the signer's first tx: its hash/block are found by a
  // bounded backward block scan (stops at the first hit; usually 1-2 blocks).
  "lockStatus": (msg, sender, sendResponse) => {
    (async () => {
      const walletAddr = await resolveWallet();
      const kd = await readKingdom(provider, walletAddr);
      // the chain's own word: the signer's nonce (its outgoing tx count)
      const nonce = await provider.getTransactionCount(kd.crown, "latest");
      let unlockedAt = null, unlockedBlock = null;
      if (nonce > 0) {
        // find the signer's first tx (its nonce-0 tx): a bounded scan back
        // from the head, stopping at the first block that carries a tx FROM
        // the signer. Usually 1-2 blocks — a fresh unlock is right at the head.
        // NOTE: ethers' getBlock(bn, true) still yields tx HASHES (strings) —
        // the `true` only prefetches. Full tx objects (with `.from`) need the
        // raw eth_getBlockByNumber(..., true) call via p.send.
        const head = await provider.getBlockNumber();
        const SCAN_MAX = 500; // blocks back — enough for any fresh unlock
        const signerLc = kd.crown.toLowerCase();
        for (let bn = head; bn >= Math.max(0, head - SCAN_MAX); bn--) {
          try {
            const blk = await provider.send("eth_getBlockByNumber", ["0x" + bn.toString(16), true]);
            if (!blk || !blk.transactions) continue;
            const tx = blk.transactions.find((t) =>
              (typeof t === "string" ? "" : (t.from || "").toLowerCase()) === signerLc);
            if (tx) {
              unlockedBlock = bn;
              unlockedAt = blk.timestamp ? Number(blk.timestamp) * 1000 : null;
              break;
            }
          } catch { /* keep scanning */ }
        }
      }
      return {
        wallet: walletAddr,
        signer: kd.crown,
        hdPathIndex: kd.hdPathIndex,
        blockOrigin: kd.blockOrigin,
        signerNonce: nonce,
        unlocked: nonce > 0,
        unlockedAt,
        unlockedBlock,
      };
    })()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ error: { message: e?.message || String(e) } }));
    return true;
  },
  "txLog": (msg, sender, sendResponse) => {
    (async () => {
      if ((msg.verb || "list") === "list") {
        const { [SK.TX_LOG]: list } = await chrome.storage.local.get([SK.TX_LOG]);
        return { list: Array.isArray(list) ? list : [] };
      }
      // detail: enrich a single entry from the chain (receipt + tx + block).
      // Old entries predate the enrichment; this fills them in on demand
      // and persists the result so the work is done once.
      if (msg.verb === "detail") {
        const hash = String(msg.hash || "");
        if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return { error: { message: "bad hash" } };
        const { [SK.TX_LOG]: list } = await chrome.storage.local.get([SK.TX_LOG]);
        const arr = Array.isArray(list) ? list : [];
        const i = arr.findIndex((x) => x.hash === hash);
        if (i < 0) return { error: { message: "not in the tx log" } };
        const e = arr[i];
        if (e.fn !== undefined || e.selector !== undefined) return { result: e };
        const rc = await provider.getTransactionReceipt(hash).catch(() => null);
        if (!rc) return { error: { message: "no receipt for this tx" } };
        const detail = await txChainDetail(hash, rc);
        arr[i] = { ...e, ...detail };
        await chrome.storage.local.set({ [SK.TX_LOG]: arr });
        return { result: arr[i] };
      }
      if (msg.verb === "dig") {
        const hash = String(msg.hash || "");
        if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return { error: { message: "bad hash" } };
        const { [SK.TX_LOG]: list } = await chrome.storage.local.get([SK.TX_LOG]);
        const e = (Array.isArray(list) ? list : []).find((x) => x.hash === hash);
        if (!e) return { error: { message: "not in the tx log" } };
        if (e.ok) return { result: { notFailed: true } };
        return { result: await txTraceDig(hash) };
      }
      return { error: { message: "txLog: unknown verb " + msg.verb } };
    })()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ error: { message: e?.message || String(e) } }));
    return true;
  },
  "pendingIntents": (msg, sender, sendResponse) => {
    (async () => {
      const verb = msg.verb || "list";
      if (verb === "list") {
        return { list: await listPendingIntents() };
      }
      if (verb === "clear") {
        const left = await clearPendingIntent(msg.id ?? null);
        return { cleared: true, left };
      }
      if (verb === "replay") {
        const list = await listPendingIntents();
        const item = list.find((p) => p.id === msg.id);
        if (!item) return { error: { message: "pending intent not found (already resolved?)" } };
        await clearPendingIntent(item.id);
        // Reopen the ORIGINAL surface: message intents re-enter
        // confirmMessageWithUser; tx intents re-enter confirmWithUser —
        // each with its original details. Awaited so the room answers only
        // when the window's fate is decided (contract: sendResponse, true).
        if (item.isMessage) {
          const signature = await confirmMessageWithUser({
            messageHex: item.messageHex, messagePreview: item.messagePreview, origin: item.origin,
          });
          return { replayed: true, signature };
        }
        const hash = await confirmWithUser({
          to: item.to, value: item.value, data: item.data ?? "0x", origin: item.origin,
          walletBalance: (await provider.getBalance(await resolveWallet())).toString(),
        });
        return { replayed: true, hash };
      }
      return { error: { message: "pendingIntents: unknown verb " + verb } };
    })()
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { message: e?.message || String(e) } }));
    return true;
  },
  // Window stage mirror -> ring: the confirm window's pipeline
  // stages land in the same log (succession_getLogs) serves.
  "window-stage": (msg, sender, sendResponse) => {
    // Mirror to the log too: the console is not a record; the
    // swlog is. The confirm window already obslogs its own stages — this
    // keeps the worker's view symmetric (and catches a window whose own
    // obslog died).
    slog("[confirm-window] " + msg.stage);
    return false; // fire-and-forget, no response
  },
  // THE SIGN TIMELINE (: the confirm window's
  // click→signing line items (proof, digest, device, blob). The window
  // awaits this answer before closing, so the line is written here (the
  // SW owns the swlog writer) — the write cannot lose a race with close.
  "sign-timeline": (msg, sender, sendResponse) => {
    try {
      const tl = msg.timeline || {};
      slog("[confirm-window] SIGN TIMELINE " + JSON.stringify(tl));
      sendResponse({ ok: true });
    } catch (e) { sendResponse({ ok: false, error: String(e?.message || e) }); }
    return true; // synchronous sendResponse above; keep the channel for safety
  },
  // Page-originated sound: relays through the audio module. SW-originated
  // sound must NOT use this (the SW cannot hear its own broadcasts) —
  // SW code calls audio.playSound directly.
  "audio:playFanfare": (msg, sender, sendResponse) => {
    audio.playViaOffscreenRelay(msg.sfx)
      .then((res) => sendResponse(res ?? { ok: false, error: "offscreen returned nothing" }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  },
  //  connect-gate: pair.html reports Chrome's verdict on whether this
  // extension origin holds a Ledger grant. Resolve any waiting connect.
  "pair-done-global": (msg, sender, sendResponse) => {
    slog("[pair-gate] pair.html reports paired=" + !!msg.paired +
         (msg.error ? " error: " + msg.error : ""));
    resolvePairWaiters(!!msg.paired);
    if (msg.paired && sender?.tab?.id != null) {
      chrome.tabs.remove(sender.tab.id).catch?.(() => {});
    }
    sendResponse({ ok: true });
    return true;
  },
  // Fire-and-forget: the popup is already closing. Kick runSigning.
  "sign-request": (msg, sender, sendResponse) => {
    chrome.storage.session.remove(SK.PENDING_CONFIRM);
    runSigning(msg.pc);
    sendResponse({ accepted: true });
    return false;
  },
  // The stuck popup's button: page dispatcher for clearStuckTx.
  "succession_clear_stuck_tx": (msg, sender, sendResponse) => {
    clearStuckTx()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, err: e?.message || String(e) }));
    return true;
  },
  // LEDGER WALLOF GATE (setup tab, drawing the
  // device names the signer; the registry answers walletOf(king). Three
  // verdicts: { present:false } no Ledger answers; { wallet } a wallet
  // is registered; { wallet:null } the device holds no registered signer — the
  // genesis frontier. Room contract: async work, sendResponse, return true
  // (first-responder law — an async-returning room loses to a rival).
  "ledgerWalletOfGate": (msg, sender, sendResponse) => {
    (async () => {
      // keyed by the registry key (the pointer): the mnemonic's 44'/60'/0'/0/0
      const kingAddr = await DEVICE.getAddress("44'/60'/0'/0/0");
      const ret = await provider.call({
        to: REGISTRY,
        data: new ethers.Interface([
          "function walletOf(address) view returns (address)",
        ]).encodeFunctionData("walletOf", [kingAddr]),
      });
      const wallet = ethers.getAddress("0x" + ret.slice(26));
      slog(`[ledger-gate] king ${kingAddr} walletOf -> ${wallet}`);
      return wallet === ethers.ZeroAddress ? { present: true, wallet: null, king: kingAddr } : { present: true, wallet, king: kingAddr };
    })()
      .then((result) => sendResponse({ result }))
      .catch((e) => {
        slog("[ledger-gate] FAILED: " + (e?.message || String(e)));
        sendResponse({ error: { message: e?.message || String(e) } });
      });
    return true;
  },
  // LEDGER STEM READ (the setup tab's ledgerMine
  // needs ONE device export — (publicKey, chainCode) at the blessed lane's
  // hardened stem — to forge the xpub the §V fast mine runs on. One
  // ledgerjs call, boolChaincode on; the room contract honored (async work,
  // sendResponse, return true — first-responder law).
  "ledgerStem": (msg, sender, sendResponse) => {
    const stemPath = msg?.path || MESSAGE_LANE_STEM;
    slog("[ledgerStem] in", stemPath);
    DEVICE.getStem(stemPath)
      .then((stem) => sendResponse({ result: stem }))
      .catch((e) => {
        slog("[ledger-stem] FAILED: " + (e?.message || String(e)));
        sendResponse({ error: { message: e?.message || String(e) } });
      });
    return true;
  },
  // Stand-down seam (dev-only): harness/smoke nets must clean their stub
  // watches.
  "harness-watch-disarm": (msg, sender, sendResponse) => {
    disarmWatch()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, err: e?.message || String(e) }));
    return true;
  },
  // Dev-only probe (harness page): arm tx-watch with a labeled stub hash.
  "harness-watch-probe": (msg, sender, sendResponse) => {
    slog("[tx-watch] probe armed by harness: " + msg.hash + " (stub hash, labeled)");
    watchTxMined(msg.hash);
    sendResponse({ ok: true });
    return true;
  },
  // PLUGIN SEND API$1
  // every broadcast through the plugin's front door arms the watcher.
  "harness-arm-watch": (msg, sender, sendResponse) => {
    slog("[tx-watch] armed via plugin API on real broadcast: " + msg.hash);
    watchTxMined(msg.hash);
    sendResponse({ ok: true, armed: true });
    return true;
  },
  // NAMED PROXY FOR GUI-PAGE DEVICE CALLS (the broadcast-race fix,
  // ): the confirm window's LEDGER_BODY used to broadcast device:*
  // kinds into the runtime — and the SW's own rival listener answered first
  // with the 4200 ("Method undefined is not supported by this example
  // wallet"), the same first-responder poisoning as the probe-room night.
  // Law re-proven: NEVER broadcast device calls from pages. The window now
  // sends this NAMED room; the SW forwards via its proven offscreen hop
  // (deviceCall) and owns the response (sendResponse + true).
  "pageDeviceCall": (msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false; // our pages only
    // ORDER MATTERS: `...msg` first, the device-shaped fields after — the
    // spread once clobbered `kind` back to "pageDeviceCall" (the page's
    // own kind), the offscreen ignored it, and the provenance gate died
    // with "message port closed" (the third live stoppage).
    const { op, ...rest } = msg;
    deviceCall({ ...rest, kind: "device:" + op })
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: e?.message ?? String(e) }));
    return true;
  },
  // THE PROOF POOL, RELAYED TO THE OFFSCREEN DOCUMENT (the
  // offscreen-pool fix): the confirm window's renderer ran the 8 workers
  // serially on one thread and the bar froze; the offscreen document is a
  // different renderer. The popup knocks here (this room always exists),
  // the SW ensures the offscreen document is up and relays the request.
  // NOTE the two kinds differ on purpose: the popup→SW hop is
  // "pageProofParallel", the SW→offscreen hop is "proof:parallel" — a
  // shared kind would be answered by the offscreen's own listener first
  // (the first-responder race, witnessed).
  "pageProofParallel": (msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false; // our pages only
    deviceCallRelayProof(msg.args || {})
      .then((r) => sendResponse({ ok: true, proof: r.proof }))
      .catch((e) => sendResponse({ ok: false, error: e?.message ?? String(e) }));
    return true;
  },
};

// ---------- DOOR: the message rooms ----------
// Every PAGE_HANDLERS room is a crossing from a page into the worker.
// roomDoor emits one in/out door pair per request (id-paired), for every
// room in the map — a room added tomorrow is deployed with its record. The
// out line carries the payload the room handed to sendResponse (not the
// handler's `true` return). Quiet rooms (chatter/poll) opt out via
// DOOR_QUIET (success lines skipped; errors still logged).
{
  const DOOR_QUIET = new Set(["window-stage", "harness-watch-probe", "harness-watch-disarm"]);
  for (const [kind, handler] of Object.entries(PAGE_HANDLERS)) {
    PAGE_HANDLERS[kind] = roomDoor(kind, handler, { quiet: DOOR_QUIET.has(kind) });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // A claimed interest owns its message outright: resolve the waiter and
  // STOP — never fall through to the rooms (the claim's absence is the
  // inertness; the claim's presence is the exclusive handler).
  if (settleInterest(msg, sender)) return false;
  if (msg?.kind && PAGE_HANDLERS[msg.kind]) {
    return PAGE_HANDLERS[msg.kind](msg, sender, sendResponse);
  }
  // Popup data: balances only (D6). The toolbar popup speaks METHOD-shape
  // ({method:"popupData"}, no kind, no tab) — so it is handled BEFORE the
  // tab gate, exactly as the old inline chain did.
  if (msg?.method === "popupData") {
    popupData()
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { message: e.message ?? String(e) } }));
    return true;
  }
  // Page-initiated send (the send dialog on the setup tab — the only
  // sender we own; the name was popupSend until the popup era ended,
  // ): the dialog hands its txParams to the SAME handleSendTransaction
  // room the dapp path uses — one pipeline, one confirm window, one signing
  // path. Sender-gate on the extension's own id so only our pages can knock.
  if (msg?.method === "sendRequest") {
    if (sender.id !== chrome.runtime.id) return false;
    handleSendTransaction(msg.params?.[0])
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { code: e.code ?? -32603, message: e.message ?? String(e) } }));
    return true;
  }
  // The scrape dialog's knock (same sender-gate, same answer shape).
  if (msg?.method === "scrapeRequest") {
    if (sender.id !== chrome.runtime.id) return false;
    handleScrapeRequest(msg.params?.[0])
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { code: e.code ?? -32603, message: e.message ?? String(e) } }));
    return true;
  }
  // THE LOCK BUTTON on the balance page: hand the wallet to the next key.
  // Same sender-gate, same answer shape as scrape; the window confirms, the
  // window signs via lockPending.
  if (msg?.method === "lockRequest") {
    if (sender.id !== chrome.runtime.id) return false;
    handleLockRequest()
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { code: e.code ?? -32603, message: e.message ?? String(e) } }));
    return true;
  }
  // THE SET-STIPEND BUTTON on the balance page: same sender-gate, same answer
  // shape as lock; the window confirms, the window signs via setStipendPending.
  if (msg?.method === "setStipendRequest") {
    if (sender.id !== chrome.runtime.id) return false;
    handleSetStipendRequest(msg.params?.[0])
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { code: e.code ?? -32603, message: e.message ?? String(e) } }));
    return true;
  }
  // Dapp relay: method-shaped messages FROM TABS (inpage -> SW). Pages
  // without a table entry fall through too — same shape as ever.
  if (sender.tab == null) return false; // dapp relay only from tabs
  handleRequest(msg.method, msg.params)
    .then((result) => sendResponse({ result }))
    .catch((e) => sendResponse({ error: { code: e.code ?? -32603, message: e.message ?? String(e) } }));
  return true; // async
});

// Direct calls from the popup.
chrome.runtime.onMessageExternal?.addListener?.(() => {}); // reserved; not used

// ---- DEV PROBES (; unconditional since the cleanup) --
// The pre-design test slate for the stealth era: T3 alarm-chain survival,
// T4 quantum budget. Living in the SW because chrome.alarms.onAlarm fires
// HERE and nowhere else. Driven from the probe panel page (probe_panel.html)
// via PAGE_HANDLERS' kind-routed room. Production never imports this path.
import { installProbeAlarmListener, probeArm, probeDisarm, probeStatus, probeQuantum,
         fixtureStart, fixtureStatus, fixtureReset, fixtureStep,
         fixtureStepGated, ledgerFixtureAttach, setDeviceCall } from "../dev/probes.js";
{
  setDeviceCall(deviceCall); // the probes' Ledger route rides the SW's proven offscreen hop
  installProbeAlarmListener();
  // Handler-map contract: a PAGE_HANDLERS room MUST call sendResponse itself
  // and return true — an async-returning handler closes the channel and a
  // rival context's listener answers instead (the first-responder race,
  // witnessed live: a 4200 from a dapp-shaped dispatcher where the
  // probe receipt belonged). Declare the room, own the response.
  PAGE_HANDLERS["probe"] = (msg, sender, sendResponse) => {
    (async () => {
      const { op, ms } = msg;
      if (op === "arm") return probeArm();
      if (op === "disarm") return probeDisarm();
      if (op === "status") return probeStatus();
      if (op === "quantum") return probeQuantum(ms);
      if (op === "fixtureStart") return fixtureStart();
      if (op === "fixtureStatus") return fixtureStatus();
      if (op === "fixtureReset") return fixtureReset();
      if (op === "fixtureStep") return fixtureStep();
      if (op === "fixtureStepGated") return fixtureStepGated();
      if (op === "ledgerAttach") return ledgerFixtureAttach();
      if (op === "ledgerPair") {
        // STOLEN from pairAndConnect (background.js): open pair.html as a
        // real tab; the chooser needs a human gesture, and the tab carries
        // it. The clicks through; pair.html self-reports.
        chrome.tabs.create({ url: "pair.html", active: true });
        return { ok: true, opened: "pair.html" };
      }
      throw new Error("unknown probe op: " + op);
    })()
      .then((result) => sendResponse({ result }))
      .catch((e) => sendResponse({ error: { message: e?.message ?? String(e) } }));
    return true;
  };
  // the probe room is declared after the door-wrap loop ran — wrap it here
  // too, so the "every room has a door" law holds for dev rooms as well.
  PAGE_HANDLERS["probe"] = roomDoor("probe", PAGE_HANDLERS["probe"], { quiet: true });
}

// ============================================================================
// FRESH-LOAD LOCK: the software wallet is LOCKED
// on every fresh load of the plugin — asserted by the worker itself at boot,
// never trusted to Chrome's own session-clear behavior. The flag+mnemonic
// pair is the this-lifetime unlock truth; wiping it here makes "locked until
// an unlock is witnessed" hold regardless of how the worker came to be.
// (Double-written earlier in the file history — one import, one wipe, the
// single source: devices.js's SOFTWARE_SESSION_KEYS.)
// ============================================================================
(async () => {
  try {
    await chrome.storage.session.remove(SOFTWARE_SESSION_KEYS);
    slog("[auth] fresh-load lock asserted — software wallet locked until an unlock is witnessed");
    await setLockBadge(); // the icon wears the gold lock until an unlock
  } catch (e) {
    slog("[auth] fresh-load lock WIPE FAILED: " + (e?.message || e));
  }
})();

// (module exports removed: MV3 service worker has no importer)
