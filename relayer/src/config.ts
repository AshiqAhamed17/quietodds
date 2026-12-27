import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "viem";
import { chainIdFrom, deploymentFor } from "@quietodds/lib";

const ROOT_ENV = fileURLToPath(new URL("../../.env", import.meta.url));

export interface Config {
  rpcUrl: string;
  privateKey: Hex;
  /** CHAIN_ID; the default chain (Sepolia) when unset. */
  chainId: number;
  pool: Address;
  markets: Address;
  /** PrivacyPoolsDepositor, for POST /pp-fund. */
  ppDepositor?: Address;
  /** GloamBridge and Gloam's payment board, for the Gloam routes. */
  gloam?: { bridge: Address; board: Address };
  /** Chainlink ETH/USD, to price gas in USDC. Unset: use `ethUsdFallback`. */
  ethUsdFeed?: Address;
  port: number;
  corsOrigin: string;
  /** POOL_SNAPSHOT_RPC_URL: a full-history node for the snapshots. Unset: the chain's public RPC. */
  snapshotRpcUrl?: string;
  /** UNISWAP_API_KEY, for POST /uniswap/:action. Unset: that route answers 503. */
  uniswapApiKey?: string;
  fees: FeePolicy;
}

export interface FeePolicy {
  /** Gas a relayed call is priced at. Measured on Sepolia in task 3.5. */
  spendGas: bigint;
  redeemGas: bigint;
  /** PoolVault.transact (Groth16 + its tree) plus our deposit: 2.29M on Sepolia (docs/sepolia-runs.md). */
  ppFundGas: bigint;
  /** GloamBridge.fundFromGloam: 1.77M on Sepolia (docs/gloam-spike.md). */
  gloamFundGas: bigint;
  /** GloamBridge.cashOutToGloam (1.77M) plus the payment-board post (0.17M). */
  gloamCashOutGas: bigint;
  /** Multiplier on the gas cost, in basis points (15000 = 1.5x). */
  marginBps: bigint;
  /** Floors, so a near-zero gas price still covers the relayer's time. */
  minUsdc: bigint;
  minWeth: bigint;
  /**
   * Caps, so a gas spike doesn't price users out. Above the cap the relayer
   * pays the difference. On by default on testnet only, where its gas is free.
   */
  maxUsdc?: bigint;
  maxWeth?: bigint;
  ethUsdFallback: bigint; // whole dollars
  /** Accept fees down to this share of the current quote (gas moves). */
  toleranceBps: bigint;
  /** Tip per gas. Sepolia's base fee is ~18 wei, so a tiny tip is enough. */
  priorityFee: bigint;
}

export const defaultFees: FeePolicy = {
  spendGas: 5_000_000n,
  redeemGas: 4_000_000n,
  ppFundGas: 2_500_000n,
  gloamFundGas: 2_000_000n,
  gloamCashOutGas: 2_200_000n,
  marginBps: 15_000n,
  minUsdc: 50_000n, // 0.05 USDC
  minWeth: 20_000_000_000_000n, // 0.00002 WETH
  ethUsdFallback: 3_000n,
  toleranceBps: 8_000n,
  priorityFee: 1_000_000n,
};

const big = (v: string | undefined, d: bigint) => (v ? BigInt(v) : d);
/** Testnet ETH is free: cap fees at 0.10 USDC / 0.00005 WETH unless told otherwise. */
const TESTNET_CAP = { usdc: 100_000n, weth: 50_000_000_000_000n };
/** "none" turns a cap off; unset keeps the network's default. */
const cap = (v: string | undefined, d: bigint | undefined) => (v === "none" ? undefined : v ? BigInt(v) : d);

export function loadConfig(env = process.env): Config {
  if (existsSync(ROOT_ENV) && env === process.env) process.loadEnvFile(ROOT_ENV);
  const privateKey = env.RELAYER_PRIVATE_KEY as Hex | undefined;
  if (!privateKey) throw new Error("RELAYER_PRIVATE_KEY is not set");
  const d = deploymentFor(chainIdFrom(env.CHAIN_ID));
  // SEPOLIA_RPC_URL is the old name, kept so existing Sepolia setups still work.
  const rpcUrl = env.RELAYER_RPC_URL ?? (d.name === "sepolia" ? env.SEPOLIA_RPC_URL : undefined);
  if (!rpcUrl) throw new Error(`RELAYER_RPC_URL is not set (an RPC for ${d.label})`);
  const testnet = d.testnet;
  return {
    rpcUrl,
    privateKey,
    chainId: d.chainId,
    pool: d.pool,
    markets: d.markets,
    ppDepositor: d.privacyPools?.depositor,
    gloam: d.gloam && { bridge: d.gloam.bridge, board: d.gloam.board },
    ethUsdFeed: d.ethUsdFeed,
    port: Number(env.PORT ?? 8787),
    corsOrigin: env.CORS_ORIGIN ?? "*",
    snapshotRpcUrl: env.POOL_SNAPSHOT_RPC_URL,
    uniswapApiKey: env.UNISWAP_API_KEY,
    fees: {
      ...defaultFees,
      spendGas: big(env.RELAYER_SPEND_GAS, defaultFees.spendGas),
      redeemGas: big(env.RELAYER_REDEEM_GAS, defaultFees.redeemGas),
      ppFundGas: big(env.RELAYER_PP_FUND_GAS, defaultFees.ppFundGas),
      minUsdc: big(env.RELAYER_MIN_FEE_USDC, defaultFees.minUsdc),
      maxUsdc: cap(env.RELAYER_MAX_FEE_USDC, testnet ? TESTNET_CAP.usdc : undefined),
      maxWeth: cap(env.RELAYER_MAX_FEE_WETH, testnet ? TESTNET_CAP.weth : undefined),
    },
  };
}
