// config.js — the extracted constants (the route-table refactor milestone).
//
// THE RULE: every tunable and every storage key lives HERE, nowhere else.
// Before this file each was an inline literal — the TEST fuse was an
// inline "45 * 1000" with a comment pleading "restore before promotion,"
// meaning the promotion gate was enforced by MEMORY. Now the gate is a
// named constant a checklist can point at.
//
// Extraction was mechanical (behavior-preserving): each value below is
// the byte-identical literal it replaces, with its former address noted.
// Changed values are their OWN commit, their own hat.

// ---- tx-watch (formerly background.js:476-530, inline) ----
export const ALARMS = {
  TX_WATCH: "tx-watch",
  UNDERFUNDED: "underfunded-check",
  CROWN: "crown-listener", // formerly crown-listener.js:40
};

// THE STAGING FUSE
// Staging (sepolia)"). The localnet 45s term is dead with TEST_MODE; Sepolia
// staging gets the patient 300s production fuse. One value, no switch point.
export const WATCH_AFTER_MS = 300 * 1000; // Sepolia staging: patience

export const WATCH_REARM_MS = 30 * 1000;      // unmined re-check cadence (formerly:530)
export const UNDERFUNDED_PERIOD_MIN = 30;     // formerly:660
export const CROWN_POLL_PERIOD_MIN = 0.5;     // formerly crown-listener.js:41

// ---- window geometry (formerly background.js:172/225,:557) ----
export const GEOM = {
  CONFIRM: { width: 380, height: 460 },  // was inline at both confirm sites
  TX_STUCK: { width: 420, height: 300 },  // was inline at openTxStuckWindow
  NOTIFY: { width: 360, height: 300 },   // the dapp-initiated auth/notification window
};

// THE ANCHORED PLACEMENT$1
// notification and tx windows align to the RIGHT edge of the screen, a
// little down from the top. SW-only utility (screen coords do not exist in
// a page context); async because it reads chrome.system.display, which
// needs the "system.display" permission-less fallback: on any failure the
// fallback is {left: undefined} — Chrome centers the window, the old
// behavior, never a crash.
export async function anchoredRight(width, inset = 24, topInset = 40) {
  try {
    const disp = await chrome.system?.display?.getInfo?.();
    const d = disp?.find?.((x) => x.isPrimary) || disp?.[0];
    if (!d) return {};
    const w = d.workArea?.width ?? d.bounds?.width ?? 0;
    return { left: Math.max(0, w - width - inset), top: (d.workArea?.top ?? d.bounds?.top ?? 0) + topInset };
  } catch {
    return {}; // no display info: let Chrome center (the prior behavior)
  }
}

// ---- session storage keys (registry; literals banned at call sites) ----
// Every chrome.storage.session touch must spell its key from here.
// (Former addresses: background.js:170/215/240/249/507/511/517/580/581/624/774,
//  crown-listener.js STATE_KEYS.)
export const SK = {
  PENDING_CONFIRM: "pendingConfirm",   // legacy fallback, half-alive — milestone retire question
  CONNECT_WAITERS: "connectWaiters",   // fix-C epoch marker: connect-auth era (future use)
  SOFTWARE_UNLOCKED: "softwareUnlocked", // the shared unlock truth  — session-scope
  SOFTWARE_MNEMONIC: "softwareMnemonic", // the shared unlock's key material
  WATCHED_PAYLOAD: "watchedPayload",
  WATCHING_TX: "watchingTx",
  WATCHING_SINCE: "watchingSince",
  CROWN_CURSOR: "crownCursor",
  SUPERSEDED_LATCH: "supersededLatch", // failure SFX one-shot per stuck tx
                                       //  noise only when the chain speaks — see background.js)
  PENDING_INTENTS: "pendingIntents",   // abandoned signing requests (feature 1): the
                                       // confirm window died without a decision (timeout, closed
                                       // window, unlock refusal). Session array, capped; the
                                       // pending list replays them through confirmWithUser.
};
