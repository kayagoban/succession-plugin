#!/usr/bin/env node
// test/constants-single-source.test.js — the constants live in ONE place.
//
// Intent: mode.js must not restate the generated chain constants. Every
// exported value (RPC, CHAIN_ID, WALLET, REGISTRY, FAMILY) is the value
// constants.gen.js carries — prove it by reading the generated file and
// asserting mode.js carries NO literal copy of them (a hit = the old
// hand-written SEPOLIA block has crept back).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "../src");

const gen = readFileSync(join(srcDir, "core/constants.gen.js"), "utf8");
const mode = readFileSync(join(srcDir, "core/mode.js"), "utf8");

const genValue = (name) => {
  const m = gen.match(new RegExp(`export const ${name} = (?:"([^"]+)"|(\\d+))`));
  assert.ok(m, `constants.gen.js must export ${name}`);
  return m[1] ?? Number(m[2]);
};

test("constants: mode.js imports the generated values and restates none", () => {
  assert.match(
    mode,
    /import\s*\{[^}]*\bRPC\b[^}]*\}\s*from\s*["']\.\/constants\.gen\.js["']/,
    "mode.js must import the constants from ./constants.gen.js"
  );
  for (const name of ["RPC", "CHAIN_ID", "WALLET", "REGISTRY", "FAMILY"]) {
    const v = genValue(name);
    assert.ok(
      !mode.includes(JSON.stringify(v)),
      `mode.js restates the literal ${name} value ${v} — it belongs in constants.gen.js only`
    );
  }
});

test("constants: mode.js re-exports exactly the generated values", async () => {
  // import mode.js (ESC: its chrome refs are all in try/catch or lazy)
  const m = await import(join(srcDir, "core/mode.js"));
  for (const name of ["RPC", "CHAIN_ID", "WALLET", "REGISTRY", "FAMILY"]) {
    assert.equal(m[name], genValue(name), `mode.js ${name} must equal constants.gen.js ${name}`);
  }
  assert.equal(m.CHAIN.WALLET, genValue("WALLET"));
  assert.equal(m.CHAIN.REGISTRY, genValue("REGISTRY"));
});
