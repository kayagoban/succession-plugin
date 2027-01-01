// setup.js — THE HOST (Phase 4a, the route-table refactor).
//
// One page, one job, the the flat single-page pattern at tab scale (the product doc):
// boot-derived truth -> one route table -> flat handlers. The funnel's
// nesting (renderGenesisChain's four closures) is dissolved: each screen
// is a route handler, each transition a navigate, cancel one goBack.
// The route table holds the rulings; the handlers hold only their own
// screen's work.
//
//  boot: read the truths (ctx) -> resolveRoute -> render
//  every handler: render its screen, wire its buttons to navigate/goBack
//  cancel anywhere: goBack("choice") — the ruled destination
//  the torch-pass (setupHandoff) and the ledger gate stay: session
//  side-channels consumed at route boundaries, exactly once.

import { ethers, JsonRpcProvider } from "ethers";
import { renderSepoliaSetup, hasSepoliaSetup, renderFirstRunWarning,
         renderConnectChoice,
         renderLedgerWaiting, renderLedgerUSB, renderGenesisPending,
         renderTxAcceptance, renderWalletDeployed, renderAwaitingDeployment,
         renderSendDialog, renderScrapeDialog, renderSetStipendDialog,
         renderTxIncuded, renderSentReceipt } from "./screens.js";
import { enterBalanceMode } from "./balance.js";
import { pagePoll, beginInPageMine, endInPageMine } from "./screens.js";
import { setRpc, CHAIN_ID, WALLET, FAMILY, REGISTRY, getRpc,
         getCurrentWallet, setCurrentWallet, clearCurrentWallet,
         CHAIN } from "../core/mode.js";
import { setSoftwareDevice, ledgerPresent, effectiveDevice, ledgerDevice,
         clearSoftwareDevice, hasSoftwareDevice, revokeLedgerGrants,
         ensureSoftwareMnemonic } from "../crypto/devices.js";
import { hasKeystore } from "../crypto/keystore.js";
import { ALARMS, SK } from "../core/config.js";
import { deployWalletPending } from "../signing/pipelines.js";
import { MESSAGE_LANE_STEM } from "../core/lane.js";
import { REGISTRY_IFACE } from "../core/abi.js";
import { STIPEND_WEI, VALIDITY_WINDOW_BLOCKS, MAX_HEIGHT_AHEAD_BLOCKS,
         makeFastNode, mineFromXpub,
         walletFoldSMP, walletFirstKey } from "succession-library-js";
import { resolveRoute, navigate, goBack, hashOf, currentRoute, ROUTES,
         reconcile, markRendered } from "../router/router.js";
import { obslog, installErrorTrap } from "../core/obs.js";

installErrorTrap("setup");

const $ = (id) => document.getElementById(id);

// The deploy pipeline's cfg (RPC resolved at sign time via getRpc).
const CFGRPC = { RPC: null, CHAIN_ID, WALLET, FAMILY, REGISTRY };

// ============================================================================
// THE TRUTHS (read once per boot; guards judge these, never habits)
// ============================================================================

async function readCtx() {
  // The mine's product lives in session (minedSchedule) — the guard's
  // scheduleMined truth reads IT (the route-params refinement the comment
  // promised; the third live stoppage,: the funding guard bounced
  // #/funding back to #/genesis because this was hardcoded false, and
  // genesis re-mined with no mnemonic → "mineSchedule: mnemonic required").
  // THE SCHEDULE TRUTH IS PERSISTENT
  // must not demand a genesis walk): minedSchedule lives in local storage;
  // session's copy is a mirror for in-flight live updates. Read local FIRST.
  const { setupHandoff, justCreated, awaitingDeployment, softwareUnlocked } =
    await chrome.storage.session.get(["setupHandoff", "justCreated", "awaitingDeployment", "softwareUnlocked"]);
  const minedSchedule =
    (await chrome.storage.local.get(["minedSchedule"])).minedSchedule
    ?? (await chrome.storage.session.get(["minedSchedule"])).minedSchedule;
  const ctx = {
    rpcGate: await hasSepoliaSetup(),
    keystore: await hasKeystore(),
    // THE UNLOCK IS SESSION TRUTH
    // error): hasSoftwareDevice is per-context module state, which
    // contradicted itself across tabs and reloads — the router disbelieved
    // a successful gate and evicted balance->warning->funnel (twice
    // witnessed in the swlog). The flag the connect-auth gate reads is the
    // one truth every context shares: written by EVERY unlock path, wiped
    // by every fresh load. Routing reads THAT, never module memory.
    unlocked: !!softwareUnlocked,
    walletOfRecord: await getCurrentWallet(),
    scheduleMined: !!minedSchedule,
    deployed: !!setupHandoff,
    justCreated: !!justCreated,   // the one-show law's truth, written by the software flow
    // The lane the wallet life belongs to (the lane split): the handoff
    // records which channel's funnel deployed the wallet. The fallback
    // chain stamps the lane's balance route from this.
    laneBalance: setupHandoff?.viaLedger ? "ledgerBalance" : "softwareBalance",
    // THE AWAITING TRUTH (the proof-before-memory law): while a
    // deployment package is in flight, the funnel's wallet-life pages are
    // NOT honest destinations — no wallet-of-record may exist yet. The
    // in-flight monitor owns the seat until the registry proves the
    // deployment. Exposed so guards can demand it.
    awaitingDeployment: !!awaitingDeployment,
  };
  return ctx;
}

