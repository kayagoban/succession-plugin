const q = new URLSearchParams(location.search);
document.getElementById("hash").textContent = q.get("hash") || "(unknown hash)";
const count = document.getElementById("count");
const setMins = (m) => count.textContent = `${m} minute${m === 1 ? "" : "s"}`;
setMins(Number(q.get("mins") || 0));
// Coronation truth in the copy (unification ruling, Dec 16): the popup speaks
// events, not receipts. The background's point query ran before opening;
// this line only reflects it honestly.
const witness = document.getElementById("witness");
if (q.get("rotated") === "1" || q.get("crowned") === "1") {
  witness.textContent = "Chain truth: this tx DID carry SignerIsChanged — the signer has passed; the clearing tx below is unnecessary and will do nothing.";
  witness.style.color = "#a5d6a7";
} else {
  witness.textContent = "Chain truth: no SignerIsChanged carried by this transaction — the signer has NOT passed.";
  witness.style.color = "#ff8a80";
}
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.kind === "tx-stuck-update") setMins(msg.mins);
});
document.getElementById("clear").addEventListener("click", async (e) => {
  const btn = e.target;
  btn.disabled = true; btn.textContent = "Re-signing and replacing…";
  try {
    const res = await chrome.runtime.sendMessage({ kind: "succession_clear_stuck_tx" });
    btn.textContent = res?.ok ? "Replacement submitted ✓" : "FAILED: " + (res?.err || "?");
    if (res?.ok) setTimeout(() => window.close(), 2500);
  } catch (err) { btn.textContent = "FAILED: " + (err.message || err); }
});
