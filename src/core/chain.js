// chain.js — the chain reads the signing pipelines open with.
// (Relocated out of succession_library.js,.)

import { ethers } from "ethers";
import { IFACE } from "./abi.js";

export async function readKingdom(provider, walletAddress) {
  const enc = (sig) => IFACE.encodeFunctionData(sig, []);
  const [signer, idx, origin, stipendRaw] = await Promise.all([
    provider.call({ to: walletAddress, data: enc("signer()") }),
    provider.call({ to: walletAddress, data: enc("hdPathIndex()") }),
    provider.call({ to: walletAddress, data: enc("blockOrigin()") }),
    provider.call({ to: walletAddress, data: enc("stipend()") }).catch(() => null),
  ]);
  return {
    crown: ethers.getAddress("0x" + signer.slice(26)),
    hdPathIndex: Number(idx),
    blockOrigin: Number(origin),
    stipend: stipendRaw ? BigInt(stipendRaw).toString() : null,
  };
}

// THE SIGNER'S DERIVATION PATH: the lock-wallet design puts the family
// segment at the deploy block (blockOrigin), so the path is
// m/44'/60'/235711'/<blockOrigin>'/<hdPathIndex> — not the old block-clock
// template `FAMILY index` (which assumed blockOrigin 0 and a block height as
// the index). `FAMILY` (constants.gen.js) is the m/44'/60'/235711'/ prefix
// ending in "'/"; the family segment goes after the 235711' account.
export function signerPath(blockOrigin, hdPathIndex) {
  return `44'/60'/235711'/${Number(blockOrigin)}'/${Number(hdPathIndex)}`;
}
