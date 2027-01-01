import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: {
    background: "src/ext/background.js",
    content: "src/ext/content.js",
    inpage: "src/ext/inpage.js",
    popup: "src/pages/popup.js",
    notify: "src/pages/notify.js",
    tail: "src/pages/tail.js",
    setup: "src/pages/setup.js",
    pair: "src/pages/pair.js",
    pagekit: "src/router/pagekit.js",
    offscreen: "src/workers/offscreen.js",
    "mine-worker": "src/workers/mine-worker.js",
    "chunk-worker": "src/workers/chunk-worker.js",
    "wallet-worker": "src/workers/wallet-worker.js",
    "probe_panel.bundle": "src/dev/probe_panel.js",
  },
  outdir: "dist",
  bundle: true,
  format: "iife",
  outExtension: { ".js": ".js" },
  define: { "process.env.NODE_ENV": '"production"', "window": "globalThis" },
  loader: { ".js": "jsx" },
  inject: ["src/teststub/buffer-shim.js"],
  external: ["node:worker_threads"],
  banner: { js: "" },
  minify: false,
});

// bundle public/* (manifest, popup.html) into dist/
import { cpSync, mkdirSync } from "fs";
mkdirSync("dist", { recursive: true });
cpSync("public", "dist", { recursive: true });
console.log("built → dist (load unpacked in chrome://extensions)");
