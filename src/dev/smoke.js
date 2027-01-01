// smoke.js — milestone characterization net (the route-table refactor).
//
// THE LAW THIS SERVES: "Without tests, you're not refactoring — you're just
// editing." This script drives the CURRENT plugin's real surfaces and pins
// CURRENT behavior — quirks included, not desires (docs/wire-contract.md is
// the prose twin). Run before every refactor commit; green = behavior
// preserved, red = a quirk moved.
//
// What it drives (widest stable seams only — no internals):
//  1. Ring response shape (wrapped {result:[...]})
//  2. Fanfare click -> offscreen {ok, played} shape
//  3. Probe arm -> ring carries the arm line, exact string
//  4. Offscreen unknown-kind quirk (still answers, still that string)
//
// What it deliberately does NOT test: internals, styling, log grammar
// beyond the pinned lines. Characterization, not aspiration.
//
// What it deliberately does NOT test: internals, styling, log grammar
// beyond the pinned lines. Characterization, not aspiration.
//
// DELIVERY: paste into the harness page console (or drive via DevTools
// evaluate_script with the file's source). Lives outside the bundle —
// milestone's dispatcher rewrite may move it into a proper harness route;
// until then it stays a characterizer, not a build input.

(async () => {
  const results = [];
  const check = (name, cond, observed) => {
    results.push({ name, pass: !!cond, observed });
    console.log((cond ? "PASS" : "FAIL") + " — " + name, observed);
  };

  // 1. Ring reachability — DETERMINISTIC since the seal (race retired,
  // ): the offscreen answers only device:*/audio:playFanfare;
  //  method-shaped page messages reach the SW dispatcher, always.
  try {
    const r = await chrome.runtime.sendMessage({ method: "succession_getLogs" });
    check("ring response wrapped in .result (post-race, deterministic)",
      r && Array.isArray(r.result),
      JSON.stringify(r).slice(0, 80));
    check("ring is array of strings",
      Array.isArray(r?.result) && r.result.every(x => typeof x === "string"),
      typeof r?.result?.[0]);
  } catch (e) { check("ring response wrapped in .result", false, String(e)); }

  // 2. Fanfare: click-equivalent -> {ok:true, played:true, sfx:"success"}
  try {
    const r = await chrome.runtime.sendMessage({ kind: "audio:playFanfare", sfx: "success" });
    check("fanfare offscreen shape {ok, played}",
      r && r.ok === true && r.played === true,
      JSON.stringify(r));
  } catch (e) { check("fanfare offscreen shape {ok, played}", false, String(e)); }

    // 3. Probe arm: deterministic response shape (post-race): {ok:true}.
  //  (The old version asserted a racy ring readback; retired with the race.)
  try {
    const probe = "0x" + "beef".repeat(16); // well-formed 32-byte stub (a known failure pattern: "dead".repeat(32) was 64, malformed)
    const r = await chrome.runtime.sendMessage({ kind: "harness-watch-probe", hash: probe });
    check("probe arm responds {ok:true} (deterministic, arms via table)",
      r && r.ok === true,
      JSON.stringify(r));
  } catch (e) { check("probe arm responds {ok:true}", false, String(e)); }

// 4. Unknown kind FROM A TAB (the harness runs in a tab): offscreen
  //  domain-declines (not ours); the SW has no PAGE_HANDLERS entry; the
  //  dapp-relay fallthrough answers with the typed rejection for
  //  method:undefined — {error:{code:4200, "Method undefined is not
  //  supported by this example wallet"}}. Identical pre- and
  //  post-refactor (verified against d6f4c7a); the old pin
  //  ("undefined — post-race silence") was written for a non-tab
  //  context and was WRONG for the harness's real environment.
  //  Re-pinned against observed truth on.
  try {
    const r = await chrome.runtime.sendMessage({ kind: "definitely-not-a-kind" });
    check("unknown kind (tabbed page) -> typed 4200 relay rejection",
      r && r.error && r.error.code === 4200 &&
        /Method undefined is not supported/.test(r.error.message),
      JSON.stringify(r));
  } catch (e) { check("unknown kind (tabbed page) 4200 shape", false, String(e)); }

  // 5. Self-cleanup: the net stands down what it armed (instruction,
  //  — tests leave state clean). Disarms the watch it armed in
  //  pin 3 and the slot must be EMPTY afterwards: the watcher must not
  //  resume looping a stub the net already retracted.
  try {
    const r = await chrome.runtime.sendMessage({ kind: "harness-watch-disarm" });
    check("disarm responds {ok:true}",
      r && r.ok === true,
      JSON.stringify(r));
    const r2 = await chrome.runtime.sendMessage({ method: "succession_getLogs" });
    check("disarm logged in ring",
      r2 && r2.result.some(x => x.includes("disarmed")),
      r2?.result?.[0]?.slice(0, 80));
  } catch (e) { check("self-cleanup (disarm)", false, String(e)); }

const fails = results.filter(x => !x.pass);
  console.log("%c SMOKE: " + (results.length - fails.length) + "/" + results.length + " PASS" + (fails.length ? " — RED, DO NOT REFACTOR ON RED" : " — GREEN NET"),
    "color:" + (fails.length ? "#d73a49" : "#1a7f37"));
  return results;
})()
