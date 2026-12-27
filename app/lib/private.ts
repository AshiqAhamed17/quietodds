"use client";

/// Private actions: every bet, withdrawal, batch join, claim and ticket redeem
/// is the same three steps.
///   1. sync   - read the pool fresh (through Anon-RPC) and pick a note
///   2. prove  - build the witness and prove it in this browser (bb.js)
///   3. relay  - send proof + public inputs to the relayer, which pays the gas
/// The proof binds the relayer's address and fee, so the relayer can only
/// submit exactly what the user built, or refuse. If the relayer is down, the
/// user can send it from their own wallet instead (relayer = that wallet,
/// fee 0), at the cost of the wallet appearing as the sender.
import { formatUnits, type PublicClient, type WalletClient } from "viem";
import {
  ASSET,
  buildRedeem,
  buildSpend,
  marketsAbi,
  batchSwapperAbi,
  redeemBody,
  relayerApi,
  RelayerHttpError,
  selfRelay,
  spendBody,
  spendableNotes,
  submitRedeem,
  submitSpend,
  ticketTerms,
  TAG,
  type Keys,
  type MerkleTree,
  type OwnedNote,
  type RedeemTerms,
  type RelayQuote,
  type RelayResult,
  type SpendAction,
} from "@quietodds/lib";
import type { Prover } from "@quietodds/lib/prover";
import { DEPLOYMENT, RELAYER_URL } from "./contract";

export const relayer = relayerApi(RELAYER_URL);

let prover: Promise<Prover> | null = null;
/// One Barretenberg instance per tab, created on first use (~1–2s).
export function getProver(): Promise<Prover> {
  prover ??= import("@quietodds/lib/prover").then(({ Prover }) =>
    Prover.create({
      // Multi-threaded proving needs cross-origin isolation (COOP/COEP headers).
      threads: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 4, 8) : 1,
    }),
  );
  return prover;
}

export type Step = "sync" | "prove" | "relay" | "done";
export const STEP_LABEL: Record<Step, string> = {
  sync: "Reading the pool through Anon-RPC",
  prove: "Proving in your browser",
  relay: "Relayer is submitting",
  done: "Done",
};
/// The "relay" step when the user sends it from their own wallet.
export const SELF_SEND_LABEL = "Confirm in your wallet; it sends the transaction";

export interface Account {
  keys: Keys | null;
  sync: () => Promise<{ notes: OwnedNote[]; tree: MerkleTree }>;
  reserveIndices: (notes: readonly OwnedNote[], count: number) => number;
  rescan: () => Promise<void>;
}

export interface Done extends RelayResult {
  fee: bigint;
  amount: bigint;
  /** Sent from the user's own wallet rather than the relayer. */
  self: boolean;
}

/** Who sends the transaction: the relayer (default), or the user's own wallet. */
export type Submitter = { kind: "relayer" } | { kind: "self"; wallet: WalletClient; client: PublicClient };
const RELAYER: Submitter = { kind: "relayer" };

/** The relayer is down or couldn't send: the UI offers sending from the wallet. */
export class RelayerUnavailable extends Error {}

/** A relayer call; network failures and 5xx become RelayerUnavailable. 4xx (bad proof, spent note) pass through. */
async function viaRelayer<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof RelayerHttpError && e.status < 500) throw e;
    const why = e instanceof Error ? e.message : String(e);
    throw new RelayerUnavailable(`The relayer couldn't send this (${why.slice(0, 120)}). You can send it from your wallet instead.`);
  }
}

/** The relayer address and fee a proof binds, for this submitter. */
async function binding(submit: Submitter, feeOf: (q: RelayQuote) => bigint) {
  if (submit.kind === "self") {
    if (!submit.wallet.account) throw new Error("Connect a wallet to send this yourself");
    return selfRelay(submit.wallet.account.address);
  }
  const q = await viaRelayer(() => relayer.quote());
  return { relayer: q.relayer, fee: feeOf(q) };
}

const fmtAsset = (asset: bigint) => (asset === ASSET.USDC ? "USDC" : "WETH");

/** The relayer's minimum fee for a spend of this kind and asset. */
export function spendFee(q: RelayQuote, action: SpendAction["type"], asset: bigint): bigint {
  const usdc = asset === ASSET.USDC;
  if (action === "bet") return BigInt(q.fees.bet.usdc);
  if (action === "batchJoin") return BigInt(usdc ? q.fees.batchJoin.usdc : q.fees.batchJoin.weth);
  return BigInt(usdc ? q.fees.withdraw.usdc : q.fees.withdraw.weth);
}

/**
 * One private spend from a single note, sent by the relayer unless `submit`
 * says otherwise. `amount: "max"` spends the whole largest note (less the
 * fee), e.g. for a full withdrawal.
 */
