// Sending a spend or redeem from the user's own wallet, for when the relayer is
// down. The proof must name that wallet as relayer with fee 0: ShieldedPool
// only lets the named relayer submit, so nobody can front-run it, and there is
// no one to pay. Privacy cost: the wallet appears as the sender.
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { shieldedPoolAbi } from "./abi.ts";
import type { RelayResult } from "./relay.ts";
import type { RedeemPlan, SpendPlan } from "./witness.ts";

/** What a self-submitted proof binds: this wallet as relayer, no fee. */
export const selfRelay = (wallet: Address) => ({ relayer: wallet, fee: 0n });

function sender(wallet: WalletClient): Address {
  if (!wallet.account) throw new Error("Connect a wallet to send this yourself");
  return wallet.account.address;
}

function checkBinding(args: { relayer: Address; fee: bigint }, from: Address) {
  if (args.relayer.toLowerCase() !== from.toLowerCase()) {
    throw new Error(`This proof names ${args.relayer} as sender, not your wallet ${from}`);
  }
  if (args.fee !== 0n) throw new Error("A proof you send yourself must have fee 0");
}

async function send(
  client: PublicClient,
  wallet: WalletClient,
  call: { address: Address; abi: typeof shieldedPoolAbi; functionName: "spend" | "spend2" | "redeem"; args: readonly unknown[] },
): Promise<RelayResult> {
  const account = wallet.account!;
  // Simulate first so a stale root or spent note fails here, not on chain.
  const { request } = await client.simulateContract({ ...call, account } as never);
  const hash = await wallet.writeContract(request as never);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
  return {
    txHash: hash,
    status: receipt.status,
    blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
  };
}

/**
 * ShieldedPool.spend (or spend2 for a two-note plan) from the user's wallet;
 * `plan` must come from `selfRelay(wallet)`.
 */
export async function submitSpend(client: PublicClient, wallet: WalletClient, pool: Address, plan: SpendPlan, proof: Hex) {
  checkBinding(plan.args, sender(wallet));
  const cts = [plan.changeCiphertext, plan.outCiphertext] as const;
  return send(client, wallet, {
    address: pool,
    abi: shieldedPoolAbi,
    ...(plan.nullifierHash2 === undefined
      ? { functionName: "spend", args: [plan.args, proof, ...cts] }
      : { functionName: "spend2", args: [plan.args, plan.nullifierHash2, proof, ...cts] }),
  });
}

/** ShieldedPool.redeem from the user's wallet; `plan` must come from `selfRelay(wallet)`. */
export async function submitRedeem(client: PublicClient, wallet: WalletClient, pool: Address, plan: RedeemPlan, proof: Hex) {
  checkBinding(plan.args, sender(wallet));
  return send(client, wallet, {
    address: pool,
    abi: shieldedPoolAbi,
    functionName: "redeem",
    args: [plan.args, proof, plan.outCiphertext],
  });
}
