#!/usr/bin/env node
// test/laws.test.js — tripwires for syntax-shaped hazards (Dec 20).
//
// A law that is a SYNTAX rule: something that must never be written in
// plugin/src because its mere shape is the bug. Each pin scans the source
// text; a hit fails the net with the file and the line.
//
// Pins:
//   L1  no `async` chrome.runtime.onMessage listener — an async listener is
//       a RESPONDER (returns a Promise → undefined → null to the sender, and
//       the first responder wins). The Dec 20 send bug. See BOGEYS.
//   L2  no `chrome.runtime.onMessage.addListener(async` in any bundled src.
//       (L1 covers the same pattern in arrow and named forms; kept as an
//       explicit second spelling so the message reads well.)
//
// Run: node --test script-js/test/laws.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "../src");

// Walk src/ recursively (sources live in concern folders). Paths are
// relative to srcDir so hits print as e.g. "ext/background.js:12:".
function walk(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}
const files = walk(srcDir);
const fileLabel = (p) => p.slice(srcDir.length + 1);

const hits = (re) => {
  const out = [];
  for (const p of files) {
    const lines = readFileSync(p, "utf8").split("\n");
    lines.forEach((l, i) => { if (re.test(l)) out.push(`${fileLabel(p)}:${i + 1}: ${l.trim().slice(0, 120)}`); });
  }
  return out;
};
// Resolve a source file by name (the tests name the module, not the folder).
const srcFile = (name) => files.find((p) => p.endsWith("/" + name));
const srcRead = (name) => readFileSync(srcFile(name), "utf8");

// an async listener written inline in the addListener call …
const INLINE_ASYNC_LISTENER = /onMessage(External)?\.addListener\s*\(\s*async\b/;
// … or as a named async function / async arrow assigned and then registered
const NAMED_ASYNC_LISTENER = /^\s*(const|let|var)\s+\w+\s*=\s*async\b|^\s*async\s+function\s+\w+/;

test("L1: no async chrome.runtime.onMessage listener (an async listener is a responder)", () => {
  const bad = hits(INLINE_ASYNC_LISTENER);
  assert.deepEqual(bad, [], "async onMessage listener found:\n" + bad.join("\n"));
});

test("L2: no listener-shaped async arrow assigned for addListener", () => {
  // a named async function that is then passed to addListener — fingerprint:
  // the same file both defines an async fn with (msg, sender…) args and calls
  // addListener with that name.
  const out = [];
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    // registration of a named listener variable
    const reg = s.match(/onMessage(External)?\.addListener\s*\(\s*(\w+)\s*\)/g) || [];
    for (const m of reg) {
      const name = m.match(/\(\s*(\w+)\s*\)/)[1];
      const defAsync = new RegExp(`(const|let|var)\\s+${name}\\s*=\\s*async\\b|async\\s+function\\s+${name}\\b`).test(s);
      if (defAsync) out.push(`${fileLabel(f)}: listener '${name}' registered and defined async`);
    }
  }
  assert.deepEqual(out, [], out.join("\n"));
});

