// chain.js — the chain reads the signing pipelines open with.
// (Relocated out of succession_library.js,.)

import { ethers } from "ethers";
import { IFACE } from "./abi.js";

export async function readKingdom(provider, walletAddress) {
  const enc = (sig) => IFACE.encodeFunctionData(sig, []);
  const [signer, idx] = await Promise.all([
    provider.call({ to: walletAddress, data: enc("signer()") }),
    provider.call({ to: walletAddress, data: enc("hdPathIndex()") }),
  ]);
  return {
    crown: ethers.getAddress("0x" + signer.slice(26)),
    hdPathIndex: Number(idx),
  };
}