// ============================================================================
// THE RENDER TABLE — route name -> handler. Resolved by the router's guard
// walk; a handler is only ever called for a route whose guard PASSED.
// Every handler is flat: render, wire buttons, return.
// ============================================================================

const RENDER = {
  // ---- PRE-LANE (shared; the choice has not happened) ---------------------
  // The RPC gate (production Sepolia: the user's node URL).
  rpc() {
    // THE REMEMBERED RPC: the station re-reads the
    // stored URL and shows it — revisit shows what was entrusted, the
    // handshake only re-runs on Connect. NO default-constant special-case:
    // the first cut blanked the field when the user's URL equaled the
    // compiled-in default (mode.js's RPC *is* this machine's LAN node),
    // erasing an entrusted URL. The field now always shows the EFFECTIVE
    // node — fresh install shows the compiled default, honestly.
    (async () => {
      const saved = await getRpc();
      renderSepoliaSetup(async (url) => {
        await setRpc(url);
        navigate(hashOf("warning"));
      }, null, { presetRpc: saved });
    })();
  },

  warning() {
    renderFirstRunWarning(
      () => navigate(hashOf("choice")),
      () => navigate(hashOf("rpc")), // GO BACK MEANS THE SEPOLIA STATION
    );
  },

  choice() {
    renderConnectChoice(
      async () => {
        // THE DEPLOY MOMENT: the click on
        // "New software wallet" is where the wallet is DEPLOYED — the secret
        // provisions here (plaintext local storage; trusted set: Chrome's
        // profile, named and accepted), and genesis receives it, never
        // creates it. ensureSoftwareMnemonic is idempotent: a second click
        // hands the SAME wallet, not a new one.
        const mnemonic = await ensureSoftwareMnemonic();
        setSoftwareDevice(mnemonic);
        navigate(hashOf("softwareGenesis"));
      },
      () => navigate(hashOf("ledgerUSB")), // : ledger ▶ the WebUSB claim station
    );
  },

  // THE WEBUSB STATION: ledgerConnect RENAMED to
  // ledgerUSB — all it does is connect WebUSB (claim a grant). Its whole
  // behavior lives in the page: probe the grant on load; the button is
  // FLEXIBLE: grant live → "Next", passes straight on to
  // ledgerGenesis; no grant → "Connect Ledger", spawns the WebUSB picker
  // (the user gesture WebUSB demands) and goes IMMEDIATELY to ledgerGenesis
  // on return. Back → choice.
  async ledgerUSB() {
    renderLedgerUSB(
      () => navigate(hashOf("ledgerGenesis")),
      () => navigate(hashOf("choice")),
    );
  },

  // ---- THE SOFTWARE LANE (unprefixed names) --------------------------------
  // software and phrase DELETED: the keystore
  // funnel entry and the one-show mnemonic page belonged to the retired lock design.
  // The wallet is deployed at the choice click (ensureSoftwareMnemonic).

  softwareGenesis() {
    // THE NO-LOCK GENESIS
    // anymore"): the passphrase prompt is GONE. The wallet's secret lives
    // plaintext in local storage (trusted set: Chrome's profile, named and
    // accepted); ensureSoftwareMnemonic provisions once on first demand
    // and returns the SAME words every session after. No unlock, no
    // gate-keeper, no feed-starved mine (the killer of the blank-tab
    // mystery — the mine never boots unfed again).
    // ◀ Back → the choice fork (always, even mid-mine — backing out does
    // not destroy; the mine keeps running orphaned).
    // Next ▶ INACTIVE until the mine's artifact exists (the view owns the
    // gate — the pair deployed-disabled, unlocked at mine-done).
    // NEXT LANDS ON THE MONITOR
    // funding and tx-acceptance stations are DISSOLVED — no more packaging
    // interstitials; the monitor builds the package itself from the live
    // amount the user enters there).
    (async () => {
      const mnemonic = await ensureSoftwareMnemonic();
      // The in-memory device rides the same words (popup/sign paths read it).
      setSoftwareDevice(mnemonic);
      renderGenesisPending(
        (o) => {
          // AWAIT THE WRITE BEFORE NAVIGATING (— the wrong-page
          // race): an un-awaited session.set could lose the race against
          // the hashchange handler's ctx read, scheduleMined false, and
          // the deployed guard herded the visitor to choice.
          (async () => {
            // THE ONLY MEMORY, TWO ENGINES: the
            // mined schedule persists in chrome.storage.local (survives
            // browser restarts) AND rides session (the router guard's
            // scheduleMined truth, wiped on exit — re-mine guard intact).
            // Writers: exactly the two mine callbacks; consumers: guard +
            // package build + the serial sign lane. One key, both engines.
            await chrome.storage.local.set({ minedSchedule: o.schedule });
            await chrome.storage.session.set({ minedSchedule: o.schedule });
            // THE WALLET'S KEY LIST (the second genesis product): blockOrigin
            // (the deploy block, the family segment) and transactionRoot (the
            // fold over the 2^18 keys). Both ride createWallet and the whole
            // life of the wallet; keep them in the same two engines.
            if (o.walletTree) {
              await chrome.storage.local.set({ walletTree: o.walletTree });
              await chrome.storage.session.set({ walletTree: o.walletTree });
            }
            // THE SHADOW): write-once
            // origin — authored ONLY by the mine, promoted ONLY by graft,
            // read ONLY when the working copy fails its anchor check. A
            // mirror can copy a bug; an origin cannot (it has one writer).
            await chrome.storage.local.set({ minedScheduleShadow: o.schedule });
            navigate(hashOf("softwareDeployed"));
          })();
        },
        () => navigate(hashOf("choice")), // : genesis Back → choice, deterministic
        { mnemonic },
      );
    })();
  },

  // ---- THE MONITOR IS THE STATION  -----------------------
  // softwareFunding and software-tx are GONE: the amount is collected ON the
  // monitor (its Connect/sign reads the live field), the package is built
  // HERE from the freshly-mined schedule + that amount, and there is no
  // second page between the mine and the wait. Back from the monitor is the
  // wizard's honest edge: → choice (the hosted page now owns funding edits
  // end-to-end — changing the amount is a monitor-field edit, not a page).
  //
  // THE LANE SPLIT: `deployed` is gone — each
  // lane has its own handler with its own literals (the shape of
  // softwareBalance/ledgerBalance below). The shared work — the package
  // build, the whitelist, the monitor, the poll — is the one helper
  // renderDeployedBody; everything that differs by lane is said here.
  softwareDeployed() {
    return renderDeployedBody({ viaLedger: false, balanceRoute: "softwareBalance" });
  },

  ledgerDeployed() {
    return renderDeployedBody({ viaLedger: true, balanceRoute: "ledgerBalance" });
  },

  softwareBalance() {
    enterBalanceMode(BALANCE_HOOKS_SOFTWARE, undefined, undefined, "software");
  },

  // THE DOUBT PAGE, ONE PER LANE
  // ledgerYouSureAboutThat and softwareYouSureAboutThat"). The page body is
  // one shared helper; each lane's handler names its own No/Yes routes. Yes
  // leads to the lane's SCRAPE step (softwareScrape / ledgerScrape), which in
  // turn owns the abandonment (the scrape succeeds -> the exit runs).
  softwareYouSureAboutThat() {
    renderYouSureAboutThatPage("softwareBalance", "softwareScrape");
  },

  ledgerYouSureAboutThat() {
    renderYouSureAboutThatPage("ledgerBalance", "ledgerScrape");
  },

  // THE SCRAPE STEP: the shared destination dialog
  // ("Scrape and abandon your SuccessionWallet"), then the worker's scrape
  // room -> the confirm window -> scrapePending. On success the lane's EXIT
  // runs (software: the detonation; ledger: the detach) and the visitor
  // returns to the funnel's start. Cancel or refusal: nothing is destroyed,
  // the balance stands.
  softwareScrape() {
    renderScrapeDialog(
      () => navigate(hashOf("softwareBalance")),
      async (to) => {
        const hash = await submitScrape(to);
        if (!hash) return;
        // THE DETONATION (moved verbatim from the doubt page — one
        // detonation body, now behind a COMPLETED scrape):
        obslog("setup", "disconnectInvoked", { stack: new Error().stack, via: "softwareScrape" });
        clearSoftwareDevice();
        await chrome.storage.local.remove(["softwareMnemonicLocal", "softwareKey", "serialKeystore", "sepoliaRpc"]);
        // (serialArtifact retired — nothing to remove; kept as a no-op scrap for one era)
        await clearCurrentWallet();
        await chrome.storage.local.remove(["minedSchedule"]);
        await chrome.storage.session.remove(["minedSchedule", "awaitingDeployment", "setupHandoff"]);
        obslog("setup", "disconnectDetonated", { via: "softwareScrape" });
        navigate(hashOf("rpc"));
      },
    );
  },

  ledgerScrape() {
    renderScrapeDialog(
      () => navigate(hashOf("ledgerBalance")),
      async (to) => {
        const hash = await submitScrape(to);
        if (!hash) return;
        // THE LEDGER DETACH (the old BALANCE_HOOKS_LEDGER.onDisconnect body,
        // verbatim — now behind a COMPLETED scrape): grants revoked, record
        // cleared, back to the funnel's start.
        obslog("setup", "disconnectInvoked", { stack: new Error().stack, via: "ledgerScrape" });
        clearSoftwareDevice();
        if (!(await hasKeystore())) {
          const n = await revokeLedgerGrants();
          obslog("setup", "disconnectForget", { grants: n });
        }
        await clearCurrentWallet();
        navigate(hashOf("warning"));
      },
    );
  },

  softwareSend() {
    renderSendDialog(
      () => navigate(hashOf("softwareBalance")),
      (hash) => {
        chrome.storage.session.set({ sentHash: hash });
        navigate(hashOf("software-included"));
      },
    );
  },

  softwareStipend() {
    renderSetStipendDialog(
      () => navigate(hashOf("softwareBalance")),
      (hash) => {
        chrome.storage.session.set({ sentHash: hash });
        navigate(hashOf("software-included"));
      },
    );
  },

  async "software-included"() {
    const { sentHash } = await chrome.storage.session.get(["sentHash"]);
    renderTxIncuded(() => navigate(hashOf("softwareBalance")), { hash: sentHash });
  },

  // softwareUnlock DELETED: the password prompt
  // is abolished with the retired lock design.

  // ---- THE LEDGER LANE (ledger-prefixed; the prefix rule) --------------------
  ledgerGenesis() {
    (async () => {
      // THE LEDGER MINE, flat — this route IS the ledger lane's genesis.
      // (The ledgerMinePending session flag is dead: the route says it.)
      // : the funding
      // and tx-acceptance stations are DISSOLVED — genesis Next lands
      // straight on the monitor (ledgerDeployed), which builds the package from
      // the mined schedule. Same awaited-write race guard as softwareGenesis:
      // the session.set must land before the navigation or the deployed
      // guard reads scheduleMined false and herds the visitor to choice.
      renderGenesisPending(
        (o) => {
          (async () => {
            await chrome.storage.session.set({ minedSchedule: o.schedule });
            if (o.walletTree) await chrome.storage.session.set({ walletTree: o.walletTree });
            navigate(hashOf("ledgerDeployed"));
          })();
        },
        () => goBack("choice"),
        { mine: ledgerMine, ledgerWalletTree: ledgerWalletTree },
      );
    })();
  },

  ledgerBalance() {
    enterBalanceMode(BALANCE_HOOKS_LEDGER, undefined, undefined, "ledger");
  },

  ledgerSend() {
    renderSendDialog(
      () => navigate(hashOf("ledgerBalance")),
      (hash) => {
        chrome.storage.session.set({ sentHash: hash });
        navigate(hashOf("ledger-included"));
      },
    );
  },

  ledgerStipend() {
    renderSetStipendDialog(
      () => navigate(hashOf("ledgerBalance")),
      (hash) => {
        chrome.storage.session.set({ sentHash: hash });
        navigate(hashOf("ledger-included"));
      },
    );
  },

  async "ledger-included"() {
    const { sentHash } = await chrome.storage.session.get(["sentHash"]);
    renderTxIncuded(() => navigate(hashOf("ledgerBalance")), { hash: sentHash });
  },
};

