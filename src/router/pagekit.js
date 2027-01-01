// pagekit.js — the reference router's UI primitives, extracted (milestone,
// the route-table refactor). pair.js PROMOTED (the product doc) means its
// private patterns become shared machinery: any page that adopts the
// the flat single-page pattern speaks THESE helpers instead of re-hand-rolling them.
//
// Two primitives, both stolen verbatim from pair.js's own body (steal from
// yourself first — the shapes are already incident-proven):
//
//  setPageState(elId, cls, text, spinning) — named states (the
//  face-lift's idea): busy spinner / ok / err, rendered into one state
//  element. A page owns ONE state element and speaks in named states;
//  ad-hoc innerHTML messaging is the smell this replaces.
//
//  bootDerive(source, fn) — the boot-derivation pattern: wrap the page's
//  load-time async IIFE so every boot logs its passage and every boot
//  error is witnessed (the pair.js load block's shape, with obs.js's
//  error trap folded in). The function receives nothing and returns
//  nothing; the page's own closure supplies the DOM.
//
// Deliberately NOT here: routing, guards, route tables (milestone's job) —
// pagekit is the floor the router stands on, not the router.

import { obslog, installErrorTrap } from "../core/obs.js";

export { obslog, installErrorTrap };

// THE WIZARD ARROWS: one
// shared vocabulary for the funnel's back/next furniture. Every station's
// buttons speak the same glyphs, so direction is READ, not guessed:
//  ◀ back — the wizard's back edge (where the user came from)
//  ▶ next — the forward act (the page's own advance)
// wizButtons renders the pair into an existing container and wires them;
// either button may be omitted (null) — the lone arrow centers itself.
// Styles are inline (these pages carry no stylesheet dependency).
export function wizButtons({ onBack = null, onNext = null, backLabel = "Back", nextLabel = "Next" } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "btns";
  wrap.style.cssText = "display:flex;gap:8px;margin-top:12px;width:100%;flex:1;";
  const mk = (id, label, color, flex) => {
    const b = document.createElement("button");
    b.id = id;
    b.style.cssText = `background:${color};flex:${flex};padding:11px 16px;border-radius:6px;border:none;font-size:17px;cursor:pointer;`;
    b.innerHTML = label;
    return b;
  };
  if (onBack) {
    const back = mk("wizBack", `&#9664; ${backLabel}`, "#333333", 1);
    back.onclick = onBack;
    wrap.appendChild(back);
  }
  if (onNext) {
    const next = mk("wizNext", `${nextLabel} &#9654;`, "#6d4aff", 1);
    next.onclick = onNext;
    wrap.appendChild(next);
  }
  return wrap;
}

export function setPageState(elId, cls, text, spinning = false) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.className = "state " + cls;
  el.innerHTML = (spinning ? '<span class="spin"></span>' : "") + text;
}

export function bootDerive(source, fn) {
  installErrorTrap(source);
  return (async () => {
    await obslog(source, "load", { href: location.href });
    try {
      await fn();
    } catch (e) {
      await obslog(source, "load.err", String(e?.message || e));
      throw e; // the error trap has witnessed it; rethrow for the console
    }
  })();
}
