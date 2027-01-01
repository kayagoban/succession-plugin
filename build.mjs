import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: {
    background: "src/background.js",
    content: "src/content.js",
    inpage: "src/inpage.js",
    popup: "src/popup.js",
    notify: "src/notify.js",
    tail: "src/tail.js",
    setup: "src/setup.js",
    pair: "src/pair.js",
    pagekit: "src/pagekit.js",
    offscreen: "src/offscreen.js",
    "mine-worker": "src/mine-worker.js",
    "chunk-worker": "src/chunk-worker.js",
    "wallet-worker": "src/wallet-worker.js",
    "probe_panel.bundle": "src/probe_panel.js",
  },
  outdir: "dist",
  bundle: true,
  format: "iife",
  outExtension: { ".js": ".js" },
  define: { "process.env.NODE_ENV": '"production"', "window": "globalThis" },
  loader: { ".js": "jsx" },
  inject: ["src/buffer-shim.js"],
  external: ["node:worker_threads"],
  banner: { js: "" },
  minify: false,
});

// bundle public/* (manifest, popup.html) into dist/
import { cpSync, mkdirSync } from "fs";
mkdirSync("dist", { recursive: true });
cpSync("public", "dist", { recursive: true });
console.log("built → dist (load unpacked in chrome://extensions)");