// ============================================================================
// THE DOUBT PAGE — one page body, two lanes
// softwareYouSureAboutThat and ledgerYouSureAboutThat). The whole page is the
// image (plugin/public/you-sure-about-that.jpg); No returns to the lane's
// balance, Yes goes on to the lane's SCRAPE step — the abandonment runs only
// after the scrape completes.
// ============================================================================

function renderYouSureAboutThatPage(noRoute, yesRoute) {
  document.body.innerHTML = `
    <img src="you-sure-about-that.jpg" alt=""
         style="position:fixed;top:0;left:0;width:100vw;height:100vh;object-fit:cover;z-index:0;pointer-events:none;">
    <div style="position:fixed;left:0;right:0;bottom:15%;z-index:1;display:flex;gap:12px;padding:14px 16px;background:linear-gradient(transparent, rgba(0,0,0,0.55));">
      <button id="usatNo" style="flex:1;padding:14px;border:0;border-radius:8px;background:#c0392b;color:#fff;font-size:18px;cursor:pointer;">No</button>
      <button id="usatYes" style="flex:1;padding:14px;border:0;border-radius:8px;background:#2ecc71;color:#fff;font-size:18px;cursor:pointer;">Yes</button>
    </div>`;
  $("usatNo").onclick = () => navigate(hashOf(noRoute));
  $("usatYes").onclick = () => navigate(hashOf(yesRoute));
}

