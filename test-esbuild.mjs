// Builds the TEST bundle: the same module graph the browser gets, ONE
// instance per file, with browser-only imports re-pointed to test stubs.
// Production build (build.mjs) is untouched.
//
// Why a bundle and not runtime vm modules: probe-proven Dec 18 — the
// hand-rolled vm loader produced TWO instances of devices.js ("./x" vs
// "x" cache keys), so screens and the test handle read different switches.
// esbuild dedupes by resolved path; the property we need is its default.
import * as esbuild from "esbuild";
import { readFileSync } from "fs";
import path from "path";

// Relative imports can't be esbuild aliases (alias keys must be bare
// specifiers), so the in-src re-pointing rides an onLoad plugin: when the
// graph resolves ./mock-device.js, serve the teststub's contents under that
// resolved path — dedupe still applies.
//
// succession-library-js is a BARE specifier (the github package), so it can
// use an alias in the alias table below — the stub stands in for the whole
// library in the test bundle (the test-entry graph only reaches screens /
// router / devices; real-library behaviour is pinned by the library's own
// suite and by script-js tests that import the package directly).
const swaps = {
  "mock-device.js": readFileSync("src/teststub/mock-device.teststub.js", "utf8"),
};
const swapTeststubs = {
  name: "swap-teststubs",
  setup(build) {
    build.onLoad({ filter: /mock-device\.js$/ }, (args) => {
      const base = path.basename(args.path);
      if (swaps[base]) return { contents: swaps[base], loader: "js" };
      return undefined;
    });
  },
};

await esbuild.build({
  entryPoints: { "test-entry": "test-entry.js" },
  outdir: "./test-bundle",
  bundle: true,
  format: "esm",
  platform: "neutral",
  external: ["ethers"],
  alias: {
    "@ledgerhq/hw-transport-webusb": "./src/teststub/webusb.teststub.js",
    "@ledgerhq/hw-app-eth": "./src/teststub/ethapp.teststub.js",
    "succession-library-js": "./src/teststub/succession-library-js.teststub.js",
  },
  plugins: [swapTeststubs],
  outExtension: { ".js": ".mjs" },
});

// THE FRESHNESS STAMP (Dec 20): write the sha256 of the inputs beside the
// bundle; the nets recompute and fail if the bundle is stale.
import { computeStamp, STAMP_FILE } from "./bundle-stamp.mjs";
import { writeFileSync } from "fs";
writeFileSync(STAMP_FILE, JSON.stringify({ stamp: computeStamp(), builtAt: new Date().toISOString() }, null, 2) + "\n");
console.log("stamp →", STAMP_FILE);
console.log("test bundle built");
