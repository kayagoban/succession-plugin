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
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "../src");
const files = readdirSync(srcDir).filter((f) => f.endsWith(".js"));

const hits = (re) => {
  const out = [];
  for (const f of files) {
    const lines = readFileSync(join(srcDir, f), "utf8").split("\n");
    lines.forEach((l, i) => { if (re.test(l)) out.push(`${f}:${i + 1}: ${l.trim().slice(0, 120)}`); });
  }
  return out;
};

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
    const s = readFileSync(join(srcDir, f), "utf8");
    // registration of a named listener variable
    const reg = s.match(/onMessage(External)?\.addListener\s*\(\s*(\w+)\s*\)/g) || [];
    for (const m of reg) {
      const name = m.match(/\(\s*(\w+)\s*\)/)[1];
      const defAsync = new RegExp(`(const|let|var)\\s+${name}\\s*=\\s*async\\b|async\\s+function\\s+${name}\\b`).test(s);
      if (defAsync) out.push(`${f}: listener '${name}' registered and defined async`);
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
  const s = readFileSync(join(srcDir, "background.js"), "utf8");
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
  const s = readFileSync(join(srcDir, "background.js"), "utf8");
  const guard = s.indexOf("if (settleInterest(msg, sender)) return false;");
  assert.ok(guard > 0, "the settleInterest guard is missing from the dispatcher");
  const rooms = s.indexOf("if (msg?.kind && PAGE_HANDLERS[msg.kind])", guard);
  assert.ok(rooms > guard, "settleInterest must be checked BEFORE PAGE_HANDLERS, not after");
});
