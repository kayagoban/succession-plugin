// GENERATED FILE — do not edit by hand. Any change belongs in
// script/public_constants.py or script/private_constants.py; regenerate
// with: python3 script/gen_constants_js.py
//
// PRIVACY: carries OUR instance addresses and LAN RPC endpoint. Gitignored
// (see .gitignore); never enters history.

export const RPC = "https://ethereum-sepolia-rpc.publicnode.com";
export const CHAIN_ID = 11155111;

// current era: 0x11DC37283fe305A93275bF6E49CdfFB278C1C9f7 @ 0x33bba6aDE2098282abFfbe8A5C81a02a43BcA514
export const WALLET = "0x11DC37283fe305A93275bF6E49CdfFB278C1C9f7";
export const REGISTRY = "0x33bba6aDE2098282abFfbe8A5C81a02a43BcA514";
export const FAMILY = "44'/60'/235711'/0/"; // device template, no m/ prefix

// Token registry — mirrors public_constants.TOKENS (all chains, one list). Each contract
// is its own currency; addresses are EIP-55 checksummed, keccak-derived.
export const TOKENS = [
  { sym: "WETH", addr: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", decimals: 18 },
  { sym: "Sepolia USDC", addr: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6 },
  { sym: "CoW USDC", addr: "0xbe72E441BF55620febc26715db68d3494213D8Cb", decimals: 18 },
  { sym: "CoW USDT", addr: "0x58Eb19eF91e8A6327FEd391b51aE1887b833cc91", decimals: 6 },
  { sym: "PAXG", addr: "0xE0D215bC63580325794D858C9C49F61e77704501", decimals: 18 },
  { sym: "USDT", addr: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
  { sym: "USDC", addr: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
  { sym: "BNB", addr: "0xB8c77482e45F1F44dE1745F52C74426C631bDD52", decimals: 18 },
  { sym: "stETH", addr: "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84", decimals: 18 },
  { sym: "LEO", addr: "0x2AF5D2aD76741191D15Dfe7bF6aC92d4Bd912Ca3", decimals: 18 },
  { sym: "USDS", addr: "0xdC035D45d973E3EC169d2276DDab16f1e407384F", decimals: 18 },
  { sym: "wstETH", addr: "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0", decimals: 18 },
  { sym: "LINK", addr: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18 },
  { sym: "wBETH", addr: "0xa2E3356610840701BDf5611a53974510Ae27E2e1", decimals: 18 },
  { sym: "WBTC", addr: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
  { sym: "cbBTC", addr: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8 },
  { sym: "USDe", addr: "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3", decimals: 18 },
  { sym: "DAI", addr: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 },
  { sym: "Aave v3 WETH", addr: "0x4d5F47FA6A74757f35C14fD3a6Ef8E3C9BC514E8", decimals: 18 },
  { sym: "weETH", addr: "0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee", decimals: 18 },
  { sym: "Mainnet WETH", addr: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
  { sym: "sUSDS", addr: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", decimals: 18 },
  { sym: "RLUSD", addr: "0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD", decimals: 18 },
  { sym: "XAUt", addr: "0x68749665FF8D2d112Fa859AA293F07A622782F38", decimals: 6 },
  { sym: "UNI", addr: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18 },
];
