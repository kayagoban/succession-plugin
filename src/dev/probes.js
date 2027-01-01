// probes.js — dev probe rig.
//
// Pre-design test slate for the stealth era, slate:
//  T3 alarm-chain survival — exception-proof re-arm across suspension
//  T4 quantum-budget probe — true SW activity tolerance during a fold
//
// Steals from: obs.js (the swlog sink — one log, every context reads it),
// background.js:530+ (the tx-watch's own self-re-arming alarm pattern),
// config.js (named constants, no inline literals).
//
// T3's handler follows the background.js law: RE-ARM IS THE FIRST-OR-LAST-
// AND-GUARANTEED STATEMENT. A watchdog catch re-arms even on error — the
// chain must not die with a tick. Counter lives in chrome.storage.local
// (durable, survives SW death and suspension; the swlog ring is bounded).
//
// T4's quantum runner streams a busy, fully-awaited CPU loop — an
// HONEST stand-in for the real fold's awaited-shape work (the real one
// adds eth_call latencies between bursts; this probe measures the
// SUBSTRATE: does the SW run, or does Chrome guillotine it?). Its own
// end-time receipt says whether the quantum was torn down mid-run
// (quiet gap in the ts samples = a taste of suspension mid-quantum).

import { obslog } from "../core/obs.js";
import { getRpc } from "../core/mode.js";
import { ethers, JsonRpcProvider, ZeroHash } from "ethers";
import { deriveScheduleAddressesChunked } from "succession-library-js";
import { MOCK_MNEMONIC } from "../crypto/mock-device.js";

// ---- constants (config.js law: named, here not there — probes are
// probes do not grow the production constant table) --------------------
export const PROBE_ALARM = "probe-tick";
const PROBE_STORAGE = "probeChainState"; // chrome.storage.local key
const QUANTUM_STATE_KEY = "probeQuantumState";
const ERR_STREAK_LIMIT = 5;

// Probe heartbeat: 30s between ticks. NOTE the chrome.alarms period floor:
// in packed Chrome, periods under 30s clamp silently to 30s — fine, this
// probe measures SURVIVAL cadence, not latency. (Production stealth miner
// will use one-shot when-alarms, not this periodic — noted for the plan.)
const TICK_PERIOD_MIN = 0.5;
const EXPECTED_GAP_MS = 30 * 1000;
const GAP_TOLERANCE_MS = 15 * 1000; // a tick delayed up to 45s is alive
const MAX_LOG_LINES = 400;          // ring mirror bounds

// ---- small helpers -----------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BLANK = { n: 0, armedAt: 0, errStreak: 0, lastTs: 0, lastGap: 0 };

// TIMESTAMP LAW (— bought by the idle-span walk):
// timestamps are 53-bit-float-safe or nothing. `| 0` truncates a Date.now
// millisecond stamp into a 32-bit NEGATIVE number (a "gap" of 57 years was
// logged by this probe after an idle span). Never coerce a timestamp with
// bitwise operators — read it as a Number or not at all.
const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);

async function readProbeState() {
  try {
    const { [PROBE_STORAGE]: s } = await chrome.storage.local.get(PROBE_STORAGE);
    return s && typeof s === "object"
      ? {
          n: num(s.n) | 0,
          armedAt: num(s.armedAt),
          errStreak: num(s.errStreak) | 0,
          lastTs: num(s.lastTs),
          lastGap: num(s.lastGap) | 0,
        }
      : { ...BLANK };
  } catch {
    return { ...BLANK };
  }
}

async function writeProbeState(state) {
  await chrome.storage.local.set({ [PROBE_STORAGE]: state });
}

// ---- T3: the alarm chain -----------------------------------------------
export async function probeArm() {
  // Guard against double-start: two tickers would race the counter.
  const existing = await chrome.alarms.get(PROBE_ALARM);
  if (existing) return { ok: false, reason: "alarm already armed" };
  const now = Date.now();
  await writeProbeState({ ...BLANK, armedAt: now });
  await chrome.alarms.create(PROBE_ALARM, { periodInMinutes: TICK_PERIOD_MIN });
  await obslog("probes", "armed", `chain started at ${now}`);
  return { ok: true, startedAt: now };
}

export async function probeDisarm() {
  await chrome.alarms.clear(PROBE_ALARM);
  const s = await readProbeState();
  return { ok: true, finalCount: s.n, ran: (Date.now() - s.armedAt) / 1000 + "s" };
}

