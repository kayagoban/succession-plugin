# SuccessionWallet (browser extension)

The Succession protocol's reference browser extension — a Chrome/Firefox
(MV3) wallet that creates, funds, deploys, signs for, and scrapes a
Succession wallet on an EVM chain, with hardware-ledger support (currently
dormant; see below).

It is the reference client for
[`succession-library-js`](https://github.com/kayagoban/succession-library-js),
which supplies the protocol core: message-lane derivation, schedule mining,
lean artifacts, and serial message signing. The lockfile pins the library by
its git tip.

## Prerequisites

- Node.js ≥ 20
- npm
- A Chromium-class browser for loading the built extension

## Install

```sh
npm install
```

This fetches `succession-library-js` from GitHub (per `package-lock.json`),
plus `ethers` and the extension's other dependencies.

## Build

```sh
npm run build     # builds the extension into dist/ — load unpacked from there
```

## Load the extension

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select the `dist/` directory

`deploy_plugin.sh` builds and stages `dist/` to `/tmp/plugin-dist` if you
prefer reloading from a fixed path.

## Run the test nets

The repository carries its own test suite — the same nets that gated the
stage-1 certification. 129 tests, no external runner beyond node:test.

```sh
npm test          # all nets: 129 tests
```

Two of the nets (`screens.test.js`, `router-integration.test.js`) do not
import the plugin sources directly — they import a **built test bundle** and
guard against staleness: `test/bundle-fresh.mjs` compares a source stamp
against the bundle's stamp file and fails loudly, with the cure in the
error message, if the bundle predates the sources. Build the bundle first:

```sh
npm run bundle-tests   # builds test-bundle/ from src/, stamps it
npm test               # then run the nets
```

If you see `STALE TEST BUNDLE` on `npm test`, that gate fired — run
`npm run bundle-tests` and test again.

A full-from-scratch check is therefore:

```sh
npm install
npm run bundle-tests
npm test        # 129/129
npm run build   # then load dist/ unpacked
```

## Repository layout

| Path | What |
|---|---|
| `src/` | Extension sources: router, screens, pipelines, service worker, offscreen document, workers, teststubs |
| `public/` | Static assets copied verbatim into `dist/`: manifest, pages, icons, sounds |
| `test/` | The test nets (node:test) + `bundle-fresh.mjs` stale-bundle gate + `mmr-vectors.json` forge vectors |
| `build.mjs` | Bundles `src/` + `public/` → `dist/` (esbuild) |
| `test-esbuild.mjs` | Builds the test bundle (`test-bundle/`) used by the bundle-consuming nets |
| `bundle-stamp.mjs` | Source-stamp computation shared by the builder and the gate |

## Ledger lane status

The ledger route handlers and device plumbing are present but **resting**:
the lane is snipped just after the warning page (the stock Ledger firmware
cannot produce the serial signatures the protocol requires). The routes
remain registered and the pages reachable for the resurrection that arrives
with the custom device application.

## Licence

See `package.json` for the licence declaration and the library's repository
for the protocol core's licensing.
