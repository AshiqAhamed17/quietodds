// Fee quotes without a chain: stub clients with a chosen base fee.
import { describe, expect, it } from "vitest";
import { sepolia } from "@quietodds/lib";
import { defaultFees, loadConfig, type FeePolicy } from "../src/config.ts";
import { createRelayer } from "../src/relayer.ts";

function quoteAt(baseFeePerGas: bigint, fees: Partial<FeePolicy> = {}) {
  const relayer = createRelayer({
    publicClient: { getBlock: async () => ({ baseFeePerGas }) } as never,
    walletClient: { account: { address: "0x000000000000000000000000000000000000bEEF" }, chain: { id: 11155111 } } as never,
    prover: {} as never,
    pool: "0x0000000000000000000000000000000000000001",
    markets: "0x0000000000000000000000000000000000000002",
    fees: { ...defaultFees, ethUsdFallback: 2_000n, ...fees },
    log: () => {},
  });
  return relayer.quote();
}

describe("fee quote", () => {
  it("charges the floor when gas is nearly free", async () => {
    const q = await quoteAt(18n);
    expect(q.fees.bet.usdc).toBe("50000");
    expect(q.fees.withdraw.weth).toBe(defaultFees.minWeth.toString());
  });

  it("follows gas cost when there's no cap", async () => {
    // 5M gas × (2 × 0.25 gwei + 0.001 gwei tip) × 1.5 × $2,000 ≈ 7.5 USDC
    const q = await quoteAt(250_000_000n);
    expect(Number(q.fees.bet.usdc)).toBeGreaterThan(7_000_000);
  });

  it("stops at the cap during a gas spike", async () => {
    const q = await quoteAt(250_000_000n, { maxUsdc: 100_000n, maxWeth: 50_000_000_000_000n });
    expect(q.fees.bet.usdc).toBe("100000");
    expect(q.fees.ppFund.usdc).toBe("100000");
    expect(q.fees.redeem.weth).toBe("50000000000000");
  });

  it("never caps below the floor", async () => {
    const q = await quoteAt(18n, { maxUsdc: 100_000n });
    expect(q.fees.bet.usdc).toBe("50000");
  });
});

describe("fee caps from the environment", () => {
  const env = { RELAYER_PRIVATE_KEY: `0x${"11".repeat(32)}`, SEPOLIA_RPC_URL: "http://localhost:8545" };

  it("caps fees on Sepolia by default", () => {
    const { fees } = loadConfig(env);
    expect(fees.maxUsdc).toBe(100_000n);
    expect(fees.maxWeth).toBe(50_000_000_000_000n);
  });

  it("takes a custom cap, or none", () => {
    expect(loadConfig({ ...env, RELAYER_MAX_FEE_USDC: "250000" }).fees.maxUsdc).toBe(250_000n);
    expect(loadConfig({ ...env, RELAYER_MAX_FEE_USDC: "none" }).fees.maxUsdc).toBeUndefined();
  });
});

describe("chain from the environment", () => {
  const env = { RELAYER_PRIVATE_KEY: `0x${"11".repeat(32)}`, RELAYER_RPC_URL: "http://localhost:8545" };

  it("defaults to Sepolia and takes its addresses from the deployment", () => {
    const cfg = loadConfig(env);
    expect(cfg.chainId).toBe(sepolia.chainId);
    expect(cfg.pool).toBe(sepolia.pool);
    expect(cfg.gloam?.bridge).toBe(sepolia.gloam?.bridge);
  });

  it("refuses a chain QuietOdds isn't deployed on", () => {
    expect(() => loadConfig({ ...env, CHAIN_ID: "1" })).toThrow(/isn't deployed on chain 1/);
  });
});