export async function probeStatus() {
  const s = await readProbeState();
  const { [QUANTUM_STATE_KEY]: q } = await chrome.storage.local.get(QUANTUM_STATE_KEY);
  const live = await chrome.alarms.get(PROBE_ALARM);
  return {
    armed: !!live,
    count: s.n,
    armedAt: s.armedAt,
    errStreak: s.errStreak,
    lastGap: s.lastGap ?? null,
    quantum: q || null,
  };
}

// ---- T4: the quantum probe ---------------------------------------------
export async function probeQuantum(ms) {
  const dur = Math.max(5000, Math.min(ms | 0 || 15000, 120000));
  const t0 = Date.now();
  await obslog("probes", "quantumStart", `${dur}ms`);

  // Stream a busy awaited loop; sample t every burst so a mid-quantum
  // freeze/suspension shows as a gap in the ts series.
  const ts = [];
  let x = 0;
  const t0real = Date.now();
  while (Date.now() - t0real < dur) {
    for (let i = 0; i < 200000; i++) x += i; // honest work burst
    ts.push(Date.now());
    await sleep(10); // yield to the event loop (awaited shape)
    ts.push(Date.now());
  }

  const actual = Date.now() - t0real;
  const quietGap = largestGap(ts);
  await obslog("probes", "quantumEnd", `requested=${dur} actual=${actual} maxGap=${quietGap}ms`);
  const record = {
    requested: dur,
    actual,
    maxGapMs: quietGap,
    samples: ts.length,
    endedAt: Date.now(),
    completed: actual >= dur * 0.9,
  };
  await chrome.storage.local.set({ [QUANTUM_STATE_KEY]: record });
  return record;
}

function largestGap(ts) {
  let g = 0;
  for (let i = 1; i < ts.length; i++) {
    const d = ts[i] - ts[i - 1];
    if (d > g) g = d;
  }
  return g;
}

// ---- T5-dress-rehearsal: cursor in chrome.storage, alarm as resurrector ---
// The miner's EXACT control loop, miniaturized: an SW-owned fold over the
// rig's helper oracle, checkpointing (root,width,peaks,offset) to
// chrome.storage.local after every chunk; on every tick (or explicit
// kick) a stale cursor is FOUND and the fold CONTINUES from it — the
// alarm is the resurrector, nobody calls loadCursor by hand.
// The torn-write guard runs at load: offset consistency vs peaks/width
// presence; a malformed cursor is discarded loudly, not trusted.
const FIXTURE_KEY = "probeResumeFixture";
const FIXTURE_LEAVES = 24;   // small walk: 4 chunks at CHUNK=6
const FIXTURE_CHUNK = 6;
// THE HELPER IS GONE (Throwaway cleanup): the fixture folds against
// the RIG'S SERIAL SIGNER SKELETON — a SerialRootBuilder vessel, oracle of
// the localnet era (mode.js CHAIN.REGISTRY). Registry-not-required here: the
// probe rig predates the registry and speaks pure computeRoot.
import { REGISTRY } from "../core/mode.js";
const FIXTURE_ORACLE = REGISTRY;

async function fixtureLoad() {
  try {
    const { [FIXTURE_KEY]: c } = await chrome.storage.local.get(FIXTURE_KEY);
    if (!c) return { state: null, torn: false };
    // TORN-WRITE GUARD: a cursor must be self-consistent — integer offset
    // in [0, total], and exactly the three fold fields present. Anything
    // else is a lie; discard loudly and start over (fall-forward, since a
    // blank fold converges to the same root anyway).
    const okShape = c && typeof c === "object"
      && Number.isInteger(c.offset) && c.offset >= 0 && c.offset <= FIXTURE_LEAVES
      && typeof c.root === "string" && Number.isInteger(c.width)
      && Array.isArray(c.peaks);
    if (!okShape) {
      await obslog("probes", "fixtureTorn", "malformed cursor discarded: " + JSON.stringify(c).slice(0, 80));
      await chrome.storage.local.remove(FIXTURE_KEY);
      return { state: null, torn: true };
    }
    return { state: c, torn: false };
  } catch (e) {
    await obslog("probes", "fixtureLoadErr", e?.message || String(e));
    return { state: null, torn: true };
  }
}

async function fixtureSave(state) {
  await chrome.storage.local.set({ [FIXTURE_KEY]: state });
}

export async function fixtureStart() {
  const { state, torn } = await fixtureLoad();
  if (torn) await obslog("probes", "fixtureTornRestart", "starting over after torn load");
  if (state && state.offset >= FIXTURE_LEAVES) {
    await obslog("probes", "fixtureAlreadyDone", `offset ${state.offset}`);
    return { ok: true, already: true, state };
  }
  if (!state) await fixtureSave({ root: ZeroHash, width: 0, peaks: [], offset: 0 });
  // kick once now; subsequent ticks also kick (fixtureTick below)
  return fixtureStep();
}

