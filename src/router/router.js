// router.js — THE ROUTE TABLE (milestone, the route-table refactor).
//
// pair.js is the reference router (the product doc); this file generalizes its
// shape to the setup tab: THE URL IS THE STATE OF RECORD, the screen is
// derived from the URL, never from habit or memory.
//
// STRUCTURE (the net-integration contract, ruled):
//  resolveRoute(hash, ctx) -> { route, refused } — PURE. Guards are
//  predicates over CHAIN/STORAGE truth (ctx); a failed guard yields the
//  route the truth demands, walked to rest (the URL cannot lie, made
//  mechanical). No DOM, no effects — pinned by router.test.js.
//  navigate(hash) — the effectful shell:
//  sets location.hash; the host listens and renders. Transitions are
//  witnessed (obslog route.from -> route.to).
//  goBack(fallback) — cancel's one spelling.
//
// SIMPLICITY LAW: the resolver is a WALK, nothing
// more — no cycle machinery, no meta-guard, no chained fallback resolver.
// A guard that demands a route that demands itself back is a typo in the
// table; the walk visiting a route twice throws (two lines, the whole
// detector). The fallback chain is just: unknown hash -> first link of
// the chain RESOLVED (one recursive call, reuse, not a second algorithm).

import { obslog } from "../core/obs.js";

// The fallback chain, first-match-wins, evaluated TOP-DOWN. #/rpc is the
// ground floor: the RPC gate screen itself, always renderable. The wallet
// life is lane-shaped now: the chain names the lane's balance route as a
// TEMPLATE — the resolver stamps the actual lane in (the boot truth knows
// which lane's wallet of record exists; readCtx supplies it as ctx.lane).
export const FALLBACK_CHAIN = [
  "rpc",          // no web3 source yet -> the gate screen
  "warning",      // no wallet of record -> the funnel's start
];

