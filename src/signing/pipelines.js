// pipelines.js — the plugin's signing pipelines: deploy (the wallet
// funder, scrape, serial message, transact. The plugin's own orchestration; the
// protocol core lives in succession-library-js.
// (Relocated out of succession_library.js,.)

import { ethers } from "ethers";
import {
  underfundCheck, estimateGasLimit, ceilingCheck, CEILING_REFUSAL,
  walletProofAt, walletEntryAddress,
} from "succession-library-js";
import { makeProvider, fmtEth } from "../core/util.js";
import { IFACE, REGISTRY_IFACE } from "../core/abi.js";
import { readKingdom, signerPath } from "../core/chain.js";

export async function deployWalletPending(opts, cfg, log, DEVICE) {
  const provider = makeProvider(cfg);
  const registry = cfg.REGISTRY;
  if (!registry) throw new Error("deployWalletPending: cfg.REGISTRY required");

  // -- Stage 1: the wallet funder names the account (it PAYS; cross-check
  //    path). The standard Ethereum HDPath — the ordinary account, not a
  //    serial lane; the literal is ecosystem furniture, not a dial.
  const funder = await DEVICE.getAddress("44'/60'/0'/0/0");
  log(`funder (44'/60'/0'/0/0): ${funder}`);

  // -- Stage 2: draft the createWallet transaction ------------------------
  const data = REGISTRY_IFACE.encodeFunctionData("createWallet", [
    // the registry key (pointer): the mnemonic's canonical 44'/60'/0'/0/0
    // address. It funds nothing — the courier in this pipeline IS the
    // device's 44'/60'/0'/0/0 (it pays and signs); under a browser-wallet
    // courier the key comes from the wallet's own mnemonic instead.
    opts.registryKey ?? funder,
    opts.firstSigner,
    BigInt(opts.stipend ?? opts.stipendWei ?? 0n),
    opts.transactionRoot ?? ethers.ZeroHash,
    Number(opts.hdPathIndex ?? 0),
    Number(opts.blockOrigin ?? opts.deploySeat ?? 0),
    Number(opts.scheduleOrigin ?? 0),
    Number(opts.validityWindow ?? 0),
    BigInt(opts.schedule?.width ?? opts.scheduleWidth ?? 0),
    opts.schedule?.root ?? opts.scheduleRoot ?? ethers.ZeroHash,
    Number(opts.maxHeightAhead ?? 0),
  ]);
  const value = opts.valueWei ?? opts.value ?? ethers.parseEther(String(opts.amountEth || "0"));
  const fee = await provider.getFeeData();
  const nonce = await provider.getTransactionCount(funder);
  const gasLimit = await estimateGasLimit(provider, { from: funder, to: registry, value, data }, log);
  const tx = ethers.Transaction.from({
    type: 2, chainId: cfg.CHAIN_ID, nonce, to: registry, value, data,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
  });
  log(`draft: createWallet to ${registry}, value ${fmtEth(value)}, nonce ${nonce}, gas ${gasLimit}`);

  // -- Stage 3: the device signs (the funder's path) -----------------------
  log("the device is asking — review and approve on the device screen");
  const sig = await DEVICE.signTransaction("44'/60'/0'/0/0", tx.unsignedSerialized.replace(/^0x/, ""));
  log("device signed ✓");

  // -- Stage 4: stitch and broadcast ---------------------------------------
  const signedTx = ethers.Transaction.from({
    nonce, to: registry, value, data, type: 2, chainId: cfg.CHAIN_ID, gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    signature: { r: "0x" + sig.r, s: "0x" + sig.s, v: typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10) },
  });
  log("broadcasting…");
  const hash = await provider.send("eth_sendRawTransaction", [signedTx.serialized]);
  log("SUBMITTED: " + hash);

  // -- Stage 5: wait for the receipt --------------------------------------
  const receipt = await waitForReceipt(provider, hash, { log });
  if (Number(receipt.status) !== 1) throw new Error(`deployment tx reverted on chain: ${hash}`);
  // THE REGISTRY IS KEYED BY THE FUNDER KEY — the account that signed
  // createWallet (msg.sender, m/44'/60'/0'/0/0 above). firstSigner is the
  // seat at the deploy block and is NOT a registry key.
  const wallet = await provider.call({ to: registry, data: REGISTRY_IFACE.encodeFunctionData("walletOf", [funder]) });
  const walletAddr = ethers.getAddress("0x" + wallet.slice(26));
  log(`wallet deployed: ${walletAddr} (block ${receipt.blockNumber})`);
  return { hash, receipt, wallet: walletAddr };
}

