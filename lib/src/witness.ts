// Builds circuit inputs together with the matching contract arguments, so a
// proof and the call that carries it can never disagree.
import { zeroAddress, type Address, type Hex } from "viem";
import { ACTION, ASSET, MAX_AMOUNT, TAG } from "./constants.ts";
import { encryptNote, type NoteData } from "./backup.ts";
import { toBytes32 } from "./field.ts";
import { deriveNote, type Keys } from "./keys.ts";
import type { MerkleTree } from "./merkle.ts";
import { balanceLeaf } from "./notes.ts";
import type { OwnedNote } from "./wallet.ts";

export type InputMap = Record<string, string | string[]>;

/** ShieldedPool.SpendArgs */
export interface SpendArgs {
  root: bigint;
  nullifierHash: bigint;
  asset: bigint;
  changeCommitment: bigint;
  publicAmount: bigint;
  actionType: bigint;
  actionParam1: bigint;
  actionParam2: bigint;
  outPrecommitment: bigint;
  relayer: Address;
  fee: bigint;
  recipient: Address;
}

/** ShieldedPool.RedeemArgs */
export interface RedeemArgs {
  root: bigint;
  nullifierHash: bigint;
  kind: bigint;
  id: bigint;
  outCommitment: bigint;
  relayer: Address;
  fee: bigint;
}

/**
 * The ratio the contract plugs into the redeem proof: Markets.redeemTerms for
 * positions, BatchSwapper.redeemTerms for tickets (no side rule, and the
 * payout is in the batch's output asset).
 */
export interface RedeemTerms {
  num: bigint;
  den: bigint;
  requiredSide: bigint;
  anySide: boolean;
  /** Defaults to USDC (markets pay out in USDC). */
  assetOut?: bigint;
}

/** BatchSwapper.redeemTerms -> RedeemTerms */
export const ticketTerms = (num: bigint, den: bigint, assetOut: bigint): RedeemTerms => ({
  num,
  den,
  requiredSide: 0n,
  anySide: true,
  assetOut,
});

export type SpendAction =
  | { type: "withdraw"; recipient: Address }
  | { type: "bet"; market: bigint; side: bigint }
  | { type: "batchJoin"; batch: bigint };

export interface SpendPlan {
  /** "spend2" when two notes are joined; prove with this circuit. */
  circuit: "spend" | "spend2";
  inputs: InputMap;
  args: SpendArgs;
  /** spend2 only: the second note's nullifier hash (ShieldedPool.spend2's extra argument). */
  nullifierHash2?: bigint;
  changeCiphertext: Hex;
  outCiphertext: Hex;
  /** New notes this spend creates; their indices are now used. */
  created: NoteData[];
}

export interface RedeemPlan {
  inputs: InputMap;
  args: RedeemArgs;
  outCiphertext: Hex;
  payout: bigint;
  created: NoteData[];
}

const dec = (v: bigint) => v.toString();
const addr = (a: Address) => BigInt(a);

function pathInputs(tree: MerkleTree, note: OwnedNote) {
  if (tree.leaves[note.leafIndex] !== note.leaf) throw new Error("note not in this tree");
  const path = tree.path(note.leafIndex);
  return {
    root: path.root,
    path_indices: path.indices.map(dec),
    path_siblings: path.siblings.map(dec),
  };
}

function balanceOf(note: OwnedNote): { asset: bigint; amount: bigint } {
  if (note.spent) throw new Error("note already spent");
  if (note.data.kind !== "balance") throw new Error("only balance notes can be spent");
  return note.data;
}

/**
 * Spends one balance note (or two, with `note2`, through the spend2 circuit):
 * `publicAmount` goes to the action, `fee` to the relayer, and the rest
 * returns as a hidden change note at `changeIndex`. A bet (or batch join)
 * also creates a position (or ticket) note at `changeIndex + 1`.
 */
