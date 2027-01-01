// Mock device — 
//
export const MOCK_MNEMONIC = "phrase add glad truly deposit slogan palace defy brief coin brush bargain call law drink jazz sun strategy harbor athlete buyer idea indicate above";


import { ethers, HDNodeWallet, Mnemonic, Signature, Transaction } from "ethers";

export function makeMockDevice(mnemonic, onEvent) {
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