/// Bounded receipt wait — mirror of the website/ceremony poll loop (60 ×
/// 5 s) but with the caller's log so the UI can show the submit line.
export async function waitForReceipt(provider, hash, { log = () => {}, tries = 60, intervalMs = 5000 } = {}) {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const rec = await provider.getTransactionReceipt(hash);
      if (rec) return rec;
    } catch (e) {
      log(`receipt poll error: ${(e?.message || e)}`); // transient node hiccup: next poll retries
    }
  }
  throw new Error(`no receipt after ${(tries * intervalMs) / 1000} s for ${hash}`);
}

export async function scrapePending(to, cfg, log, DEVICE) {
  const provider = makeProvider(cfg);
  log("reading kingdom from chain…");
  const { crown, hdPathIndex: index, blockOrigin } = await readKingdom(provider, cfg.WALLET);
  log(`crown: ${crown} (index ${index})`);

  log("consulting device…");
  const kingPath = signerPath(blockOrigin, index);
  const king = { path: kingPath, address: await DEVICE.getAddress(kingPath) };
  if (king.address.toLowerCase() !== crown.toLowerCase())
    throw new Error(`Crown mismatch: chain says ${crown}, device derives ${king.address}`);
  log("crown verified on device ✓");

  const data = IFACE.encodeFunctionData("scrape", [to]);
  const fee = await provider.getFeeData();
  const nonce = await provider.getTransactionCount(king.address);
  const gasLimit = await estimateGasLimit(provider, { from: king.address, to: cfg.WALLET, value: 0n, data }, log);
  const tx = ethers.Transaction.from({
    type: 2, chainId: cfg.CHAIN_ID, nonce, to: cfg.WALLET, value: 0n, data,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
  });

  log("THE LEDGER IS NOW ASKING — review and approve on the device screen");
  const rawHexNoPrefix = tx.unsignedSerialized.replace(/^0x/, "");
  const sig = await DEVICE.signTransaction(kingPath, rawHexNoPrefix);
  log("device signed ✓");

  const signedTx = ethers.Transaction.from({
    nonce, to: cfg.WALLET, value: 0n, data, type: 2, chainId: cfg.CHAIN_ID,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    signature: { r: "0x" + sig.r, s: "0x" + sig.s, v: typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10) },
  });
  log("broadcasting…");
  const hash = await provider.send("eth_sendRawTransaction", [signedTx.serialized]);
  log("SUBMITTED: " + hash);
  return hash;
}

// THE LOCK (the lock-wallet design's rotation): hand the wallet to the NEXT
// key in the committed list. The successor is position hdPathIndex+1 of the
// family (derived from the stored stemXpub — never stored as an address),
// and the proof is built against the on-chain transactionRoot using the
// walletTree's stored partRoots. The current signer signs lock(nextSigner, proof).
export async function lockPending(cfg, log, DEVICE) {
  const provider = makeProvider(cfg);
  log("reading kingdom from chain…");
  const { crown, hdPathIndex: index, blockOrigin } = await readKingdom(provider, cfg.WALLET);
  log(`crown: ${crown} (index ${index})`);
  const kingPath = signerPath(blockOrigin, index);
  const kingAddr = await DEVICE.getAddress(kingPath);
  if (kingAddr.toLowerCase() !== crown.toLowerCase())
    throw new Error(`Crown mismatch: chain says ${crown}, device derives ${kingAddr}`);
  log("crown verified on device ✓");

  const walletTree = (await chrome?.storage?.session.get(["walletTree"]))?.walletTree
    ?? (await chrome?.storage?.local.get(["walletTree"]))?.walletTree;
  if (!walletTree) throw new Error("walletTree missing — cannot build a lock proof");
  const next = index + 1;
  if (next >= walletTree.width) throw new Error("the committed list is exhausted — no successor");
  const stemXpub = walletTree.stemXpub;
  const nextSigner = walletEntryAddress(stemXpub, next);
  const proof = walletProofAt({
    stemXpub, width: walletTree.width, leafIndex: next,
    partLeaves: walletTree.partSize, partRoots: walletTree.partRoots,
    root: walletTree.transactionRoot,
  });
  log(`lock → nextSigner ${nextSigner} (index ${next})`);
  const data = IFACE.encodeFunctionData("lock", [nextSigner, proof.siblings]);
  const fee = await provider.getFeeData();
  const nonce = await provider.getTransactionCount(kingAddr);
  const gasLimit = await estimateGasLimit(provider, { from: kingAddr, to: cfg.WALLET, value: 0n, data }, log);
  const tx = ethers.Transaction.from({
    type: 2, chainId: cfg.CHAIN_ID, nonce, to: cfg.WALLET, value: 0n, data,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
  });
  log("THE LEDGER IS NOW ASKING — review and approve on the device screen");
  const sig = await DEVICE.signTransaction(kingPath, tx.unsignedSerialized.replace(/^0x/, ""));
  log("device signed ✓");
  const signedTx = ethers.Transaction.from({
    nonce, to: cfg.WALLET, value: 0n, data, type: 2, chainId: cfg.CHAIN_ID,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    signature: { r: "0x" + sig.r, s: "0x" + sig.s, v: typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10) },
  });
  log("broadcasting…");
  const hash = await provider.send("eth_sendRawTransaction", [signedTx.serialized]);
  log("SUBMITTED: " + hash);
  return hash;
}

