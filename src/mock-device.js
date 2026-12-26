// Mock device — dev/test ONLY. Never imported by any shipped surface:
// popup.js, background.js, confirm.html all use real WebUSB. This module
// exists solely so harness.js can exercise the EXACT device pipeline
// (signPending / succession_library.js) on localnet without hardware.
//
// Architecture: the DEVICE adapter is
// injected at every call site — the pipeline never imports WebUSB itself —
// so the mock implements the same contract: { getAddress(path),
// signTransaction(path, rawHexNoPrefix), signPersonalMessage(path, hex) }.
//
// Honesty guarantees:
//  - Twin derivation: keys derive from the ceremony mnemonic at the SAME
//  paths the pipeline asks for (44'/60'/235711'/<family>/<index>) — the
//  "steal from yourself" law, byte-legitimate signatures, chain-real.
//  - The mnemonic arrives at construction, held in memory only.
//  - NO approve-on-screen step: the mock signs instantly. That is the one
//  fidelity loss versus silicon, and it is stated, not hidden.
//
// THE CEREMONY MNEMONIC
// eth, it's not the queen's diadem. even if someone reads it in a github
// repo, so what? we will have long abandoned that key."). Hardcoded here
// for the localnet mock only: testnet material, disposable by design,
// abandoned per release by the family counter. The TREASURY key remains
// env-only (current-era signer); blurring the two lines would be the
// actual mistake.
export const MOCK_MNEMONIC = "phrase add glad truly deposit slogan palace defy brief coin brush bargain call law drink jazz sun strategy harbor athlete buyer idea indicate above";

// Signed into existence under the design that dev-only test tooling may
// hold mnemonic access (it never ships; the build never bundles it —
// only harness.js imports it).

import { ethers, HDNodeWallet, Mnemonic, Signature, Transaction } from "ethers";

export function makeMockDevice(mnemonic, onEvent) {
  // Derivation receipt: fromMnemonic lands at depth 5
  // (44'/60'/0'/0/0), so wallet paths must derive from the SEED. The
  // seed-route derivation was verified byte-identical to the chain's
  // crown for family-112 BEFORE this mock ever ran: index 0 ->
  // 0x3fc6…cad7 == signer. Bug caught by the node-check, cured by
  // receipt, per the build-then-verify law.
  const root = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(mnemonic).computeSeed());

  const derive = (path) => root.derivePath(path.startsWith("m/") ? path : "m/" + path);

  return {
    getAddress: async (path) => {
      const addr = derive(path).address;
      onEvent?.(`mock:getAddress ${path} -> ${addr}`);
      return addr;
    },

    // rawHexNoPrefix: the UNSIGNED serialized tx, exactly what the Ledger
    // app receives. Return shape matches hw-app-eth: {r, s, v} hex/number.
    signTransaction: async (path, rawHexNoPrefix) => {
      const w = derive(path);
      // The EIP-155 digest: keccak of the unsigned serialized bytes —
      // Transaction.unsignedHash is exactly this (receipted: the
      // naive `.keccak256` doesn't exist on the instance).
      const digest = Transaction.from("0x" + rawHexNoPrefix).unsignedHash;
      const sig = w.signingKey.sign(ethers.getBytes(digest));
      // EIP-155: ethers v here already carries chainId*2+35+yParity —
      // wire form, what the pipeline's Transaction.from expects.
      onEvent?.(`mock:signTransaction ${path} (no on-device review)`);
      // hw-app-eth returns r/s UNPREFIXED (the pipeline does "0x" + sig.r);
      // ethers' Signature yields prefixed hex — strip to match the wire
      // contract. Caught by the offline rotation proof (0x0x… assembly bug).
      return { r: sig.r.replace(/^0x/, ""), s: sig.s.replace(/^0x/, ""), v: sig.v };
    },

    // messageHex: RAW message bytes (no 0x prefix), Ledger-style. The
    // device would apply the EIP-191 prefix and show the text; we apply
    // the same prefix and sign the digest.
    signPersonalMessage: async (path, messageHex) => {
      const w = derive(path);
      const bytes = ethers.getBytes("0x" + messageHex);
      const digest = ethers.keccak256(ethers.concat([
        ethers.toUtf8Bytes(`\x19Ethereum Signed Message:\n${bytes.length}`),
        bytes,
      ]));
      const sig = w.signingKey.sign(digest);
      const v = sig.v + 27; // recovery-id -> wire form, as the pipeline expects
      onEvent?.(`mock:signPersonalMessage ${path}`);
      return { r: sig.r, s: sig.s, v };
    },
  };
}
