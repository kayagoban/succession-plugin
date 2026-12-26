// tail.js — the routing-tail page's live mirror
// : "a window that just tails routing logs, so i can see it while it
// is happening"). Read-only. Steals the storage-poll shape from
// probe_panel's live bar (chrome.storage.onChanged fires in every
// context; no SW involvement). FILTER: only routing-meaningful lines —
// navigate / reconcile / setup.route / screen.* / disconnect / auth —
// everything else (device calls, rpc doors) stays out of the view.
const ROUTING = /disconnect|\[setup\.route\]|\[router\.navigate\]|\[router\.reconcile\]|\[screen\.|\[auth\]|\[connect-auth\]|\[confirm-window\]/;
const out = () => document.getElementById("out");

function classify(line) {
  if (/reconcile/.test(line)) return "rec";
  if (/navigate/.test(line)) return "nav";
  if (/screen\./.test(line)) return "scr";
  if (/disconnect|auth/.test(line)) return "auth";
  return "";
}

function esc(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }

// Render an array of raw log lines, unescaping the logged JSON the way a
// reader would (quotes kept readable). Newest at the BOTTOM, autoscroll.
function render(lines) {
  const o = out();
  o.innerHTML = lines.map((l) => {
    const cls = classify(l);
    const pretty = l.replace(/\\"/g, '"').replace(/\\n/g, " ⏎ ");
    return `<span class="${cls}">${esc(pretty)}</span>`;
  }).join("\n");
  window.scrollTo(0, document.body.scrollHeight);
}

let lastLen = -1;
async function pull(initial) {
  const { swlog } = await chrome.storage.local.get("swlog");
  const lines = Array.isArray(swlog) ? swlog.filter((l) => ROUTING.test(l)) : [];
  if (initial || lines.length !== lastLen) {
    lastLen = lines.length;
    render(lines.slice(-200));
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.swlog) pull(false);
});

pull(true);