// Set the stipend: the wallet contract's stipend is the per-action allowance
// the contract pays the next signer. Same shape as lockPending — one signed
// call from the current signer, straight at the wallet.
export async function setStipendPending(cfg, newStipendWei, log, DEVICE) {
  const provider = makeProvider(cfg);
  log("reading kingdom from chain…");
  const { crown, hdPathIndex: index, blockOrigin } = await readKingdom(provider, cfg.WALLET);
  log(`crown: ${crown} (index ${index})`);
  const kingPath = signerPath(blockOrigin, index);
  const kingAddr = await DEVICE.getAddress(kingPath);
  if (kingAddr.toLowerCase() !== crown.toLowerCase())
    throw new Error(`Crown mismatch: chain says ${crown}, device derives ${kingAddr}`);
  log("crown verified on device ✓");

  const data = IFACE.encodeFunctionData("setStipend", [BigInt(newStipendWei)]);
  const fee = await provider.getFeeData();
  const nonce = await provider.getTransactionCount(kingAddr);
  const gasLimit = await estimateGasLimit(provider, { from: kingAddr, to: cfg.WALLET, value: 0n, data }, log);
  const tx = ethers.Transaction.from({
    type: 2, chainId: cfg.CHAIN_ID, nonce, to: cfg.WALLET, value: 0n, data,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
  });
  log("THE LEDGER IS NOW ASKING — review and approve on the device screen");
  const sig = await DEVICE.signTransaction(kingPath, tx.unsignedSerialized.replace(/^0x/, ""));
  log("device signed ✓");
  const signedTx = ethers.Transaction.from({
    nonce, to: cfg.WALLET, value: 0n, data, type: 2, chainId: cfg.CHAIN_ID,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    signature: { r: "0x" + sig.r, s: "0x" + sig.s, v: typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10) },
  });
  log("broadcasting…");
  const hash = await provider.send("eth_sendRawTransaction", [signedTx.serialized]);
  log("SUBMITTED: " + hash);
  return hash;
}

export async function signMessagePending(pc, cfg, log, DEVICE) {
  const provider = makeProvider(cfg);
  // THE CEILING GUARD first: the plugin's policy check runs before the
  // user's attention or the device's screen is ever spent. Height-bearing
  // requests only (see the docblock: heightless personal_sign is silent
  // under this guard). Refusal carries the policy wording + the numbers.
  if (pc.height != null) {
    const verdict = await ceilingCheck(provider, cfg.WALLET, pc.height);
    if (!verdict.ok) {
      const err = new Error(CEILING_REFUSAL +
        ` [requested height ${verdict.height}, current block ${verdict.current}, ` +
        `maxHeightAhead ${verdict.maxAhead}]`);
      err.ceiling = verdict;
      throw err;
    }
    log(`ceiling ok: height ${verdict.height} <= ${verdict.current} + ${verdict.maxAhead}`);
  }
  log("reading kingdom from chain…");
  const { crown, hdPathIndex: index, blockOrigin } = await readKingdom(provider, cfg.WALLET);
  log(`crown: ${crown} (index ${index})`);

  log("consulting device…");
  const kingPath = signerPath(blockOrigin, index);
  const kingAddr = await DEVICE.getAddress(kingPath);
  if (kingAddr.toLowerCase() !== crown.toLowerCase())
    throw new Error(`Crown mismatch: chain says ${crown}, device derives ${kingAddr}`);
  log("crown verified on device ✓");

  log("THE LEDGER IS NOW ASKING — review the message and approve on the device screen");
  const sig = await DEVICE.signPersonalMessage(kingPath, pc.messageHex);
  log("device signed ✓");

  // EIP-191 personal-message signature: 65 bytes r(32) s(32) v(1). The
  // Ledger's v convention varies by firmware (recovery id 0/1 vs wire
  // 27/28 - its own docstring example subtracts 27): normalize whichever
  // arrives into wire form.
  let v = typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10);
  if (v < 27) v += 27;
  return "0x" + sig.r + sig.s + v.toString(16).padStart(2, "0");
}

// Full signing pipeline: chain read -> device derive -> crown verify ->
// heir derive -> encode -> fee/nonce -> device sign -> broadcast.
// pc: {to, value, origin, data} the pending confirmation
// cfg: {RPC, CHAIN_ID, WALLET, FAMILY}, DEVICE adapter injected by host.
// Each stage below is a named subroutine; signPending is the read-through
// of their sequence. Behavior is unchanged from the pre-extract monolith.