// The table: route -> { guard(ctx), render hooks filled by the host }.
// Guards RETURN the demanded route when unmet ("" = allowed); resolution
// walks demands transitively, bounded by the table's own size (a guard
// cycle would be a shape bug; the bound turns it into a visible throw).
export const ROUTES = {
  // ---- PRE-LANE (shared; no prefix — the choice has not happened) --------
  // rpc is the GROUND FLOOR — but only when the gate has not passed: a
  // user with a working RPC belongs at the funnel's start, not at the gate
  // (resting-truth, not renderability: the fallback chain's law).
  rpc:            { guard: () => "" },
                  // : no guard — the sepolia page
                  // rests for anyone who asks for it. Deliberate movement
                  // experiment, step one.
  // WARNING IS A STATION, NOT A CORRIDOR: a
  // record-holder arriving here RESTS at warning — sees the funnel's risk
  // reminder and chooses to proceed. No guard: warning sits before the fork
  // 
  // warning is pre-choice and choice is where the split into the software
  // and ledger lanes happens, so nothing here can name a lane's deployed
  // route).
  //
  // THE FORK IS CLOSED: the ledger lane is
  // snipped — the serial pipeline signs raw digests, which Ledger firmware
  // cannot perform; the lane returns with the custom device app (the
  // integrator's road there is succession-library-rust). No route was
  // removed: every ledger room keeps its guard and simply rests — a deep
  // link lands truthfully, the funnel just never offers the lane. The
  // fork itself is closed at the screen seam: warning's "I understand"
  // hands straight to softwareGenesis (screens.js), so the choice screen
  // and its Ledger offer are never deployed from the funnel.
  warning:        { guard: () => "" },
  choice:         { guard: (c) => (c.rpcGate ? "" : "rpc") },
  // ---- THE SOFTWARE LANE (unprefixed names; the software lane keeps the
  // plain vocabulary) -------------------------------------------------------
  // SURGICAL removals: `software` (the keystore
  // funnel entry), `phrase` (the one-show mnemonic page) and
  // `softwareUnlock` (the password prompt) are DELETED — the current design
  // has no funnel entry to guard, no phrase page to show, no unlock to
  // demand. Deployment happens at the choice click; the secret is the local
  // plaintext key. Strays to the old hashes fall through the unknown-hash
  // chain (rpc -> warning -> lane balance) honestly.
  softwareGenesis:{ guard: (c) => (c.rpcGate ? "" : "rpc") },
  softwareFunding:{ guard: (c) => (!c.scheduleMined ? "softwareGenesis" : c.rpcGate ? "softwareGenesis" : "rpc") },
                  // CASUALTY: the station is dissolved — the
                  // guard herds any stray deep-linker to genesis, which re-arms
                  // the funnel honestly.
  "software-tx":  { guard: (c) => (!c.scheduleMined ? "softwareGenesis" : "softwareDeployed") },
                  // CASUALTY: dissolved likewise — strays
                  // land on the monitor, which builds the package itself.
  softwareBalance:{ guard: (c) => (c.walletOfRecord && !c.awaitingDeployment ? "" : "warning") },
                  // NO-LOCK ERA: the unlocked clause is gone — a
                  // wallet-of-record IS the seat. No password prompt stands
                  // between a record holder and their balance.
  softwareYouSureAboutThat: { guard: (c) => (c.walletOfRecord && !c.awaitingDeployment ? "" : "warning") },
                  // THE DOUBT PAGE, SOFTWARE LANE
                  // one per lane — softwareYouSureAboutThat and
                  // ledgerYouSureAboutThat): same seat as the balance it
                  // guards — a wallet-of-record may be asked to doubt; nobody
                  // else has a wallet to abandon. Yes leads to softwareScrape
                  // (the scrape step between doubt and the detonation).
  softwareScrape: { guard: (c) => (c.walletOfRecord && !c.awaitingDeployment ? "" : "warning") },
                  // THE SCRAPE STEP: the destination
                  // dialog — "Scrape and abandon your SuccessionWallet" —
                  // shared with the ledger lane. On success the existing
                  // software detonation runs and the visitor returns to the
                  // funnel's start (rpc).
  softwareSend:   { guard: (c) => (c.walletOfRecord && !c.awaitingDeployment ? "" : "warning") },
  // THE SET-STIPEND STEP: the allowance dialog for the wallet's current
  // signer (the same shape as softwareSend).
  softwareStipend: { guard: (c) => (c.walletOfRecord && !c.awaitingDeployment ? "" : "warning") },
  "software-included": { guard: (c) => (c.walletOfRecord ? "" : "warning") },
  // softwareUnlock DELETED: the password prompt
  // is abolished with the retired lock design. Strays to #/softwareUnlock fall through
  // the unknown-hash chain honestly.
  // The lane's deployed station, one route per lane
  // : "deployed goes away", "softwareDeployed and ledgerDeployed").
  // Reached while a deployment package awaits the hosted page's signature
  // (awaitingDeployment), post-deployment via the handoff, or STRAIGHT
  // FROM THE MINE (: the funding/tx stations are
  // dissolved — genesis Next lands here with only the mined schedule, and
  // the handler builds the package on arrival). The lane is the route the
  // visitor arrived on: softwareGenesis hands off to softwareDeployed,
  // ledgerGenesis to ledgerDeployed. No handoff/no package/no schedule ->
  // choice (nothing to celebrate, watch, or build).
  softwareDeployed: { guard: (c) => ((c.awaitingDeployment || c.deployed || c.scheduleMined) ? "" : "choice") },
  // ---- THE LEDGER LANE (ledger-prefixed; the prefix rule, ruled) ----
  ledgerGenesis:  { guard: (c) => (c.rpcGate ? "" : "rpc") },
                  // : the
                  // funding/tx stations are DISSOLVED here as they were in
                  // the software lane — genesis Next lands straight on the
                  // monitor, which builds the package from the mined
                  // schedule. ledgerFunding and ledger-tx are DELETED; the
                  // route map herds their strays through the unknown-hash
                  // chain honestly.
  ledgerUSB:      { guard: () => "" },
                  // : the WebUSB grant/claim station
                  // (formerly ledgerConnect) — rests for anyone who asks;
                  // its page does the probing. Renamed for what it does:
                  // all it does is connect WebUSB.
  ledgerDeployed: { guard: (c) => ((c.awaitingDeployment || c.deployed || c.scheduleMined) ? "" : "choice") },
                  // THE LEDGER LANE'S DEPLOYED STATION
                  // ): ledgerGenesis hands off here — the same guard
                  // shape as softwareDeployed, and the handler is the one
                  // shared body with lane = "ledger".
  ledgerBalance:  { guard: (c) => (c.walletOfRecord ? "" : "warning") },
  ledgerYouSureAboutThat: { guard: (c) => (c.walletOfRecord ? "" : "warning") },
                  // THE DOUBT PAGE, LEDGER LANE$1
                  // ledgerBalance's Disconnect leads here; Yes leads to
                  // ledgerScrape.
  ledgerScrape:   { guard: (c) => (c.walletOfRecord ? "" : "warning") },
                  // THE SCRAPE STEP, LEDGER LANE: same shared dialog as the
                  // software lane; on success the ledger detach runs and the
                  // visitor returns to the funnel (warning).
  ledgerSend:     { guard: (c) => (c.walletOfRecord ? "" : "warning") },
  ledgerStipend:  { guard: (c) => (c.walletOfRecord ? "" : "warning") },
  "ledger-included": { guard: (c) => (c.walletOfRecord ? "" : "warning") },
};

