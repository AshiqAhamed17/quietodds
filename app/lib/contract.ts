import { parseAbi } from "viem";
import { chainIdFrom, chainOf, deploymentFor, localDeployment } from "@quietodds/lib";

export { batchSwapperAbi, marketsAbi, shieldedPoolAbi } from "@quietodds/lib";

/// The chain this build serves: NEXT_PUBLIC_CHAIN_ID, Sepolia when unset. Addresses
/// come from deployments/*.json through @quietodds/lib, the same source the
/// relayer and scripts use.
/// Chain 31337 is a local anvil for the Playwright tests (e2e/stack.ts): its
/// addresses come in at build time as NEXT_PUBLIC_LOCAL_DEPLOYMENT.
const chainId = chainIdFrom(process.env.NEXT_PUBLIC_CHAIN_ID);
const deployment =
  chainId === 31337
    ? localDeployment(JSON.parse(process.env.NEXT_PUBLIC_LOCAL_DEPLOYMENT ?? "{}"), process.env.NEXT_PUBLIC_LOCAL_RPC)
    : deploymentFor(chainId);
export const CHAIN = chainOf(deployment);
export const DEPLOYMENT = deployment;
export const EXPLORER = deployment.explorer;
export const REPO = "https://github.com/AshiqAhamed17/quietodds";
/// Shown in the nav: "Public beta · Sepolia testnet" now, the chain name on mainnet.
export const NETWORK_LABEL = deployment.testnet ? `${deployment.label} testnet` : deployment.label;
export const IS_TESTNET = deployment.testnet;
export const RELAYER_URL = process.env.NEXT_PUBLIC_RELAYER_URL ?? "https://quietodds-relayer.vercel.app";

export const USDC_DECIMALS = 6;
export const ETH_USD_FEED = deployment.ethUsdFeed;

export const explorerAddress = (a: string) => `${EXPLORER}/address/${a}`;
export const explorerTx = (h: string) => `${EXPLORER}/tx/${h}`;

/// Markets.Status
export enum Status {
  None = 0,
  Open = 1,
  Resolved = 2,
  Cancelled = 3,
}

/// Markets.Source
export enum Source {
  Price = 0,
  Sports = 1,
}

/// Verified price feeds on this chain → human labels.
export const FEEDS = deployment.priceFeeds;

export function feedLabel(feed: string): { asset: string; unit: string } {
  return FEEDS[feed.toLowerCase()] ?? { asset: "Feed", unit: "USD" };
}

/// Chainlink AggregatorV3 read surface (live price chart and ticker).
export const aggregatorAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);

/// ERC-20 surface for USDC / WETH.
export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
]);