export async function signPending(pc, cfg, log, finish, DEVICE) {
  const provider = makeProvider(cfg);

  // Stage 1 — who rules? Chain read + device cross-check (the current signer
  // must derive from THIS device, or something is deeply wrong).
  const { crown, hdPathIndex: index, blockOrigin } = await readAndVerifyKingdom(provider, cfg, log, DEVICE);
  const kingAddr = crown;

  // Stage 2 — what do we sign? transact calldata (the lock-wallet design: no
  // heir argument, no proof — a plain spend) + fee/nonce + gas estimate.
  const draft = await draftCrownTx(provider, cfg, pc, kingAddr, log);

  // Stage 4 — the human moment. The device signs the unsigned envelope;
  // the screen is the review surface.
  const sig = await deviceSign(DEVICE, cfg, index, draft.tx, log, blockOrigin);

  // Stage 5 — stitch the signature into the envelope and broadcast.
  return await broadcastSignedTx(provider, draft, sig, log);
}

// --- signPending stages -----------------------------------------------------

// Stage 1: read the wallet's from the chain, derive the current signer key on the
// device, and refuse to continue on any mismatch (defense in depth: the
// chain says who rules; the device proves we HOLD who rules).
// Stage subroutines are EXPORTED: the hoard serves integrators and nets
// alike, and the smoke net pins stages 3/5 device-free (stages 1/2/4 are
// silicon-gated: chain cross-check, device derive, the human screen).
export async function readAndVerifyKingdom(provider, cfg, log, DEVICE) {
  log("reading kingdom from chain…");
  const { crown, hdPathIndex: index, blockOrigin } = await readKingdom(provider, cfg.WALLET);
  log(`crown: ${crown} (index ${index})`);

  log("consulting device…");
  const kingPath = signerPath(blockOrigin, index);
  const kingAddr = await DEVICE.getAddress(kingPath);
  if (kingAddr.toLowerCase() !== crown.toLowerCase())
    throw new Error(`Crown mismatch: chain says ${crown}, device derives ${kingAddr}`);
  log("crown verified on device ✓");
  return { crown, hdPathIndex: index, blockOrigin };
}

// Stage 2: assemble the unsigned transaction — transact(to, value, data)
// calldata (the lock-wallet design: a plain spend, no heir argument), current
// fee data with gwei fallbacks, the signer's nonce, and the ESTIMATED gas
// limit (never hand-rolled; see estimateGasLimit).
export async function draftCrownTx(provider, cfg, pc, kingAddr, log) {
  const data = IFACE.encodeFunctionData("transact",
    [pc.to, BigInt(pc.value || "0"), pc.data || "0x"]);
  const fee = await provider.getFeeData();
  const nonce = await provider.getTransactionCount(kingAddr);
  const gasLimit = await estimateGasLimit(provider, { from: kingAddr, to: cfg.WALLET, value: 0n, data }, log);
  const tx = ethers.Transaction.from({
    type: 2, chainId: cfg.CHAIN_ID, nonce, to: cfg.WALLET, value: 0n, data,
    gasLimit,
    maxFeePerGas: fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
  });
  return { tx, nonce, fee, gasLimit, data, to: cfg.WALLET, chainId: cfg.CHAIN_ID };
}

// Stage 4: hand the unsigned envelope to the device and get the signature.
// The raw hex must be prefix-stripped for the hardware signer.
export async function deviceSign(DEVICE, cfg, index, tx, log, blockOrigin) {
  log("THE LEDGER IS NOW ASKING — review and approve on the device screen");
  const rawHexNoPrefix = tx.unsignedSerialized.replace(/^0x/, "");
  const sig = await DEVICE.signTransaction(signerPath(blockOrigin, index), rawHexNoPrefix);
  log("device signed ✓");
  return sig;
}

// Stage 5: rehydrate the envelope WITH the device's signature and push it.
// Note the v normalization: some adapters return v as a string.
export async function broadcastSignedTx(provider, draft, sig, log) {
  const signedTx = ethers.Transaction.from({
    nonce: draft.nonce, to: draft.to, value: 0n, data: draft.data,
    type: 2, chainId: draft.chainId, gasLimit: draft.gasLimit,
    maxFeePerGas: draft.fee.maxFeePerGas ?? ethers.parseUnits("30", "gwei"),
    maxPriorityFeePerGas: draft.fee.maxPriorityFeePerGas ?? ethers.parseUnits("0.1", "gwei"),
    signature: { r: "0x" + sig.r, s: "0x" + sig.s, v: typeof sig.v === "number" ? sig.v : parseInt(sig.v, 10) },
  });
  log("broadcasting…");
  const hash = await provider.send("eth_sendRawTransaction", [signedTx.serialized]);
  log("SUBMITTED: " + hash);
  return hash;
}
