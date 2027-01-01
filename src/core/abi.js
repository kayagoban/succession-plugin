// abi.js — the contract ABIs the plugin talks through (SerialSigner and the
// SuccessionRegistry). They belong to the contracts repo; this is the
// plugin's copy. (Relocated out of succession_library.js,.)

import { ethers } from "ethers";

export const IFACE = new ethers.Interface([
  "function transact(address to, uint256 value, bytes data) payable",
  "function lock(address nextSigner, bytes32[] proof) payable",
  "function setStipend(uint256 newStipend)",
  "function signer() view returns (address)",
  "function stipend() view returns (uint256)",
  "function hdPathIndex() view returns (uint32)",
  "function blockOrigin() view returns (uint32)",
  "function transactionRoot() view returns (bytes32)",
  "function scrape(address to)",
]);

// The SuccessionRegistry (SuccessionRegistry.sol:34) — createWallet is the
// deployment call. registryKey is the pointer: the address derived at the
// canonical Ethereum HDPath m/44'/60'/0'/0/0 from the mnemonic that owns
// the wallet's keys (it funds nothing; the courier — msg.sender — pays).
// The client supplies the deploy block (blockOrigin — the block it read
// before drafting, x) and firstSigner derived at
// m/44'/60'/235711'/x'/0; the mined schedule rides alongside.
export const REGISTRY_IFACE = new ethers.Interface([
  "function createWallet(address registryKey, address firstSigner, uint256 stipend, bytes32 transactionRoot, uint64 hdPathIndex, uint32 blockOrigin, uint64 scheduleOrigin, uint64 validityWindow, uint256 scheduleWidth, bytes32 scheduleRoot, uint64 maxHeightAhead) payable returns (address)",
  "function walletOf(address) view returns (address)",
]);
