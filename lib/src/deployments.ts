import type { Address } from "viem";
import external from "../../deployments/sepolia.json" with { type: "json" };
import core from "../../deployments/quietodds-sepolia.json" with { type: "json" };
import hook from "../../deployments/hook-sepolia.json" with { type: "json" };
import board from "../../deployments/board-sepolia.json" with { type: "json" };
import privacyPools from "../../deployments/privacy-pools-sepolia.json" with { type: "json" };
import gloam from "../../deployments/gloam-sepolia.json" with { type: "json" };

export interface Deployment {
  chainId: number;
  deployBlock: bigint;
  pool: Address;
  markets: Address;
  resolverReceiver: Address;
  /** Private batch swaps and the LP fee donation. */
  batches: Address;
  usdc: Address;
  weth: Address;
  ethUsdFeed: Address;
  hook: Address;
  /** The ETH/USDC v4 pool with QuietOddsHook. */
  poolKey: PoolKey;
  poolSwapTest: Address;
  /** Market ids left off the public board (test runs, replays). */
  hiddenMarkets: readonly bigint[];
  /** Funding from Privacy Pools v2: their PoolVault and our processor for it. */
  privacyPools: { poolVault: Address; depositor: Address };
  /** Funding from and cashing out to Gloam: its vault and payment board, and our bridge. */
  gloam: { vault: Address; vaultDeployBlock: bigint; board: Address; bridge: Address };
}

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

/** QuietOdds on Ethereum Sepolia. */
export const sepolia: Deployment = {
  chainId: external.chainId,
  deployBlock: BigInt(core.deployBlock),
  pool: core.ShieldedPool as Address,
  markets: core.Markets as Address,
  resolverReceiver: core.ResolverReceiver as Address,
  batches: core.BatchSwapper as Address,
  usdc: external.tokens.USDC.address as Address,
  weth: external.tokens.WETH.address as Address,
  ethUsdFeed: external.chainlinkFeeds.ETH_USD as Address,
  hook: hook.QuietOddsHook as Address,
  poolKey: hook.poolKey as PoolKey,
  poolSwapTest: external.uniswapV4.PoolSwapTest as Address,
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
};