const NAMES = new Set(Object.keys(ROUTES));

// resolveRoute — PURE. Returns { route, refused } where route is where the
// user actually belongs and refused names the demand chain that moved them
// (empty string when the requested hash was honored as-is).
export function resolveRoute(hash, ctx) {
  const wanted = String(hash || "").replace(/^#\/?/, "");
  let route = NAMES.has(wanted) ? wanted : null;
  const refused = [];
  // Unknown hash: not a lie to honor — fall back per the chain. Each
  // candidate is resolved THROUGH THE FULL WALK (its own demands honored),
  // and the first candidate that lands on ITSELF wins — the truthful
  // resting place, not merely a renderable one.
  if (!route) {
    // The wallet-life rung is LANE-STAMPED inside the warning guard itself
    // (a wallet of record never rests at warning — it demands its lane's
    // balance route) AND rides the chain as its third rung: the walk from
    // warning lands there, and as a chain candidate it must REST on its
    // own guard (the loop tests candidates, not where they lead). One
    // resting-truth, two expressions of it, both lane-aware.
    for (const candidate of [...FALLBACK_CHAIN, ctx.laneBalance || "softwareBalance"]) {
      const walked = resolveRoute(hashOf(candidate), ctx);
      if (walked.route === candidate) {
        return { route: walked.route, refused: [...refused, "unknown", ...walked.refused.split(",").filter(Boolean)] };
      }
      refused.push(`${candidate}->${walked.route}`);
    }
    // The chain itself is degenerate (should be impossible: rpc always passes).
    throw new Error("router: fallback chain has no resting route");
  }
  // Walk the demanded chain. A SEEN set is the cycle detector: a route
  // visited twice means the guards ping-pong (a shape bug) — throw loudly,
  // never hang, never resolve into a lie.
  const seen = new Set();
  while (true) {
    if (seen.has(route)) throw new Error(`router: guard cycle detected at "${route}" (a shape bug, never a runtime path)`);
    seen.add(route);
    const demand = ROUTES[route].guard(ctx);
    if (!demand) return { route, refused: refused.join(",") };
    refused.push(`${route}->${demand}`);
    route = demand;
  }
}

// The hash the router speaks: "#/name".
export const hashOf = (route) => `#/${route}`;

// LAST RENDERED ROUTE — the router's own memory of what the screen is.
// navigate's idempotence guard compares THIS, not the hash: when the URL
// and the DOM disagree (hashchange + a guard refusal can produce exactly
// that — the first live stoppage), a hash-equality guard became a
// permanent no-op (the dead button). The truth is the RENDER, not the
// address bar; the URL is corrected to match it at reconcile time.
let lastRendered = "";

export function markRendered(route) {
  lastRendered = route || "";
}

export function navigate(hash) {
  const from = currentRoute();
  const route = String(hash || "").replace(/^#\/?/, "");
  // Already rendered and address agrees: nothing to do. Otherwise GO —
  // even if the hash is already set (the screen may be stale).
  if (location.hash === hash && lastRendered === route) return;
  if (location.hash === hash) {
    // Same hash, stale screen: no hashchange will fire — render directly
    // through the host's listener contract (a synthetic hashchange). The
    // event object must come from the WINDOW's own Event constructor: a
    // node-global Event fails jsdom's brand check (probe-proven).
    obslog("router", "navigate.reconcile", { from, to: hash, lastRendered });
    window.dispatchEvent(new (window.Event || Event)("hashchange"));
    return;
  }
  location.hash = hash;
  obslog("router", "navigate", { from, to: hash });
}

// reconcile — the URL NEVER LIES, in either direction. After a resolve the
// host calls this with the RESOLVED route: if the address bar names another
// route (a guard refusal, a stale deep-link), rewrite it to the truth
// (replaceState: no history spam, no back-button trap). Returns true when
// the URL was corrected.
export function reconcile(resolvedRoute) {
  const want = hashOf(resolvedRoute);
  if (location.hash === want) return false;
  history.replaceState(null, "", location.pathname + location.search + want);
  obslog("router", "reconcile", { from: location.hash, to: want });
  return true;
}

export function currentRoute() {
  const r = String(location.hash || "").replace(/^#\/?/, "");
  return NAMES.has(r) ? r : "";
}

// goBack — cancel's one spelling. history.back when there is a funnel
// behind us (same-origin history longer than one entry); the fallback
// route when a deep-link left nothing behind.
export function goBack(fallbackRoute) {
  if (history.length > 1) history.back();
  else navigate(hashOf(fallbackRoute || "choice"));
}
