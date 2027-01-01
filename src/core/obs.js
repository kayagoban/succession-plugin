// obs.js — shared persistent log mirror.
//
// One sink: chrome.storage.local["swlog"]. Every extension context (popup,
// pair page, confirm window, worker) appends tagged lines; the buffer
// survives window death and browser restarts and is readable from the
// profile disk — the diagnosis channel for surfaces that die mid-flight
// (MV3 popups are destroyed on focus-loss; lessons of).
//
// Not wired into production behavior anywhere: pure observability. The
// 800-line cap bounds storage growth.

const LOG_KEY = "swlog";
const LOG_CAP = 2000;

// SERIALIZED APPEND (— the sparse-log lesson): read-modify-write of
// the same array from two contexts (confirm window stage + worker slog in
// the same tick) loses lines — the last set wins. One in-context promise
// chain serializes this context's appends; cross-context loss is bounded
// by the retry below (re-read and re-push if the count went down).
let chain = Promise.resolve();
let seq = 0;

// ONE SERIALIZED APPEND per context (the single-writer law):
// every writer in a context — obslog and the SW's slog — pushes through
// this same chain, so get->push->set never interleaves and no line is lost.
// appendLine(raw) is the primitive; obslog formats then calls it.
export function appendLine(line) {
  chain = chain.then(async () => {
    try {
      const { [LOG_KEY]: swlog } = await chrome.storage.local.get([LOG_KEY]);
      const arr = Array.isArray(swlog) ? swlog : [];
      arr.push(line);
      if (arr.length > LOG_CAP) arr.splice(0, arr.length - LOG_CAP);
      await chrome.storage.local.set({ [LOG_KEY]: arr });
    } catch (e) { /* storage unavailable; nothing else to do */ }
  });
  return chain;
}

export async function obslog(source, tag, detail) {
  const line = new Date().toISOString().slice(11, 23) + " [" + source + "." + tag + "] " +
    (detail === undefined ? "" : (typeof detail === "object" ? JSON.stringify(detail) : String(detail)));
  seq = (seq + 1) % 100000;
  const p = appendLine(line).then(() => { try { console.log(line); } catch {} });
  return p;
}

// Route 4 (numbering): uncaught errors and unhandled rejections
// never die with the window. Install once per context.
export function installErrorTrap(source) {
  window.addEventListener("error", (ev) =>
    obslog(source, "onerror", { msg: ev.message, src: ev.filename?.split("/").pop(), line: ev.lineno, stack: ev.error?.stack?.slice(0, 600) }));
  window.addEventListener("unhandledrejection", (ev) =>
    obslog(source, "unhandledRejection", { msg: String(ev.reason?.message || ev.reason), stack: ev.reason?.stack?.slice(0, 600) }));
}

// ============================================================================
// THE DOOR LOG (: the boundary rule).
// ============================================================================
// We own our functions; we do not own chrome.*, ethers, Ledger, or the dapp.
// Every time our code LEAVES its own ownership it crosses a DOOR — a small,
// FINITE list of choke points (deviceCall, the message rooms, the RPC
// provider, the pair request). A door is logged as a PAIR: the request line
// and the answer line, sharing an id, so the GAP between them is visible
// (the 1ms-answer-vs-470ms-answer asymmetry was the whole diagnosis of the
// sign failure). We do NOT intercept foreign libraries — we wrap
// our own door functions, so a new room/op is DEPLOYED with its record.
//
// door(name, fn) -> a wrapped fn that emits:
//  [door:NAME] in { id, args }
//  [door:NAME] out { id, ok:true, out } or [door:NAME] ERR { id, ok:false, err }
//
// `quiet` = true: skip the in/out lines (polls would flood the 2000-line
// ring and erase the story). Quiet doors emit only their errors.
// The log is written via the SAME sink (obslog) — single-writer discipline
// (context "door") — never console.
let doorSeq = 0;
const DOOR_PREVIEW = 400; // chars of a JSON argument/return kept in a line

function brief(v) {
  let s;
  try { s = typeof v === "string" ? v : JSON.stringify(v); } catch { s = String(v); }
  if (s === undefined) s = String(v);
  return s.length > DOOR_PREVIEW ? s.slice(0, DOOR_PREVIEW) + "…" : s;
}

export function door(name, fn, opts = {}) {
  const quiet = !!opts.quiet;
  const source = opts.source ?? "door";
  return async function doorCall(...args) {
    const id = ++doorSeq;
    if (!quiet) obslog(source, name + ".in", { id, args: brief(args) });
    try {
      const out = await fn.apply(this, args);
      if (!quiet) obslog(source, name + ".out", { id, ok: true, out: brief(out) });
      return out;
    } catch (e) {
      obslog(source, name + ".err", { id, ok: false, err: brief(e?.message || String(e)) });
      throw e;
    }
  };
}

// roomDoor — the message-room door: a PAGE_HANDLERS room's contract is
// (msg, sender, sendResponse) => true|false. The handler's RETURN value is
// only the async flag (true) — the real ANSWER is what it hands to
// sendResponse. So this wrapper logs the answer payload on the out line
// and the request on the in line, same id. A handler that never answers
// (fire-and-forget: returns false) gets its out line when it returns.
export function roomDoor(kind, handler, opts = {}) {
  const quiet = !!opts.quiet;
  const name = "room:" + kind;
  return function roomCall(msg, sender, sendResponse) {
    const id = ++doorSeq;
    if (!quiet) obslog("door", name + ".in", { id, args: brief(msg) });
    let answered = false;
    const answer = (payload) => {
      answered = true;
      if (!quiet) obslog("door", name + ".out", { id, ok: true, out: brief(payload) });
      sendResponse(payload);
    };
    try {
      const ret = handler(msg, sender, answer);
      // `true` = the async contract: the answer arrives later via the
      // wrapped sendResponse (answered there). `false`/undefined = the
      // handler is done and will not answer — close the pair now.
      if (!answered && ret !== true && !quiet) obslog("door", name + ".out", { id, ok: true, out: "(no response)" });
      return ret;
    } catch (e) {
      obslog("door", name + ".err", { id, ok: false, err: brief(e?.message || String(e)) });
      throw e;
    }
  };
}


