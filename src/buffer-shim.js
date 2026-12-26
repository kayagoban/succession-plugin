// esbuild inject: provide Node's Buffer global to the bundle (some deps in
// the Ledger/ethers graph assume it exists; MV3 workers don't have it).
import { Buffer } from "buffer";
globalThis.Buffer = globalThis.Buffer ?? Buffer;
