// Inpage provider — runs in the page's MAIN world, the only context a dapp
// can see. Exposes window.ethereum (EIP-1193) and announces via EIP-6963.
// Contains no keys, no chrome APIs, no contract logic: every request is
// relayed to the background service worker through the content-script
// bridge (WDK starter pattern). Event surface: MetaMask's SafeEventEmitter,
// the emitter MetaMask's own inpage provider ships in production.

import SafeEventEmitter from "@metamask/safe-event-emitter";

(() => {
  if (window.__successionInjected) return;
  window.__successionInjected = true;

  const CONTENT_EVENT = "succession-provider-request";

  let nextReqId = 1;
  const pending = new Map();

  window.addEventListener("succession-provider-response", (ev) => {
    const { id, result, error } = ev.detail || {};
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (error) p.reject(Object.assign(new Error(error.message || "error"), error));
    else p.resolve(result);
  });

  const rawRequest = async ({ method, params }) => {
    const id = nextReqId++;
    const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    window.dispatchEvent(new CustomEvent(CONTENT_EVENT, { detail: { id, method, params: params || [] } }));
    // Background may take arbitrarily long (device consult); no timeout.
    return p;
  };

  // EIP-1193 provider: request + the standard event names. SafeEventEmitter
  // supplies on/removeListener/emit with the payload shape dapps expect
  // ({ isMetaMask-style wrapper is NOT implied; spec events carry the
  // listener call with (payload) where payload.method names the event).
  const emitter = new SafeEventEmitter();
  const request = async ({ method, params }) => {
    const result = await rawRequest({ method, params });

    // Connect lifecycle (EIP-1193): once a dapp obtains accounts, emit the
    // sequence every framework listens for. Idempotent per page session.
    if ((method === "eth_requestAccounts" || method === "eth_accounts") && result?.length) {
      const chainId = await rawRequest({ method: "eth_chainId" });
      if (!emitter._connected) {
        emitter.emit("connect", { chainId });
        emitter._connected = true;
      }
      emitter.emit("chainChanged", chainId);
      emitter.emit("accountsChanged", result);
    }
    return result;
  };

  const provider = Object.assign(emitter, {
    isSuccessionWallet: true,
    request,
  });

  // Legacy discovery: EIP-1193 window.ethereum. Configurable:false so a
  // misbehaving dapp cannot delete us; we accept losing the race to other
  // wallets — modern dapps find us via 6963 anyway.
  try {
    Object.defineProperty(window, "ethereum", { value: provider, writable: false, configurable: false });
  } catch {}

  // EIP-6963 announcement — how modern wallet-picker dapps find us.
  // Icon: the rotating crown, inlined as a data URI (dapps render picker
  // tiles straight from this field; no network fetch ever needed).
  const ICON_URI = "data:image/svg+xml," + encodeURIComponent(
'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="#6d4aff"/><g fill="#ffffff"><rect x="30" y="82" width="68" height="12" rx="4"/><path d="M30 82 L26 44 L44 62 L64 34 L84 62 L102 44 L98 82 Z"/></g><circle cx="64" cy="36" r="9" fill="#ffd75e"/></svg>');
  const info = {
    uuid: "9c1f9bb0-9e10-4d1a-8f56-succession01".slice(0, 36) || crypto.randomUUID(),
    name: "Succession Wallet (example)",
    icon: ICON_URI,
    rdns: "io.pqsidecar.succession",
  };
  // uuid must be a real UUID; slice above mangles it — generate honestly.
  info.uuid = crypto.randomUUID();
  window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info, provider } }));

  // Second half of EIP-6963: dapps attach their listener after we load, so
  // the proactive announce above is missed; every wallet must also re-announce
  // in response to eip6963:requestProvider (spec: listen for the request).
  window.addEventListener("eip6963:requestProvider", () => {
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info, provider } }));
  });

  // Unprompted chain signal (EIP-1193): until asked, dapps assume their
  // default chain. Speak ours once the page settles, so the active chain
  // is correct even before connect.
  window.addEventListener("load", async () => {
    try { emitter.emit("chainChanged", await rawRequest({ method: "eth_chainId" })); }
    catch {}
  });

  console.log("[succession] provider injected");
})();
