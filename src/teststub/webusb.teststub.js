// Test-only re-pointings for the node:test bundle. NOT build inputs — the
// production build (build.mjs) never touches these files. Each stub mirrors
// the import shape its real counterpart exposes (the esbuild alias swap is
// one-for-one, so the bundled module graph keeps one instance per file —
// the property the hand-rolled loader could not guarantee, probe-proven
// : two instances read two switches).
export default { create: async () => ({ close: async () => {} }), request: async () => ({ close: async () => {} }) };