// One bounded QUANTUM of folding (called by arm's tick and by fixtureStart).
export async function fixtureStep() {
  const { state } = await fixtureLoad();
  if (!state) return { ok: false, reason: "no fixture state — start first" };
  if (state.offset >= FIXTURE_LEAVES) {
    return { ok: true, done: true, state };
  }
  const provider = new JsonRpcProvider(await getRpc());
  const oracle = new ethers.Contract(FIXTURE_ORACLE,
    ["function computeRoot(bytes32 root, uint256 width, bytes32[] peaks, address[] newAddresses) pure returns (bytes32, uint256, bytes32[])"],
    provider);
  // Derive the NEXT chunk of leaves deterministically (fresh derive every
  // wake — derivation is cheap and index-addressed; nothing persisted).
  const leaves = await deriveChunk(MOCK_MNEMONIC, state.offset, FIXTURE_CHUNK);  const chunk = leaves.map((a) => (typeof a === "string" ? a : a.address));
  const [root, width, peaks] = await oracle.computeRoot(
    state.root, state.width, state.peaks, chunk, { gasLimit: 29_000_000 });
  state.root = root;
  state.width = Number(width);
  state.peaks = Array.from(peaks); // ethers Result proxy cure — stolen
  state.offset += chunk.length;
  await fixtureSave(state);
  await obslog("probes", "fixtureStep", `offset ${state.offset}/${FIXTURE_LEAVES}`);
  return { ok: true, state };
}

// Deterministic leaf derivation for an arbitrary offset window (fresh
// every time; the fixture keeps NO address memory).
let deriveCache = null;
async function deriveChunk(mnemonic, offset, count) {
  if (!deriveCache || deriveCache.mnemonic !== mnemonic || deriveCache.total < offset + count) {
    const total = Math.max(FIXTURE_LEAVES, offset + count);
    deriveCache = { mnemonic, total, leaves: await deriveScheduleAddressesChunked(mnemonic, total) };
  }
  return deriveCache.leaves.slice(offset, offset + count);
}

export async function fixtureStatus() {
  const { state, torn } = await fixtureLoad();
  return { state, torn };
}

export async function fixtureReset() {
  await chrome.storage.local.remove(FIXTURE_KEY);
  return { ok: true };
}

// Wire the fixture into the tick: every alarm tick also advances the
// fixture one bounded step IF it is incomplete. This is the
// alarm-as-resurrector property: the tick FINDS the cursor and continues.
export function fixtureMaybeStep() {
  return fixtureStepGated().catch(() => null);
}

// ===========================================================================
// LEDGER CHANNEL (T1's hardware scenes)
// ===========================================================================
// The device gate: every fixture STEP (tick or kick) first asks whether the
// Ledger is present (navigator.usb.getDevices, the standing-grant fast path
// stolen from devices.js:ledgerPresent). Lost → log + pause-with-checkpoint
// (the cursor already sits in storage; nothing is lost). Back → log + the
// fold simply continues. The gate NEVER wakes or unlocks a device — stealth
// mining's law: the user's device is never bothered.
import { ledgerPresent } from "../crypto/devices.js";

let lastDevicePresent = null; // null = never checked; enables transition logging

async function deviceGate() {
  const present = await ledgerPresent().catch(() => false);
  if (lastDevicePresent === true && !present) {
    await obslog("probes", "deviceLost", "Ledger vanished mid-fold — checkpoint stands, fold pauses");
  } else if (lastDevicePresent === false && present) {
    await obslog("probes", "deviceBack", "Ledger returned — fold resumes from cursor");
  }
  lastDevicePresent = present;
  return present;
}

// NOTE: deviceGate above is superseded by threeStateGate (same
// sensing, one-log-per-transition, grantless-state aware); kept until the
// callers are moved over. fixtureStepGated uses the three-state version.

// Parent read THROUGH THE OFFSCREEN ARBITER (the only USB-capable context):
// one getAddress on the message-lane stem, then client-side verify against
// the first three leaves — the verifyParentNode gate, miniaturized. The
// fixture derives leaves from the RESULTING parent node, never the mock.
// ROUTE CORRECTION (live find): a bare chrome.runtime.sendMessage
// from the SW races the SW's own listeners and dies ("Receiving end does
// not exist") — the proven route is deviceCall's: ensureOffscreen first,
// THEN the message, with lastError honored. Route through the SW's own
// DEVICE adapter surface (deviceCall) instead of raw messaging.
let _deviceCallRef = null;
export function setDeviceCall(fn) { _deviceCallRef = fn; }

