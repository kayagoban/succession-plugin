// Content script — the bridge. Isolated world: relays provider requests
// inpage <-> background, and injects inpage.js into the page MAIN world.
(() => {
  // Inject the provider into the page's own JS context (web-accessible).
  const s = document.createElement("script");
  s.src = chrome.runtime.getURL("inpage.js");
  s.async = false;
  (document.head || document.documentElement).appendChild(s);

  window.addEventListener("succession-provider-request", (ev) => {
    const { id, method, params } = ev.detail || {};
    chrome.runtime.sendMessage({ kind: "eip1193", id, method, params }, (res) => {
      const err = chrome.runtime.lastError;
      window.dispatchEvent(new CustomEvent("succession-provider-response", {
        detail: err ? { id, error: { code: -32603, message: err.message || "worker unreachable" } }
          : res && res.error ? { id, error: res.error }
          : { id, result: res ? res.result : null },
      }));
    });
  });
  // Log mirror: page console gains the service worker's voice.
  setInterval(() => {
    chrome.runtime.sendMessage({ kind: "eip1193", method: "succession_getLogs", params: [] }, (res) => {
      if (chrome.runtime.lastError || !res || !res.result) return;
      for (const line of res.result) console.log("%c[sw-mirror]%c " + line, "color:#6d4aff", "color:inherit");
    });
  }, 1500);
})();
