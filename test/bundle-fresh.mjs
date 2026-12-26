// bundle-fresh.mjs — the stale-bundle gate for the bundle-consuming nets
// (Dec 20). Import this BEFORE the bundle (screens.test.js,
// router-integration.test.js): if the bundle's stamp does not match the
// current plugin source, the import throws and the net fails loudly with
// the cure in the message. A stale bundle tests old code and lies green.
//
// No test framework here — it is a module-level guard, so it fires on
// import (node:test picks up the thrown error as the file's failure).
import { readFileSync, existsSync } from "fs";
import { computeStamp, STAMP_FILE } from "../bundle-stamp.mjs";

const CURE = "rebuild the test bundle: cd plugin && node test-esbuild.mjs";

if (!existsSync(STAMP_FILE)) {
  throw new Error(`STALE TEST BUNDLE: no stamp at ${STAMP_FILE} — ${CURE}`);
}
const { stamp } = JSON.parse(readFileSync(STAMP_FILE, "utf8"));
const now = computeStamp();
if (stamp !== now) {
  throw new Error(
    `STALE TEST BUNDLE: plugin source changed since the bundle was built (stamp ${stamp.slice(0, 12)}… != ${now.slice(0, 12)}…) — ${CURE}`
  );
}