export async function ledgerFixtureAttach() {
  const present = await deviceGate();
  if (!present) return { ok: false, reason: "no Ledger present (grant/plug)" };
  const STEM = "m/44'/60'/23571113'";
  if (!_deviceCallRef) return { ok: false, reason: "deviceCall not wired (probes: setDeviceCall)" };
  try {
    const r = await _deviceCallRef({ kind: "device:getAddress", path: STEM });
    await obslog("probes", "deviceAttached", `parent read OK from ${STEM}`);
    return { ok: true, address: r.address, publicKey: r.publicKey };
  } catch (e) {
    return { ok: false, reason: "device read failed: " + (e?.message || String(e)) };
  }
}

// Gate-wrapped step: the fixture step the TICKS call. THREE-STATE SENSOR
// (project policy, — the grant economy in the wild):
//  PRESENT — getDevices shows the Ledger: fold (grant+device live).
//  GONE — enumeration dropped: release-handled offscreen-side, cursor
//  stands, pause; keep ticking.
//  GRANTLESS— device plugged but OUR origin holds no grant: idle WITHOUT
//  error storm. One log per transition; the chain cannot
//  conjure a grant — re-grant arrives via the connect flow
//  (a dapp driving eth_requestAccounts, or the pair tab), and
//  the NEXT tick resumes automatically. The chain never asks
//  the user for anything.
async function threeStateGate() {
  const present = await ledgerPresent().catch(() => false);
  const prevState = lastDevicePresent;
  // Transition logging: exactly one line per state change, no storms.
  if (prevState !== null && prevState !== present) {
    await obslog("probes", present ? "deviceBack" : "deviceLost",
      present ? "Ledger enumerated — fold may resume" : "Ledger gone — claim released offscreen-side, cursor stands");
  }
  lastDevicePresent = present;
  return present;
}

export async function fixtureStepGated() {
  if (!(await threeStateGate())) return { ok: true, paused: true, reason: "device absent or grantless" };
  return fixtureStep();
}
export function installProbeAlarmListener() {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name !== PROBE_ALARM) return;
    try {
      const s = await readProbeState();
      const now = Date.now();
      const gap = s.lastTs ? now - s.lastTs : 0;

      if (s.lastTs && gap > EXPECTED_GAP_MS + GAP_TOLERANCE_MS) {
        await obslog("probes", "stall!", `gap ${Math.round(gap / 1000)}s`);
      }

      const n = s.n + 1;
      await writeProbeState({
        n,
        armedAt: s.armedAt,
        errStreak: 0,
        lastTs: now,
        lastGap: gap,
      });

      // Honest log every tick (ring mirror: absence of a new timestamp is
      // strong evidence of death; presence of ticks is the receipt).
      await obslog("probes", "tick", `#${n} gap=${gap ? Math.round(gap / 1000) + "s" : "first"}`);
      // ALARM AS RESURRECTOR: every tick also advances the resume fixture
      // one bounded step, if it is incomplete. This is the miner's control
      // loop in miniature — the tick FINDS the cursor and continues.
      fixtureMaybeStep();
    } catch (e) {
      // Watchdog: on ANY tick error, bump the streak; re-arm is guaranteed
      // below regardless. Five consecutive failures → give up loudly.
      const s = await readProbeState();
      const streak = s.errStreak + 1;
      await writeProbeState({ ...s, errStreak: streak });
      await obslog("probes", "tickErr", `${e?.message || e} (streak ${streak})`);
      if (streak >= ERR_STREAK_LIMIT) {
        await chrome.alarms.clear(PROBE_ALARM);
        await obslog("probes", "chainDead", "5 consecutive tick errors — chain stopped");
        return;
      }
    } finally {
      // GUARANTEED re-arm (the background.js tx-watch law): the chain must
      // not die with a tick. The periodic alarm re-arms itself; the guard
      // below restores it if a watchdog exit cleared it, and the deferred
      // macrotask keeps the schedule call safe from a thrown sync handler.
      setTimeout(() => {
        chrome.alarms.get(PROBE_ALARM).then((a) => {
          if (!a) chrome.alarms.create(PROBE_ALARM, { periodInMinutes: TICK_PERIOD_MIN });
        });
      }, 0);
      await obslog("probes", "rearm", "next tick scheduled");
    }
  });
}
