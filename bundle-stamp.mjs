// bundle-stamp.mjs — the test bundle's freshness stamp (Dec 20).
//
// THE STALE-BUNDLE LESSON: test-bundle/test-entry.mjs is a built
// artifact; screens.test.js and router-integration.test.js import it. If
// nobody rebuilds after a plugin edit, the nets test OLD code and go green
// on a lie (this happened: three pins failed only after a rebuild — the
// edits of v0.3.86–v0.3.88 had never been tested).
//
// The stamp is a sha256 of every file esbuild reads for the bundle:
// plugin/src/*.js, plugin/test-entry.js, and the .teststub.js files.
// test-esbuild.mjs writes it; bundle-fresh.mjs recomputes and compares.
// A changed source => different hash => the test fails and names the fix.
import { readdirSync, readFileSync } from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const pluginDir = dirname(fileURLToPath(import.meta.url)); // plugin/
const srcDir = join(pluginDir, "src");

// Walk src/ recursively — the sources live in concern folders (core, pages,
// crypto, …), not flat.
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

export function stampFiles() {
  const out = walk(srcDir);
  out.push(join(pluginDir, "test-entry.js"));
  return out;
}

export function computeStamp() {
  const h = createHash("sha256");
  for (const f of stampFiles()) {
    h.update(f);
    h.update(readFileSync(f));
    h.update("\0");
  }
  return h.digest("hex");
}

export const STAMP_FILE = join(pluginDir, "test-bundle", "test-entry.stamp.json");