// THE SCRAPE SUBMISSION — the dialog's Review is the knock; the worker opens
// the confirm window, the window signs via scrapePending, the worker answers
// the hash (or an error the dialog shows inline). Returns null when the user
// did not complete it — the caller must NOT destroy anything then.
async function submitScrape(to) {
  const errBox = $("scErr");
  const go = $("scGo");
  if (go) { go.disabled = true; go.textContent = "Opening confirmation…"; }
  try {
    const resp = await chrome.runtime.sendMessage({ method: "scrapeRequest", params: [{ to }] });
    if (resp?.error) throw new Error(resp.error.message || String(resp.error));
    if (!resp?.result) throw new Error("no response from worker");
    return resp.result;
  } catch (e) {
    if (errBox) {
      errBox.style.display = "block";
      errBox.textContent = e.code === 4001 ? "Scrape rejected or timed out." : ("Scrape failed: " + (e?.message || e));
    }
    if (go) { go.disabled = false; go.textContent = "Review scrape"; }
    return null;
  }
}

// ============================================================================
// THE DEPLOYED STATION — the shared body. Everything that differs by lane is
// said by the two handlers above; this helper only holds the work they share
// (package build, scalar whitelist, monitor, pagePoll).
// ============================================================================

async function renderDeployedBody({ viaLedger, balanceRoute }) {
  const { setupHandoff, awaitingDeployment } = await chrome.storage.session.get(["setupHandoff", "awaitingDeployment"]);
  const minedSchedule =
    (await chrome.storage.local.get(["minedSchedule"])).minedSchedule
    ?? (await chrome.storage.session.get(["minedSchedule"])).minedSchedule;
  // The celebration form: only when a FINISHED handoff exists — a fresh-mine
  // arrival has neither package nor handoff and must fall through to the build.
  if (!awaitingDeployment && setupHandoff) {
    const addr = setupHandoff?.address || "";
    renderWalletDeployed(() => navigate(hashOf(balanceRoute)), { address: addr });
    return;
  }
  // No package, no schedule: nothing to watch or build — refused (the
  // guard should have caught this; belt and braces at the handler too).
  if (!awaitingDeployment && !minedSchedule) return navigate(hashOf("choice"));
  // THE PACKAGE IS BUILT HERE: the in-flight package is
  // assembled FROM THE MINED SCHEDULE at arrival — the funding/tx
  // interstitials are gone. No schedule → no package → the visitor is
  // refused to choice (deep-link honesty preserved).
  if (minedSchedule) {
    // AWAIT THE DERIVATION (— the "{}" bug): getAddress is async;
    // without await a Promise serialized into storage as {} and the
    // whitelist's address regex threw before the monitor could paint.
    // THE LANE'S OWN DEVICE$1
    // the ledger lane must NOT ask effectiveDevice — the software secret
    // session in local storage wins that seat, and the ledger's package
    // would be built with the SOFTWARE signer's address. The lane names its
    // device.
    const laneDevice = viaLedger ? ledgerDevice : await effectiveDevice(CHAIN_ID);
    // THE WALLET TREE (from genesis): blockOrigin is the deploy block (the
    // family segment), transactionRoot the committed key list, firstSigner
    // its position-0 key. hdPathIndex is the position counter — 0 at birth.
    const providerNow = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
    const walletTree =
      (await chrome.storage.session.get(["walletTree"])).walletTree
      ?? (await chrome.storage.local.get(["walletTree"])).walletTree;
    if (!walletTree) throw new Error("walletTree missing — re-run the genesis (the wallet's key list)");
    const blockOrigin = walletTree.blockOrigin;
    const transactionRoot = walletTree.transactionRoot;
    const firstSigner = walletTree.firstSigner;
    const firstSignerPath = `44'/60'/235711'/${blockOrigin}'/0`;
    const hdPathIndex = 0;
    // THE REGISTRY KEY IS THE POINTER: the mnemonic's canonical
    // m/44'/60'/0'/0/0 address. It funds nothing — the courier (a browser
    // wallet with its own mnemonic, in the wild) pays and signs createWallet,
    // and the registry maps this key -> wallet so the wallet can be found.
    const registryKey = await laneDevice.getAddress("44'/60'/0'/0/0");
    await chrome.storage.session.set({ awaitingDeployment: {
      registry: REGISTRY,
      chainId: String(CHAIN_ID),
      registryKey,
      firstSigner,
      firstSignerPath,
      transactionRoot,
      hdPathIndex: String(hdPathIndex),
      blockOrigin: String(blockOrigin),
      scheduleOrigin: String(minedSchedule.scheduleOrigin ?? await providerNow.getBlockNumber()),
      stipend: String(STIPEND_WEI),
      validityWindow: String(VALIDITY_WINDOW_BLOCKS),
      scheduleWidth: String(minedSchedule.width),
      scheduleRoot: minedSchedule.root,
      maxHeightAhead: String(MAX_HEIGHT_AHEAD_BLOCKS),
    }});
  }
  // Re-read: the block above may have JUST built the package (fresh-mine
  // arrival) — pkg must bind the built truth, not the boot's absence.
  const pkg = (await chrome.storage.session.get("awaitingDeployment")).awaitingDeployment;
  // THE SCALAR WHITELIST (the [object Object] bug): the hosted
  // page's URL is built from NAMED SCALARS ONLY, never the spread
  // package — a non-string field (a device object rode in once) must
  // DIE HERE, loudly, not ride the URL as "[object Object]" and poison
  // the deployment's firstSigner. The regex is the contract: a signer
  // that is not a 20-byte hex address refuses the whole navigation.
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(pkg.firstSigner))) {
    throw new Error(`awaitingDeployment.firstSigner is not an address: ${String(pkg.firstSigner)}`);
  }
  // THE AMOUNT LIVES ON THE HOSTED DAPP: the
  // monitor no longer collects or carries a funding value — the dapp's
  // own field is the one place funding is named, and its sign button
  // reads it. The URL carries the deployment package only.
  const poll = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  const registryIface = REGISTRY_IFACE;
  // THE WIZARD'S EDGE, REWIRED: Back no longer
  // re-opens funding — that page is dissolved. the wizard back edge
  // from the monitor is the choice fork.
  renderAwaitingDeployment(
    () => {
      // Re-open the hosted page. The amount is the dapp's to collect.
      const qs = new URLSearchParams({
        registry: String(pkg.registry),
        chainId: String(pkg.chainId),
        registryKey: String(pkg.registryKey),
        firstSigner: String(pkg.firstSigner),
        stipend: String(pkg.stipend),
        transactionRoot: String(pkg.transactionRoot),
        hdPathIndex: String(pkg.hdPathIndex),
        blockOrigin: String(pkg.blockOrigin),
        scheduleOrigin: String(pkg.scheduleOrigin),
        validityWindow: String(pkg.validityWindow),
        scheduleWidth: String(pkg.scheduleWidth),
        scheduleRoot: String(pkg.scheduleRoot),
        maxHeightAhead: String(pkg.maxHeightAhead),
      }).toString();
      chrome.windows.create({ url: `https://kayagoban.github.io/succession-connect/?${qs}`, focused: true });
    },
    () => navigate(hashOf("choice")),
    pkg,
  );
  // pagePoll owns the skeleton: the #depStatus marker is the lifetime.
  // THE PROOF BEFORE MEMORY: the wallet is
  // remembered ONLY when the registry itself answers
  // walletOf(funder) — the deployment is verified on-chain, never
  // assumed. Until that answer, no wallet-of-record is stored, and a
  // reload while waiting boots back into this monitor (the handoff
  // persists; the funnel resumes watching, not pretending).
  pagePoll("depStatus", async (marker) => {
    // THE REGISTRY IS KEYED BY THE REGISTRY KEY — the pointer (the
    // mnemonic's canonical m/44'/60'/0'/0/0 address) the package carries.
    // firstSigner is the seat at the deploy block; it is NOT a registry
    // key and walletOf(firstSigner) is always the zero address. Fall back
    // to deriving the key from the lane device for an old package shape.
    const pollDevice = viaLedger ? ledgerDevice : await effectiveDevice(CHAIN_ID);
    const registryKey = pkg.registryKey ?? await pollDevice.getAddress("44'/60'/0'/0/0");
    const res = await poll.call({ to: pkg.registry, data: registryIface.encodeFunctionData("walletOf", [registryKey]) });
    if (res && res !== "0x" && !/^0x0+$/.test(res)) {
      const wallet = ethers.getAddress("0x" + res.slice(26));
      obslog("setup", "deployedInflight.found", { wallet });
      await setCurrentWallet(wallet); // the reunion: the registry PROVED it
      // THE SERIAL MEMORY, AT PROOF (: the mined
      // schedule (session's minedSchedule — written at mine completion,
      // before the wallet could exist) is bound to the wallet here, the
      // moment the registry PROVES deployment. This is the one writer:
      // every proof passes through the monitor, so every wallet is deployed
      // with its voice. The record dies with currentWallet (scrape/reset).
      // THE SCHEDULE IS NOT STATE
      // is retired): the wallet of record is identity, derivable on demand
      // (mnemonic → firstSigner → Registry.walletOf), and the wallet's
      // scheduleOrigin is the contract's own immutable. Nothing is persisted at
      // proof. The mine's minedSchedule (chrome.storage.session) stays the
      // ONLY memory — written at mine completion, consumed at sign time. If
      // the browser dies between mine and sign, the peaks die with the
      // session and the sign path says so loudly (re-mine to restore).
      // The proof retires the in-flight truth: awaitingDeployment means a
      // package AWAITS its wallet; the record existing ends that. Left
      // behind, the guards contradict (softwareBalance demands warning,
      // the deployed guard still admits) and the monitor re-renders forever
      // (the loop the walk found: the stale flag was never retired).
      await chrome.storage.session.remove(["awaitingDeployment"]);
      marker.textContent = `Wallet deployed: ${wallet} — opening your balance…`;
      navigate(hashOf(balanceRoute));
      return true; // tick-truth stop: the poll's purpose is served
    }
    marker.textContent = "Watching the chain for your wallet's creation…";
    return false;
  }, { ms: 4000 });
}

