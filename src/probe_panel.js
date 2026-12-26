// probe_panel.js — dev page; drives the SW probe rig (T3/T4).
// Steals its shape from harness.js / popup-tab.js: a page bundle that
// talks to the SW via chrome.runtime.sendMessage kind-routed rooms.

const out = () => document.getElementById("out");
const say = (line) => {
  const o = out();
  o.textContent = line + "\n" + o.textContent;
};

async function callSW(msg) {
  try {
    const r = await chrome.runtime.sendMessage({ kind: "probe", ...msg });
    if (r?.error) say("ERR: " + (r.error.message || JSON.stringify(r.error)));
    else say(JSON.stringify(r?.result ?? r));
  } catch (e) {
    say("SEND FAIL: " + (e?.message || String(e)));
  }
}

document.getElementById("arm").onclick = () => callSW({ op: "arm" });
document.getElementById("disarm").onclick = () => callSW({ op: "disarm" });
document.getElementById("status").onclick = () => callSW({ op: "status" });
document.getElementById("quantum").onclick = () =>
  callSW({ op: "quantum", ms: parseInt(document.getElementById("ms").value, 10) || 15000 });

// T5 dress rehearsal: alarm-as-resurrector (SW must be reloaded mid-fold!)
document.getElementById("fxStart").onclick = () => callSW({ op: "fixtureStart" });
document.getElementById("fxStatus").onclick = () => callSW({ op: "fixtureStatus" });
document.getElementById("fxStep").onclick = () => callSW({ op: "fixtureStep" });
document.getElementById("fxReset").onclick = () => callSW({ op: "fixtureReset" });
document.getElementById("ledgerAttach").onclick = () => callSW({ op: "ledgerAttach" });
// Steal from the house pairing route (background.js:pairAndConnect): open
// pair.html as a real TAB — it runs the gesture-gated TransportWebUSB
// request (the chooser) AND verifies the grant, then reports. The panel
// never calls requestDevice itself: extension-page context, no gesture
// guarantee, and the popup-window chooser trap (chromium 40233645) applies.
document.getElementById("ledgerPair").onclick = () => callSW({ op: "ledgerPair" });

// The log tail is the receipt surface — read the log mirror directly.
document.getElementById("refresh").onclick = async () => {
  const { swlog } = await chrome.storage.local.get("swlog");
  const lines = Array.isArray(swlog) ? swlog.slice(-12) : [];
  say(lines.join("\n"));
};

// ---- LIVE BAR: a persistent count on the page
// ---- POLL (chrome.storage.onChanged) — fires in EVERY context whenever
// local storage changes, no SW involvement needed. Shows tick count,
// minutes-since-arm, and last-gap live, so the never has to
// keep track by hand.
const fmtMin = (ms) => (ms / 60000).toFixed(1) + " min";
async function paintLiveBar() {
  const st = await chrome.storage.local.get(["probeChainState"]);
  const s = st.probeChainState;
  const bar = document.getElementById("livebar");
  if (!bar) return;
  if (!s || !s.armedAt) { bar.textContent = "live: not armed"; return; }
  const mins = fmtMin(Date.now() - s.armedAt);
  const gap = s.lastGap ? Math.round(s.lastGap / 1000) + "s" : "—";
  bar.textContent = `live: ${s.n} ticks · running ${mins} · last gap ${gap}`
    + (s.errStreak ? ` · ERRORS ${s.errStreak}` : "");
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.probeChainState) paintLiveBar();
});
paintLiveBar();
setInterval(paintLiveBar, 5000); // also refresh the elapsed clock (storage only changes on ticks)

say("panel ready — arm the chain, leave the browser alone, watch ticks accrue.");
