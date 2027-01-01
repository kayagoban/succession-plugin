// Test-only re-pointings for the node:test bundle. NOT build inputs — the
// production build (build.mjs) never touches these files. Each stub mirrors
// the import shape its real counterpart exposes (the esbuild alias swap is
// one-for-one, so the bundled module graph keeps one instance per file —
// the property the hand-rolled loader could not guarantee, probe-proven
// : two instances read two switches).
export const signPending = async () => "0x0";
export const signMessagePending = async () => "0x0";
export const serialSignPersonal = async () => ({ blob: {}, encoded: "0x" });
export const underfundCheck = async () => ({ underfunded: false });
export const deployWalletPending = async (opts) => ({ hash: "0x" + "ab".repeat(32), receipt: { status: 1, blockNumber: 123 }, wallet: "0x" + "cd".repeat(20) });
// MESSAGE_LANE_ROOT: the balance page's message-signer rows derive
// from this lane; the stub mirrors the real library's surface so the test
// bundle compiles against the same import set.
export const MESSAGE_LANE_ROOT = "m/44'/60'/23571113'/0/";
// mineSchedule: stub returns a fixed artifact shape (screens tests pin the
// genesisPending screen's seam, not the chain folding — that lives in the
// hoard and is pinned by smoke_serial/smoke_ledger).
export const mineSchedule = async (_provider, _oracle, _mnemonic, opts = {}) => {
  // Emit the progress phases the real mineSchedule emits, so the screens
  // net can pin bar/percent behaviour from the stub.
  opts.onProgress?.({ phase: "derive", done: 6, total: 12, ms: 0 });
  opts.onProgress?.({ phase: "fold", done: 6, total: 12, ms: 1 });
  opts.onProgress?.({ phase: "fold", done: 12, total: 12, ms: 2 });
  return {
    version: 1, lane: "m/44'/60'/23571113'/0/", root: "0x" + "11".repeat(32),
    width: 12, peaks: [], addresses: Array(12).fill("0x00"), paths: [],
    durationMs: 1, ...(opts.stubOverride || {}),
  };
};
// The stub's constants mirror the release configuration (RELEASE_CONFIG in
// the real library) byte-for-byte — declared here literally so the stub
// stays dependency-free. If the release config changes, this changes WITH
// it in the same commit (the suites pin both sides).
export const RELEASE_CONFIG = Object.freeze({
  chain: "sepolia",
  BLOCK_SECONDS: 12,
  VALIDITY_WINDOW_BLOCKS: 4,
  MAX_HEIGHT_AHEAD_BLOCKS: 50400,
  STIPEND_WEI: 30000000000000000n, // 0.03 ETH
});
export const STIPEND_WEI = RELEASE_CONFIG.STIPEND_WEI;
export const VALIDITY_WINDOW_BLOCKS = RELEASE_CONFIG.VALIDITY_WINDOW_BLOCKS;
export const MAX_HEIGHT_AHEAD_BLOCKS = RELEASE_CONFIG.MAX_HEIGHT_AHEAD_BLOCKS;
export const deriveScheduleAddressesChunked = async () => [];
// THE XPUB SEAM (added when screens switched to the one-caller mine): the
// real mineFromXpub folds from a device-exported stem; the stub mirrors its
// shape and artifact, and xpubForLane's forge. stubOverride passthrough
// matches mineSchedule so the screens net can pin xpri%-shaped seams too.
export const mineFromXpub = async (_provider, _oracle, _xpub, opts = {}) => {
  opts.onProgress?.({ phase: "provengate", done: 3, total: 12, ms: 0 });
  opts.onProgress?.({ phase: "derive", done: 6, total: 12, ms: 0 });
  opts.onProgress?.({ phase: "fold", done: 12, total: 12, ms: 2 });
  return {
    version: 1, lane: "m/44'/60'/23571113'/0/", root: "0x" + "11".repeat(32),
    width: 12, peaks: [], addresses: Array(12).fill("0x00"), paths: [],
    durationMs: 1, ...(opts.stubOverride || {}),
  };
};
export const xpubForLane = (_mnemonic, _laneRoot) => "xpub" + "1".repeat(20);

// THE HEAL'S IMPORTS (first-rig lesson): popup.js's sign path now
// upgrades bare-triple artifacts to lean; the teststub mirrors the exports
// the real library provides. The stub makeLeanArtifact stamps kind only —
// geometry assertions live in the real lib's own nets.
export const makeLeanArtifact = ({ lane, stemXpub, width, root, scheduleOrigin, validityWindow }) => ({
  version: 1, kind: "lean", lane: lane ?? "m/test", stemXpub, width: Number(width),
  root: String(root), scheduleOrigin: scheduleOrigin ?? null, validityWindow: validityWindow ?? null,
});

// THE FOLD SEAM: the plugin consumes the library's fold
// coordinator/fold-range through the barrel; the stub mirrors those names so
// the screens net compiles (the tests that need real folding run against the
// library, not this bundle).
export const foldCoordinator = async () => ({ root: "0x" + "11".repeat(32), width: 12, partSize: 4, partRoots: [] });
export const foldCoordinatorSMP = foldCoordinator;
export const foldRange = async () => ({ startIdx: 0, endIdx: 4, partSize: 4, leafCount: 4, root: "0x" + "00".repeat(32) });
export const parallelProof = async () => ({ leafIndex: 0, siblings: [] });
export const nodeWorkerSpawner = () => async () => ({ postMessage() {}, terminate() {} });
export const merkleLeafHash = (a) => "0x" + "00".repeat(32);
export const merkleNodeHash = (a, b) => "0x" + "00".repeat(32);
export const merkle_buildPart = () => ({ partIndex: 0, partSize: 4, node: [], root: "0x" + "00".repeat(32) });
export const merkle_buildSlice = () => ({ parts: new Map(), root: null });
export const merkle_pathInSlice = () => ({ leafIndex: 0, siblings: [] });
export const merkle_partSizeFor = () => 4;
export const merkle_partRanges = () => [];

// THE WALLET TREE SEAM (balance page's message-signer rows + screens' wallet
// tree build): the stub mirrors the library's names so the bundle compiles.
export const windowStartJS = (scheduleOrigin, validityWindow, i) =>
  Number(scheduleOrigin) + Number(i) * Number(validityWindow);
export const walletStemXpub = (_mnemonic, _blockOrigin) => "xpub" + "2".repeat(20);
export const walletFoldSMP = async () => ({ root: "0x" + "22".repeat(32), width: 4, partSize: 2, partRoots: [] });
export const walletFirstKey = (_stemXpub) => "0x" + "aa".repeat(20);
export const makeLeanArtifactFast = (a) => ({ version: 1, kind: "lean", ...a });