export async function privateSpend(p: {
  account: Account;
  asset: bigint;
  amount: bigint | "max";
  action: SpendAction;
  submit?: Submitter;
  onStep?: (s: Step) => void;
}): Promise<Done> {
  const { account } = p;
  const submit = p.submit ?? RELAYER;
  if (!account.keys) throw new Error("Unlock your private account first");
  p.onStep?.("sync");
  const [bind, fresh] = await Promise.all([binding(submit, (q) => spendFee(q, p.action.type, p.asset)), account.sync()]);
  const { fee } = bind;
  const notes = spendableNotes(fresh.notes, p.asset);
  if (notes.length === 0) throw new Error(`No private ${fmtAsset(p.asset)}. Deposit first.`);
  const largest = notes[0].data.kind === "balance" ? notes[0].data.amount : 0n;
  const amount = p.amount === "max" ? largest - fee : p.amount;
  if (amount <= 0n) throw new Error("Amount must be more than the relayer fee");
  const note = notes.find((n) => n.data.kind === "balance" && n.data.amount >= amount + fee);
  if (!note) {
    const dec = p.asset === ASSET.USDC ? 6 : 18;
    const sym = fmtAsset(p.asset);
    throw new Error(
      `Each private action spends one note. Your biggest ${sym} note is ${formatUnits(largest, dec)} ${sym}, so the most you can use is ${formatUnits(largest > fee ? largest - fee : 0n, dec)} ${sym} after the ${formatUnits(fee, dec)} ${sym} relayer fee. Deposit a larger amount (it arrives as one note) or lower the amount.`,
    );
  }
  const withOutput = p.action.type !== "withdraw";
  const changeIndex = account.reserveIndices(fresh.notes, withOutput ? 2 : 1);
  const plan = await buildSpend({
    keys: account.keys,
    note,
    tree: fresh.tree,
    publicAmount: amount,
    ...bind,
    action: p.action,
    changeIndex,
  });

  p.onStep?.("prove");
  const { proof } = await (await getProver()).prove("spend", plan.inputs);

  p.onStep?.("relay");
  const res =
    submit.kind === "self"
      ? await submitSpend(submit.client, submit.wallet, DEPLOYMENT.pool, plan, proof)
      : await viaRelayer(() => relayer.spend(spendBody(plan, proof)));
  if (res.status !== "success") throw new Error(`Transaction reverted: ${res.txHash}`);
  p.onStep?.("done");
  void account.rescan();
  return { ...res, fee, amount, self: submit.kind === "self" };
}

/** What the contract will plug into a redeem proof for this note, or null if not redeemable yet. */
export async function redeemTermsFor(client: PublicClient, note: OwnedNote): Promise<RedeemTerms | null> {
  try {
    if (note.data.kind === "position") {
      const [num, den, requiredSide, anySide] = await client.readContract({
        address: DEPLOYMENT.markets,
        abi: marketsAbi,
        functionName: "redeemTerms",
        args: [note.data.market],
      });
      return { num, den, requiredSide: BigInt(requiredSide), anySide };
    }
    if (note.data.kind === "ticket") {
      const [num, den, assetOut] = await client.readContract({
        address: DEPLOYMENT.batches,
        abi: batchSwapperAbi,
        functionName: "redeemTerms",
        args: [note.data.batch],
      });
      return ticketTerms(num, den, assetOut);
    }
  } catch {
    // NotFinal: the market or batch hasn't settled yet
  }
  return null;
}

/** Can this position/ticket be redeemed under these terms, and for how much? */
export function redeemPreview(note: OwnedNote, t: RedeemTerms): { ok: boolean; payout: bigint; asset: bigint } {
  const asset = t.assetOut ?? ASSET.USDC;
  if (note.data.kind === "position") {
    const ok = t.anySide || note.data.side === t.requiredSide;
    return { ok, payout: ok ? (note.data.stake * t.num) / t.den : 0n, asset };
  }
  if (note.data.kind === "ticket") return { ok: true, payout: (note.data.amountIn * t.num) / t.den, asset };
  return { ok: false, payout: 0n, asset };
}

/** Claims a winning/refunded position or redeems a batch ticket, via the relayer unless `submit` says otherwise. */
export async function privateRedeem(p: {
  account: Account;
  client: PublicClient;
  leafIndex: number;
  submit?: Submitter;
  onStep?: (s: Step) => void;
}): Promise<Done> {
  const { account } = p;
  const submit = p.submit ?? RELAYER;
  if (!account.keys) throw new Error("Unlock your private account first");
  p.onStep?.("sync");
  const fresh = await account.sync();
  const note = fresh.notes.find((n) => n.leafIndex === p.leafIndex && !n.spent);
  if (!note) throw new Error("That note is already spent");
  const terms = await redeemTermsFor(p.client, note);
  if (!terms) throw new Error("Not settled yet");
  const { ok, payout, asset } = redeemPreview(note, terms);
  if (!ok) throw new Error("This position is on the losing side");
  const bind = await binding(submit, (q) => BigInt(asset === ASSET.USDC ? q.fees.redeem.usdc : q.fees.redeem.weth));
  const { fee } = bind;
  if (payout <= fee) throw new Error("Payout is smaller than the relayer fee");
  const plan = await buildRedeem({
    keys: account.keys,
    note,
    tree: fresh.tree,
    terms,
    ...bind,
    outIndex: account.reserveIndices(fresh.notes, 1),
  });

  p.onStep?.("prove");
  const { proof } = await (await getProver()).prove("redeem", plan.inputs);

  p.onStep?.("relay");
  const res =
    submit.kind === "self"
      ? await submitRedeem(submit.client, submit.wallet, DEPLOYMENT.pool, plan, proof)
      : await viaRelayer(() => relayer.redeem(redeemBody(plan, proof)));
  if (res.status !== "success") throw new Error(`Transaction reverted: ${res.txHash}`);
  p.onStep?.("done");
  void account.rescan();
  return { ...res, fee, amount: payout - fee, self: submit.kind === "self" };
}

export { TAG };