// ============================================================================
// THE BALANCE HOOKS — one per lane (the lane split: the wiring differs by
// signer and disconnect ritual; the VIEW they drive is the shared surface).
// ============================================================================

async function openPairTab() {
  chrome.tabs.create({ url: "pair.html" });
}

const BALANCE_HOOKS_SOFTWARE = {
  onSend: () => navigate(hashOf("softwareSend")),
  onSetStipend: () => navigate(hashOf("softwareStipend")),
  onConnectLedger: openPairTab, // chooser must live in a real tab (chromium#40233645)
  onDisconnect: () => {
    // THE BUTTON ONLY ASKS: "Delete software
    // wallet" routes to the lane's doubt page (softwareYouSureAboutThat);
    // Yes leads to softwareScrape, and only a COMPLETED scrape detonates.
    navigate(hashOf("softwareYouSureAboutThat"));
  },
};

const BALANCE_HOOKS_LEDGER = {
  onSend: () => navigate(hashOf("ledgerSend")),
  onSetStipend: () => navigate(hashOf("ledgerStipend")),
  onConnectLedger: openPairTab, // chooser must live in a real tab (chromium#40233645)
  onDisconnect: () => {
    // Same instrumentation as the software hook (one law, two lanes): the
    // ledger's Disconnect now walks the same doubt -> scrape path
    // (ledgerYouSureAboutThat -> ledgerScrape); the detach (grants revoked,
    // record cleared) runs only after a COMPLETED scrape.
    navigate(hashOf("ledgerYouSureAboutThat"));
  },
};