export async function buildSpend(p: {
  keys: Keys;
  note: OwnedNote;
  /** A second note of the same asset to join with `note`. */
  note2?: OwnedNote;
  tree: MerkleTree;
  publicAmount: bigint;
  fee: bigint;
  relayer: Address;
  action: SpendAction;
  changeIndex: number;
}): Promise<SpendPlan> {
  const { keys, note, note2, tree, publicAmount, fee, action } = p;
  const { asset, amount: amount1 } = balanceOf(note);
  let amount2 = 0n;
  if (note2) {
    const b = balanceOf(note2);
    if (b.asset !== asset) throw new Error("both notes must be the same asset");
    if (note2.leafIndex === note.leafIndex || note2.secrets.nullifierHash === note.secrets.nullifierHash) {
      throw new Error("cannot join a note with itself");
    }
    amount2 = b.amount;
  }
  const amount = amount1 + amount2;
  if (publicAmount < 0n || fee < 0n || publicAmount + fee > amount) throw new Error(note2 ? "amount exceeds notes" : "amount exceeds note");
  if (publicAmount > MAX_AMOUNT || fee > MAX_AMOUNT) throw new Error("amount too large");
  const change = amount - publicAmount - fee;

  const changeSecrets = deriveNote(keys, p.changeIndex);
  const changeData: NoteData = { kind: "balance", index: p.changeIndex, asset, amount: change };
  const changeCommitment = balanceLeaf(asset, change, changeSecrets.precommitment);
  const created: NoteData[] = [changeData];

  let actionType: bigint, param1 = 0n, param2 = 0n, outPrecommitment = 0n;
  let recipient: Address = zeroAddress;
  let outCiphertext: Hex = "0x";
  if (action.type === "withdraw") {
    if (action.recipient === zeroAddress) throw new Error("withdraw needs a recipient");
    actionType = ACTION.WITHDRAW;
    recipient = action.recipient;
  } else if (action.type === "batchJoin") {
    if (publicAmount === 0n) throw new Error("empty join");
    actionType = ACTION.BATCH_JOIN;
    param1 = action.batch;
    const out = deriveNote(keys, p.changeIndex + 1);
    outPrecommitment = out.precommitment;
    const ticket: NoteData = { kind: "ticket", index: p.changeIndex + 1, batch: action.batch, amountIn: publicAmount };
    created.push(ticket);
    outCiphertext = await encryptNote(keys.viewingKey, ticket);
  } else {
    if (asset !== ASSET.USDC) throw new Error("bets are USDC only");
    if (publicAmount === 0n) throw new Error("empty bet");
    actionType = ACTION.BET;
    param1 = action.market;
    param2 = action.side;
    const out = deriveNote(keys, p.changeIndex + 1);
    outPrecommitment = out.precommitment;
    const position: NoteData = {
      kind: "position",
      index: p.changeIndex + 1,
      market: action.market,
      side: action.side,
      stake: publicAmount,
    };
    created.push(position);
    outCiphertext = await encryptNote(keys.viewingKey, position);
  }

  const { root, ...path } = pathInputs(tree, note);
  const args: SpendArgs = {
    root,
    nullifierHash: note.secrets.nullifierHash,
    asset,
    changeCommitment,
    publicAmount,
    actionType,
    actionParam1: param1,
    actionParam2: param2,
    outPrecommitment,
    relayer: p.relayer,
    fee,
    recipient,
  };
  const first: InputMap = {
    amount: dec(amount1),
    nullifier: dec(note.secrets.nullifier),
    secret: dec(note.secrets.secret),
    ...path,
  };
  const change_: InputMap = { change: dec(change), change_precommitment: dec(changeSecrets.precommitment) };
  let inputs: InputMap;
  let nullifierHash2: bigint | undefined;
  if (note2) {
    const { root: root2, path_indices, path_siblings } = pathInputs(tree, note2);
    if (root2 !== root) throw new Error("both notes must be proven under the same root");
    nullifierHash2 = note2.secrets.nullifierHash;
    inputs = {
      ...first,
      amount_2: dec(amount2),
      nullifier_2: dec(note2.secrets.nullifier),
      secret_2: dec(note2.secrets.secret),
      path_indices_2: path_indices,
      path_siblings_2: path_siblings,
      ...change_,
      ...publicInputMap(SPEND2_PUBLIC, spend2PublicValues(args, nullifierHash2)),
    };
  } else {
    inputs = { ...first, ...change_, ...publicInputMap(SPEND_PUBLIC, spendPublicValues(args)) };
  }
  return {
    circuit: note2 ? "spend2" : "spend",
    inputs,
    args,
    ...(nullifierHash2 !== undefined && { nullifierHash2 }),
    changeCiphertext: await encryptNote(keys.viewingKey, changeData),
    outCiphertext,
    created,
  };
}

/**
 * Redeems a position or batch ticket under `terms`: payout =
 * floor(x * num / den), minus `fee` for the relayer, lands in a hidden
 * balance note of `terms.assetOut` at `outIndex`.
 */