// L3 — THE ONE-LISTENER LAW (Dec 20): the worker has exactly ONE
// chrome.runtime.onMessage listener — the dispatcher. A flow that needs a
// message claims an interest (waitFor) instead of registering a listener.
// A second addListener in background.js is the old per-flow pattern coming
// back; the async-listener family (L1/L2) only ever existed because of it.
test("L3: background.js has exactly one runtime.onMessage listener (the dispatcher)", () => {
  const s = srcRead("background.js");
  const regs = s.match(/chrome\.runtime\.onMessage\.addListener\s*\(/g) || [];
  assert.equal(
    regs.length,
    1,
    `background.js registers ${regs.length} runtime.onMessage listeners — the one-listener law says 1. ` +
      "A per-flow listener should be a waitFor(kind) interest claimed by the waiting flow."
  );
});

// L4 — the dispatcher's interest branch must come BEFORE the rooms and
// must not fall through: a claimed kind settles and returns false.
test("L4: the dispatcher consults settleInterest first and returns", () => {
  const s = srcRead("background.js");
  const guard = s.indexOf("if (settleInterest(msg, sender)) return false;");
  assert.ok(guard > 0, "the settleInterest guard is missing from the dispatcher");
  const rooms = s.indexOf("if (msg?.kind && PAGE_HANDLERS[msg.kind])", guard);
  assert.ok(rooms > guard, "settleInterest must be checked BEFORE PAGE_HANDLERS, not after");
});

// W1 — MINED IS NOT DELIVERED (rotation-first era): the watched-tx receipt
// path must read the cargo's verdict from the TransactionIsSuccess(bool)
// outcome log — a mined receipt whose cargo failed is a FAILURE, not success.
test("W1: checkWatchedTx reads the outcome log and fails closed on success=false", () => {
  const s = srcRead("background.js");
  assert.ok(
    s.includes("OUTCOME_TOPIC"),
    "background.js must derive/use the TransactionIsSuccess(bool) outcome topic"
  );
  const fn = s.slice(s.indexOf("async function checkWatchedTx"), s.indexOf("async function checkWatchedTx") + 4000);
  assert.ok(fn.includes("rc.logs"), "checkWatchedTx must scan rc.logs for the outcome log");
  assert.ok(
    /cargoOk === false/.test(fn),
    "checkWatchedTx must branch on a false outcome (MINED with cargo FAILURE), not treat every receipt as success"
  );
});

// W2 — ONE outcome, ONE sound: the SW's short-interval tx-watch is the sole
// sounder (the first receipt check is seconds, not minutes). The included
// screen displays the verdict but does not play it.
test("W2: checkWatchedTx is the outcome sounder and there is no listener module", () => {
  const s = srcRead("background.js");
  assert.ok(!s.includes("claimOutcomeSound"), "no outcome latch — one sounder only");
  assert.ok(!s.includes("makeChainListener"), "no listener: the receipt's logs are the outcome path");
  assert.ok(!files.some((p) => p.endsWith("/chain-listener.js")), "chain-listener.js must be gone");
  const fn = s.slice(s.indexOf("async function checkWatchedTx"), s.indexOf("async function checkWatchedTx") + 4000);
  assert.ok(fn.includes('audio.playSound("success")'), "success sound plays from the receipt path (cargoOk === true)");
  assert.ok(fn.includes('audio.playSound("failure")'), "failure sound plays from the receipt path (cargoOk === false)");
  assert.ok(!s.includes('"txWatchSettled"'), "no page-settle room: the SW watch is the only sounder");
  const scr = srcRead("screens.js");
  const fn2 = scr.slice(scr.indexOf("export function renderTxIncuded"), scr.indexOf("export function renderTxIncuded") + 4000);
  assert.ok(fn2.includes('ethers.id("TransactionIsSuccess(bool)")'), "the screen still displays the verdict from the outcome log");
  assert.ok(!fn2.includes('"audio:playFanfare"'), "the page does not sound the verdict — the SW watch does");
});

// W3 — the single boolean event: the topics are derived from the FINAL
// signature strings, never the retired ones.
test("W3: the event topics are derived from the final signatures in background.js", () => {
  const s = srcRead("background.js");
  assert.ok(s.includes('"SignerIsChanged()"'), "rotation signature must be SignerIsChanged()");
  assert.ok(s.includes('"TransactionIsSuccess(bool)"'), "outcome signature must be TransactionIsSuccess(bool)");
  assert.ok(!s.includes('"SignerIsSeated()"'), "the retired SignerIsSeated() signature must be gone");
  assert.ok(!s.includes('"TransactionFailed('), "the retired TransactionFailed signature must be gone");
});


// W5 — THE PLUGIN'S OWN TX LOG: a sent tx whose receipt lands is appended to
// the local log with the verdict from TransactionIsSuccess(bool), and the
// details dig degrades honestly when the RPC has no trace namespace (Geth
// without `debug` answers -32601).
test("W5: tx log records the receipt's verdict; the dig degrades on a no-trace RPC", () => {
  const s = srcRead("background.js");
  assert.ok(s.includes('TX_LOG: "txLog"') || s.includes("txLog"), "the log key exists");
  const fn = s.slice(s.indexOf("async function checkWatchedTx"), s.indexOf("async function checkWatchedTx") + 6000);
  assert.ok(fn.includes("txLogAppend("), "the receipt branch appends to the tx log");
  assert.ok(fn.includes("verdict: cargoOk"), "the log entry carries the outcome-log verdict, not receipt.status");
  const dig = s.slice(s.indexOf("async function txTraceDig"), s.indexOf("async function txTraceDig") + 3000);
  assert.ok(dig.includes("debug_traceTransaction"), "the dig asks the node for the call trace");
  assert.ok(dig.includes("available: false"), "no trace namespace → an honest 'unavailable' result");
  assert.ok(s.includes('"txLog":'), "the txLog room exists for the page's list/dig verbs");
  const scr = srcRead("balance.js");
  assert.ok(scr.includes("export async function renderTxLog"), "the balance page renders the log");
  assert.ok(scr.includes("renderTxLog()"), "balanceData calls it");
});

// W6 — THE WATCH TIMING: the receipt is checked on a SHORT cadence both
// before and after the first check (the trumpet follows the mint, not a
// tick boundary), and the late-tx window waits for a 90s grace before it
// rises (a tx is not "lost" at the first 5s miss).
test("W6: watch cadence is short and the stuck window waits 90s", () => {
  const c = srcRead("config.js");
  assert.match(c, /WATCH_AFTER_MS = 5 \* 1000/, "first receipt check: 5s");
  assert.match(c, /WATCH_REARM_MS = 5 \* 1000/, "unmined re-check: 5s (not 30s)");
  assert.match(c, /WATCH_STUCK_AFTER_MS = 90 \* 1000/, "stuck window grace: 90s");
  const s = srcRead("background.js");
  const fn = s.slice(s.indexOf("async function checkWatchedTx"), s.indexOf("async function checkWatchedTx") + 8000);
  const unmined = fn.slice(fn.indexOf("} else {"));
  assert.ok(unmined.includes("WATCH_STUCK_AFTER_MS"), "the stuck window opens only after the grace");
  const before = unmined.slice(0, unmined.indexOf("WATCH_STUCK_AFTER_MS"));
  assert.ok(!before.includes("openTxStuckWindow"), "no stuck window before the grace");
});