// ============================================================================
// THE LEDGER CHANNEL (branch entry from #/choice) — the gate, the mine,
// the torch-pass. Flat: grant -> gate -> branch by the verdict.
// ============================================================================

async function ledgerChannelEntry() {
  if (await ledgerPresent()) return runLedgerWalletOfGate();
  await chrome.storage.session.set({ ledgerIntent: true });
  const gate = await new Promise((resolve) => {
    const listener = (msg) => {
      if (msg?.kind !== "pair-ready") return false;
      chrome.runtime.onMessage.removeListener(listener);
      resolve(true);
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    chrome.tabs.create({ url: "pair.html?intent=setup" });
    setTimeout(() => { chrome.runtime.onMessage.removeListener(listener); resolve(false); }, 600000);
  });
  if (!gate) return navigate(hashOf("choice"));
  await runLedgerWalletOfGate();
}

async function runLedgerWalletOfGate() {
  const res = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ kind: "ledgerWalletOfGate" }, (r) => {
      if (chrome.runtime.lastError) return resolve({ error: chrome.runtime.lastError.message });
      resolve(r);
    });
  });
  obslog("setup", "ledgerGate", res || { error: "no response" });
  if (res?.result?.wallet) {
    await chrome.storage.session.set({ setupHandoff: { address: res.result.wallet, done: true, viaLedger: true } });
    await setCurrentWallet(res.result.wallet);
    navigate(hashOf("ledgerBalance"));
    return;
  }
  // Branch 4: no wallet for this device — the LEDGER genesis chain, by
  // ROUTING (the lane split: no ledgerMinePending session flag — the
  // route name IS the lane).
  navigate(hashOf("ledgerGenesis"));
}