export async function buildRedeem(p: {
  keys: Keys;
  note: OwnedNote;
  tree: MerkleTree;
  terms: RedeemTerms;
  fee: bigint;
  relayer: Address;
  outIndex: number;
}): Promise<RedeemPlan> {
  const { keys, note, tree, terms, fee } = p;
  if (note.spent) throw new Error("note already spent");
  const assetOut = terms.assetOut ?? ASSET.USDC;
  let kind: bigint, id: bigint, x: bigint, side: bigint;
  if (note.data.kind === "position") {
    ({ market: id, side, stake: x } = note.data);
    kind = TAG.POSITION;
    if (!terms.anySide && side !== terms.requiredSide) throw new Error("losing side");
  } else if (note.data.kind === "ticket") {
    ({ batch: id, amountIn: x } = note.data);
    kind = TAG.TICKET;
    side = 0n;
  } else {
    throw new Error("only positions and tickets are redeemable");
  }
  const payout = (x * terms.num) / terms.den;
  if (fee < 0n || fee > payout) throw new Error("fee exceeds payout");

  const out = deriveNote(keys, p.outIndex);
  const outData: NoteData = { kind: "balance", index: p.outIndex, asset: assetOut, amount: payout - fee };
  const { root, ...path } = pathInputs(tree, note);
  const args: RedeemArgs = {
    root,
    nullifierHash: note.secrets.nullifierHash,
    kind,
    id,
    outCommitment: balanceLeaf(assetOut, payout - fee, out.precommitment),
    relayer: p.relayer,
    fee,
  };
  const inputs: InputMap = {
    x: dec(x),
    side: dec(side),
    nullifier: dec(note.secrets.nullifier),
    secret: dec(note.secrets.secret),
    ...path,
    payout: dec(payout),
    out_precommitment: dec(out.precommitment),
    ...publicInputMap(REDEEM_PUBLIC, redeemPublicValues(args, terms, assetOut)),
  };
  return { inputs, args, outCiphertext: await encryptNote(keys.viewingKey, outData), payout, created: [outData] };
}

// --- public inputs, in circuit order (mirrors ShieldedPool) ----------------

export const SPEND_PUBLIC = [
  "root", "nullifier_hash", "asset", "change_commitment", "public_amount", "action_type",
  "action_param1", "action_param2", "out_precommitment", "relayer", "fee", "recipient",
] as const;

/** spend's twelve, then the second note's nullifier hash. */
export const SPEND2_PUBLIC = [...SPEND_PUBLIC, "nullifier_hash_2"] as const;

export const REDEEM_PUBLIC = [
  "root", "nullifier_hash", "kind", "id", "required_side", "any_side",
  "num", "den", "asset_out", "out_commitment", "relayer", "fee",
] as const;

export const spendPublicValues = (a: SpendArgs): bigint[] => [
  a.root, a.nullifierHash, a.asset, a.changeCommitment, a.publicAmount, a.actionType,
  a.actionParam1, a.actionParam2, a.outPrecommitment, addr(a.relayer), a.fee, addr(a.recipient),
];

export const spend2PublicValues = (a: SpendArgs, nullifierHash2: bigint): bigint[] => [...spendPublicValues(a), nullifierHash2];

export const redeemPublicValues = (a: RedeemArgs, t: RedeemTerms, assetOut: bigint): bigint[] => [
  a.root, a.nullifierHash, a.kind, a.id, t.requiredSide, t.anySide ? 1n : 0n,
  t.num, t.den, assetOut, a.outCommitment, addr(a.relayer), a.fee,
];

/** The public inputs a verifier checks, as the 32-byte words bb emits. */
export const spendPublicInputs = (a: SpendArgs): Hex[] => spendPublicValues(a).map(toBytes32);
export const spend2PublicInputs = (a: SpendArgs, nullifierHash2: bigint): Hex[] =>
  spend2PublicValues(a, nullifierHash2).map(toBytes32);
export const redeemPublicInputs = (a: RedeemArgs, t: RedeemTerms, assetOut = t.assetOut ?? ASSET.USDC): Hex[] =>
  redeemPublicValues(a, t, assetOut).map(toBytes32);

function publicInputMap(names: readonly string[], values: bigint[]): InputMap {
  return Object.fromEntries(names.map((n, i) => [n, dec(values[i])]));
}
