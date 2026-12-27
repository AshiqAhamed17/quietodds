import { defineChain, type Address, type Chain } from "viem";
import external from "../../deployments/sepolia.json" with { type: "json" };
import core from "../../deployments/quietodds-sepolia.json" with { type: "json" };
import hook from "../../deployments/hook-sepolia.json" with { type: "json" };
import board from "../../deployments/board-sepolia.json" with { type: "json" };
import privacyPools from "../../deployments/privacy-pools-sepolia.json" with { type: "json" };
import gloam from "../../deployments/gloam-sepolia.json" with { type: "json" };

export interface Deployment {
  chainId: number;
  /** Short network name, as in deployments/<name>.json. */
  name: string;
  /** Shown to people: "Sepolia". */
  label: string;
  testnet: boolean;
  explorer: string;
  /** A public RPC for server-side reads (snapshots) and the Anon-RPC bootstrap. */
  publicRpc: string;
  deployBlock: bigint;
  pool: Address;
  markets: Address;
  resolverReceiver: Address;
  /** Private batch swaps and the LP fee donation. */
  batches: Address;
  usdc: Address;
  weth: Address;
  ethUsdFeed: Address;
  /** Verified Chainlink price feeds, by lower-case address: "ETH_USD" → { asset: "ETH", unit: "USD" }. */
  priceFeeds: Record<string, { asset: string; unit: string }>;
  hook: Address;
  /** The ETH/USDC v4 pool with QuietOddsHook. */
  poolKey: PoolKey;
  poolSwapTest: Address;
  /** Uniswap's v4 Quoter: simulates a swap through our hook. */
  quoter: Address;
  /** Market ids left off the public board (test runs, replays). */
  hiddenMarkets: readonly bigint[];
  /** Funding from Privacy Pools v2: their PoolVault and our processor for it. Unset where it isn't live. */
  privacyPools?: { poolVault: Address; depositor: Address };
  /** Funding from and cashing out to Gloam: its vault and payment board, and our bridge. Unset where it isn't live. */
  gloam?: { vault: Address; vaultDeployBlock: bigint; board: Address; bridge: Address };
  /** The EF's Anon-RPC mixnet: its Nox specifier contract. Unset: reads go direct. */
  anonRpc?: { noxSpecifier: Address };
}

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

function feedLabels(feeds: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(feeds).map(([pair, address]) => {
      const [asset, unit] = pair.split("_");
      return [address.toLowerCase(), { asset, unit }];
    }),
  );
}

/** QuietOdds on Ethereum Sepolia. */
export const sepolia: Deployment = {
  chainId: external.chainId,
  name: external.name,
  label: external.label,
  testnet: external.testnet,
  explorer: external.explorer,
  publicRpc: external.publicRpc,
  deployBlock: BigInt(core.deployBlock),
  pool: core.ShieldedPool as Address,
  markets: core.Markets as Address,
  resolverReceiver: core.ResolverReceiver as Address,
  batches: core.BatchSwapper as Address,
  usdc: external.tokens.USDC.address as Address,
  weth: external.tokens.WETH.address as Address,
  ethUsdFeed: external.chainlinkFeeds.ETH_USD as Address,
  priceFeeds: feedLabels(external.chainlinkFeeds),
  hook: hook.QuietOddsHook as Address,
  poolKey: hook.poolKey as PoolKey,
  poolSwapTest: external.uniswapV4.PoolSwapTest as Address,
  quoter: external.uniswapV4.Quoter as Address,
  hiddenMarkets: board.hiddenMarkets.map(BigInt),
  privacyPools: {
    poolVault: privacyPools.PoolVault as Address,
    depositor: privacyPools.PrivacyPoolsDepositor as Address,
  },
  gloam: {
    vault: gloam.GloamVault as Address,
    vaultDeployBlock: BigInt(gloam.GloamVaultDeployBlock),
    board: gloam.PayMemoBoard as Address,
    bridge: gloam.GloamBridge as Address,
  },
  anonRpc: { noxSpecifier: external.anonRpc.noxSpecifier as Address },
};

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** What contracts/script/DeployLocal.s.sol writes to deployments/quietodds-local.json. */
export interface LocalDeploymentJson {
  ShieldedPool: string;
  Markets: string;
  USDC: string;
  WETH: string;
  deployBlock: number;
}

/**
 * A throwaway QuietOdds on a local anvil (chain 31337), for the app's
 * Playwright tests. Only the pool, markets and tokens exist there: no hook,
 * batches, price feeds, Privacy Pools, Gloam or Anon-RPC.
 */
export function localDeployment(j: LocalDeploymentJson, rpc = "http://127.0.0.1:8545"): Deployment {
  return {
    chainId: 31337,
    name: "local",
    label: "Local anvil",
    testnet: true,
    explorer: "http://localhost",
    publicRpc: rpc,
    deployBlock: BigInt(j.deployBlock),
    pool: j.ShieldedPool as Address,
    markets: j.Markets as Address,
    resolverReceiver: ZERO,
    batches: ZERO,
    usdc: j.USDC as Address,
    weth: j.WETH as Address,
    ethUsdFeed: ZERO,
    priceFeeds: {},
    hook: ZERO,
    poolKey: { currency0: ZERO, currency1: j.USDC as Address, fee: 0, tickSpacing: 60, hooks: ZERO },
    poolSwapTest: ZERO,
    quoter: ZERO,
    hiddenMarkets: [],
  };
}

/** Every chain QuietOdds is deployed on. A new chain is its deployments/*.json plus one entry here. */
export const deployments: Record<number, Deployment> = {
  [sepolia.chainId]: sepolia,
};

export const DEFAULT_CHAIN_ID = sepolia.chainId;

/** The deployment for `chainId`; throws on a chain QuietOdds isn't on. */
export function deploymentFor(chainId: number): Deployment {
  const d = deployments[chainId];
  if (!d) throw new Error(`QuietOdds isn't deployed on chain ${chainId} (known: ${Object.keys(deployments).join(", ")})`);
  return d;
}

/** Reads a chain id setting (NEXT_PUBLIC_CHAIN_ID, CHAIN_ID); unset means the default chain. */
export function chainIdFrom(value: string | undefined): number {
  if (!value) return DEFAULT_CHAIN_ID;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Bad chain id: ${value}`);
  return id;
}

/** A viem chain for a deployment, so clients need no per-chain import. */
export function chainOf(d: Deployment): Chain {
  return defineChain({
    id: d.chainId,
    name: d.label,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [d.publicRpc] } },
    blockExplorers: { default: { name: "Explorer", url: d.explorer } },
    testnet: d.testnet,
  });
}
