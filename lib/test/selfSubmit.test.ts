import { describe, expect, it } from "vitest";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { selfRelay, submitRedeem, submitSpend, type RedeemPlan, type SpendPlan } from "../src/index.ts";

const ME: Address = "0x00000000000000000000000000000000000005e1";
const RELAYER: Address = "0x000000000000000000000000000000000000beef";
const POOL: Address = "0x00000000000000000000000000000000000000a1";
const PROOF: Hex = "0x1234";

function fakes(account: Address | null = ME) {
  const calls: { simulated?: Record<string, unknown>; written?: unknown } = {};
  const client = {
    simulateContract: async (req: Record<string, unknown>) => ((calls.simulated = req), { request: req }),
    waitForTransactionReceipt: async () => ({ status: "success", blockNumber: 7n, gasUsed: 5_000_000n }),
  } as unknown as PublicClient;
  const wallet = {
    account: account ? { address: account } : undefined,
    writeContract: async (req: unknown) => ((calls.written = req), "0xabc" as Hex),
  } as unknown as WalletClient;
  return { client, wallet, calls };
}

const spendPlan = (bind: { relayer: Address; fee: bigint }): SpendPlan => ({
  circuit: "spend",
  inputs: {},
  args: {
    root: 1n, nullifierHash: 2n, asset: 1n, changeCommitment: 3n, publicAmount: 49_000_000n,
    actionType: 0n, actionParam1: 0n, actionParam2: 0n, outPrecommitment: 0n, recipient: RELAYER, ...bind,
  },
  changeCiphertext: "0xbb",
  outCiphertext: "0x",
  created: [],
});

const redeemPlan = (bind: { relayer: Address; fee: bigint }): RedeemPlan => ({
  inputs: {},
  args: { root: 1n, nullifierHash: 2n, kind: 1n, id: 13n, outCommitment: 4n, ...bind },
  outCiphertext: "0xdd",
  payout: 9_900_000n,
  created: [],
});

describe("self-submit", () => {
  it("binds the wallet as relayer with no fee", () => {
    expect(selfRelay(ME)).toEqual({ relayer: ME, fee: 0n });
  });

  it("sends ShieldedPool.spend from the wallet with the proof's exact args", async () => {
    const { client, wallet, calls } = fakes();
    const plan = spendPlan(selfRelay(ME));
    const r = await submitSpend(client, wallet, POOL, plan, PROOF);
    expect(calls.simulated).toMatchObject({
      address: POOL,
      functionName: "spend",
      args: [plan.args, PROOF, "0xbb", "0x"],
      account: { address: ME },
    });
    expect(calls.written).toBe(calls.simulated);
    expect(r).toEqual({ txHash: "0xabc", status: "success", blockNumber: "7", gasUsed: "5000000" });
  });

  it("sends a two-note plan to ShieldedPool.spend2 with the second nullifier", async () => {
    const { client, wallet, calls } = fakes();
    const plan: SpendPlan = { ...spendPlan(selfRelay(ME)), circuit: "spend2", nullifierHash2: 9n };
    await submitSpend(client, wallet, POOL, plan, PROOF);
    expect(calls.simulated).toMatchObject({ functionName: "spend2", args: [plan.args, 9n, PROOF, "0xbb", "0x"] });
  });

  it("sends ShieldedPool.redeem the same way", async () => {
    const { client, wallet, calls } = fakes();
    const plan = redeemPlan(selfRelay(ME));
    await submitRedeem(client, wallet, POOL, plan, PROOF);
    expect(calls.simulated).toMatchObject({ functionName: "redeem", args: [plan.args, PROOF, "0xdd"] });
  });

  it("refuses a proof built for the relayer", async () => {
    const { client, wallet, calls } = fakes();
    await expect(submitSpend(client, wallet, POOL, spendPlan({ relayer: RELAYER, fee: 0n }), PROOF)).rejects.toThrow(
      /names .* as sender/,
    );
    expect(calls.simulated).toBeUndefined();
  });

  it("refuses a fee, since there is no one to pay", async () => {
    const { client, wallet } = fakes();
    await expect(submitRedeem(client, wallet, POOL, redeemPlan({ relayer: ME, fee: 1n }), PROOF)).rejects.toThrow(/fee 0/);
  });

  it("needs a connected wallet", async () => {
    const { client, wallet } = fakes(null);
    await expect(submitSpend(client, wallet, POOL, spendPlan(selfRelay(ME)), PROOF)).rejects.toThrow(/Connect a wallet/);
  });
});