// THE LEDGER MINE (— unchanged from its deployment this session.
async function ledgerMine({ count, onProgress }) {
  if (count === undefined) throw new Error("ledgerMine: count required (the caller owns the horizon — CPU-loop law)");
  const stem = await new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ kind: "ledgerStem" }, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!r?.result) return reject(new Error(r?.error?.message || "ledger stem read failed"));
      resolve(r.result);
    });
  });
  obslog("setup", "ledgerStem", { stemPath: MESSAGE_LANE_STEM, address: stem.address });
  const HDNodeWallet = ethers.HDNodeWallet;
  const node = makeFastNode(stem.publicKey, stem.chainCode, HDNodeWallet, ethers.sha256, ethers.SigningKey);
  const xpub = node.extendedKey;
  const provider = new JsonRpcProvider(await getRpc(), CHAIN_ID, { staticNetwork: true });
  // THE SCHEDULE'S ORIGIN: the block this schedule begins — read once here,
  // carried by the mined artifact and passed exactly to createWallet.
  const scheduleOrigin = await provider.getBlockNumber();
  // THE IN-PAGE KILL: the ledger mine runs
  // in-page, so its stop is the shared AbortSignal — registered where the
  // Worker handle would be, fired by the same stopActiveMiner Back uses.
  const signal = beginInPageMine();
  try {
    return await mineFromXpub(provider, REGISTRY, xpub, {
      count,
      scheduleOrigin,
      validityWindow: VALIDITY_WINDOW_BLOCKS,
      rpcUrl: await getRpc(),
      abortSignal: signal,
      onDeviceCheck: async ({ path, address }) => {
        // THE LEDGER, NAMED$1
        // effectiveDevice prefers the software seat, and with the no-lock
        // softwareMnemonicLocal in local storage that seat ALWAYS answers —
        // the gate compared the Ledger's derived address against the
        // software key's address and "refused to mine". ledgerMine is the
        // ledger lane: it asks the Ledger.
        const devAddr = await ledgerDevice.getAddress(path);
        const ok = devAddr.toLowerCase() === address.toLowerCase();
        obslog("setup", "provenanceGate", { path, ok });
        return ok;
      },
      onProgress,
    });
  } finally {
    endInPageMine(signal);
  }
}

// THE LEDGER LANE'S WALLET TREE: the family stem comes from the Ledger
// (m/44'/60'/235711'/<blockOrigin>'), the fold is the same SMP fan.
async function ledgerWalletTree({ blockOrigin, onProgress }) {
  const stemPath = `44'/60'/235711'/${blockOrigin}'`;
  const stem = await new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ kind: "ledgerStem", path: stemPath }, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!r?.result) return reject(new Error(r?.error?.message || "ledger family stem read failed"));
      resolve(r.result);
    });
  });
  const HDNodeWallet = ethers.HDNodeWallet;
  const node = makeFastNode(stem.publicKey, stem.chainCode, HDNodeWallet, ethers.sha256, ethers.SigningKey);
  const stemXpub = node.extendedKey;
  const t0 = Date.now();
  let folded = 0;
  const count = 1 << 18;
  const onSummit = (n) => {
    folded += n;
    onProgress?.({ phase: "wallet", done: folded, total: count, ms: Date.now() - t0 });
  };
  onProgress?.({ phase: "wallet", done: 0, total: count, ms: 0 });
  const result = await walletFoldSMP({
    stemXpub, width: count, partLeaves: 2048, cap: 8, onSummit,
    spawn: async () => {
      const w = new Worker(chrome.runtime.getURL("wallet-worker.js"));
      return {
        postMessage: (m) => w.postMessage(m),
        set onmessage(f) { w.onmessage = f; },
        set onerror(f) { w.onerror = f; },
        terminate: () => w.terminate(),
      };
    },
  });
  return { transactionRoot: result.root, width: count, blockOrigin, stemXpub,
           partSize: result.partSize, partRoots: result.partRoots,
           firstSigner: walletFirstKey(stemXpub) };
}

// ============================================================================
// THE DEPLOYMENT (the Sign act — the funnel's climax; flattened from
// renderGenesisChain's innermost closure, same semantics, same receipts)
// ============================================================================


// ============================================================================
// THE BOOT (the flat single-page pattern: derive truth, resolve, render — once)
// ============================================================================

async function start() {
  // DEV RESET AFFORDANCE: a command, not a route — read once,
  // stripped from history so a refresh does not silently wipe a wallet.
  if (new URLSearchParams(location.search).has("reset")) {
    await chrome.storage.local.remove(["serialKeystore", "currentWallet"]);
    await chrome.storage.session.clear();
    history.replaceState(null, "", location.pathname); // strip ?reset=1
  }
  const ctx = await readCtx();
  // RESUME: a hash-less load (the plugin icon's
  // bare setup.html) consults the remembered position — the user returns
  // to where they were, guards still sovereign on arrival. An EXPLICIT
  // deep link keeps its say: no hash consultation, no override.
  if (!location.hash) {
    try {
      const { lastRoute } = await chrome.storage.local.get("lastRoute");
      if (lastRoute) location.hash = hashOf(lastRoute);
    } catch (e) {
      obslog("setup", "lastRouteReadFail", String(e?.message || e));
    }
  }
  await renderResolved(ctx);
}

// Re-render on hash changes (back/forward and programmatic navigations):
// re-read the truths (storage may have changed since) and re-resolve —
// reconciliation included (the dead-button fix: the URL is
// corrected to the resolved route, and the render is marked so navigate
// stops trusting a stale address).
window.addEventListener("hashchange", async () => {
  const ctx = await readCtx();
  await renderResolved(ctx);
});

async function renderResolved(ctx) {
  const { route } = resolveRoute(currentRoute() || "warning", ctx);
  reconcile(route);            // the URL never lies, in either direction
  markRendered(route);
  obslog("setup", "route", { hash: location.hash, route });
  // WHERE THE USER IS: every landed page is
  // remembered in local storage — that is where the user "is", and it
  // survives browser restarts. Written AFTER resolution, so only LAWFUL
  // positions are remembered: the guards remain sovereign over anything
  // we might resume to (a remembered route is re-walked on arrival like
  // any other, because it is re-loaded as a hash and resolved fresh).
  chrome.storage.local.set({ lastRoute: route })
    .catch((e) => obslog("setup", "lastRouteWriteFail", String(e?.message || e)));
  // NOT `RENDER[route]?. ?? RENDER.warning`: every handler returns
  // undefined after rendering, and `undefined ?? fallback` treats SUCCESS
  // as absence — the warning painted over every screen (the second live
  // stoppage). Presence decides, not the return value.
  const handler = RENDER[route];
  await (handler ? handler() : RENDER.warning());
}

start();
