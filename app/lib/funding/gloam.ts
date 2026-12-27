"use client";

/// Funding from, and cashing out to, Gloam (gloam.trade) through GloamBridge.
/// One wallet signature opens the user's Gloam account (Gloam's "wallet notes",
/// the same derivation the Gloam app uses), so their notes can be found here and
/// a cash-out lands in their own Gloam address. The SDK (snarkjs, a few MB of
/// proving keys from gloam.trade) is imported only when the user opens this.
///
/// Reads: Gloam's history comes from the relayer's /gloam-snapshot (cached, root-checked),
/// newer blocks through the app's Anon-RPC client. Proving keys and relays: the
/// Gloam SDK fetches the keys from gloam.trade; our relayer sends the calls.

import { parseAbi, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from "viem";
import { ASSET, gloamCashOutBody, gloamFundBody, type GloamIntoGloam, type GloamIntoQuietOdds, type GloamUnshield } from "@quietodds/lib";
import { CHAIN, DEPLOYMENT, RELAYER_URL } from "@/lib/contract";
import { relayer, privateSpend, type Account as PrivateAccount, type Step } from "@/lib/private";
import type { FundingSource, ShieldNote, SourceBalance } from "./types";

type Wallet = WalletClient<Transport, Chain, Account>;
type Sdk = typeof import("@gloamtrade/sdk");

export const GLOAM_APP_URL = "https://www.gloam.trade";
/// The Gloam tabs only show on a chain with Gloam (deposit/page.tsx), so these are set wherever they're used.
const { vault: VAULT, bridge: BRIDGE, vaultDeployBlock: VAULT_DEPLOY_BLOCK } = DEPLOYMENT.gloam ?? ({} as NonNullable<typeof DEPLOYMENT.gloam>);
const USDC = DEPLOYMENT.usdc;
const TICKETS_KEY = "quietodds:gloam-tickets";

const bridgeAbi = parseAbi([
  "struct IntoQuietOdds { uint256 amount; uint256 precommitment; bytes ciphertext; address relayer; uint256 fee; }",
  "struct IntoGloam { uint256 amount; bytes32 commitment; address relayer; uint256 fee; }",
  "function saltIntoQuietOdds(IntoQuietOdds p) pure returns (bytes32)",
  "function saltIntoGloam(IntoGloam p) pure returns (bytes32)",
  "function dropAddress(bytes32 salt) view returns (address)",
]);

/// One of the user's Gloam USDC notes.
export interface GloamNote {
  commitment: Hex;
  secret: Hex;
  amount: bigint;
}

interface Prepared {
  input: GloamNote;
  into: GloamIntoQuietOdds;
  unshield?: GloamUnshield;
}

export interface GloamAccount extends FundingSource<Prepared> {
  /** Unspent USDC notes, largest first. Unshielding spends a whole note. */
  notes(): Promise<GloamNote[]>;
  /** What a note puts in QuietOdds: its amount less Gloam's cash-out fee and our relayer's. */
  netOf(note: GloamNote): Promise<bigint>;
  /** Picks the note to move (in full) and fixes its fee; returns what lands in QuietOdds. */
  choose(note: GloamNote): Promise<bigint>;
  /** The account's own Gloam address (receive key 0), where cash-outs land. */
  address(): Promise<string>;
  /** Re-reads the account's notes. */
  refresh(): Promise<void>;
  /** Moves `amount` of the private QuietOdds balance into a Gloam note sealed to `to` (default: own address). */
  cashOut(p: { account: PrivateAccount; amount: bigint; to?: string; onStep?: (s: Step) => void }): Promise<CashOutDone>;
}

export interface CashOutDone {
  withdrawTx: Hex;
  shieldTx: Hex;
  memoTx?: Hex;
  /** The sealed note (gloam2t.…): paste it into Gloam if the payment-board post didn't land. */
  ticket: string;
}

// --- the cached history --------------------------------------------------------

interface Snapshot {
  events: Awaited<ReturnType<Sdk["readWalletScanEvents"]>>;
  tree: unknown;
}

/// Bigints came over as strings: put back the ones the scan does arithmetic on.
function reviveEvents(e: Record<string, unknown[]>): Snapshot["events"] {
  const big = (v: unknown) => (v === undefined || v === null ? v : BigInt(v as string));
  const rows = (k: string, f: (r: Record<string, unknown>) => Record<string, unknown>) => (e[k] ?? []).map((r) => f(r as Record<string, unknown>));
  return {
    shields: rows("shields", (r) => ({ ...r, amount: big(r.amount), block: big(r.block) })),
    transfers: rows("transfers", (r) => ({ ...r, block: big(r.block) })),
    unshields: rows("unshields", (r) => ({ ...r, amount: big(r.amount), block: big(r.block) })),
    memos: rows("memos", (r) => ({ ...r, block: big(r.block) })),
    sealedSwaps: rows("sealedSwaps", (r) => ({ ...r, block: big(r.block) })),
    toBlock: BigInt(e.toBlock as unknown as string),
  } as never;
}

/// Events from the snapshot plus the blocks after it (overlapping a little), with duplicates dropped.
function mergeEvents(a: Snapshot["events"], b: Snapshot["events"]): Snapshot["events"] {
  const key = (r: { tx?: Hex | null; logIndex?: number; commitment?: Hex; nullifier?: Hex }) =>
    `${r.tx ?? ""}:${r.logIndex ?? ""}:${r.commitment ?? ""}:${r.nullifier ?? ""}`;
  const join = <T extends object>(x: readonly T[] = [], y: readonly T[] = []) => {
    const seen = new Set(x.map((r) => key(r as never)));
    return [...x, ...y.filter((r) => !seen.has(key(r as never)))];
  };
  return {
    shields: join(a.shields, b.shields),
    transfers: join(a.transfers, b.transfers),
    unshields: join(a.unshields, b.unshields),
    memos: join(a.memos, b.memos),
    sealedSwaps: join(a.sealedSwaps, b.sealedSwaps),
    toBlock: b.toBlock > a.toBlock ? b.toBlock : a.toBlock,
  };
}

// --- opening the account ---------------------------------------------------------

let open: { owner: Address; account: GloamAccount } | null = null;

/// The open Gloam account for this wallet, if any (kept for the tab, like the QuietOdds keys).
export const openGloamAccount = (owner?: Address) => (open && owner && open.owner === owner ? open.account : null);

/// Asks the wallet for one signature (Gloam's wallet-notes message) and opens the account.
export async function connectGloam(wallet: Wallet, client: PublicClient): Promise<GloamAccount> {
  const owner = wallet.account.address;
  if (open?.owner === owner) return open.account;
  const sdk = await import("@gloamtrade/sdk");
  const signature = await wallet.signMessage({ message: sdk.walletNotesMessage(owner) });
  const keys = await sdk.walletNoteKeys(await sdk.walletRootFromSignature({ address: owner, signature }), { kind: "wallet", account: owner });
  const board = sdk.payMemoBoardFor(CHAIN.id);

  let snapshot: Snapshot | null = null;
  async function history(): Promise<Snapshot> {
    const res = await fetch(`${RELAYER_URL}/gloam-snapshot`);
    if (!res.ok) throw new Error("Couldn't load Gloam's history. Try again in a minute.");
    const body = await res.json();
    const cached = { events: reviveEvents(body.events), tree: body.tree };
    const from = cached.events.toBlock > 16n ? cached.events.toBlock - 16n : VAULT_DEPLOY_BLOCK;
    const tail = await sdk.readWalletScanEvents(client as never, { pool: VAULT, fromBlock: from, board });
    return { events: mergeEvents(cached.events, tail), tree: cached.tree };
  }

  let found: GloamNote[] = [];
  let chosen: { input: GloamNote; net: bigint; fee: bigint; relayer: Address } | null = null;
  async function refresh() {
    snapshot = await history();
    const scan = await sdk.scanWalletNotes({ keys, chainId: CHAIN.id, pool: VAULT, events: snapshot.events });
    found = scan.unspent
      .filter((n) => n.asset.toLowerCase() === USDC.toLowerCase() && n.leafIndex !== null && n.amount > 0n)
      .map((n) => ({ commitment: n.commitment, secret: n.secret, amount: n.amount }))
      .sort((x, y) => (x.amount > y.amount ? -1 : 1));
  }
  await refresh();

  const fees = async () => {
    const q = await relayer.quote();
    if (!q.fees.gloamFund || !q.fees.gloamCashOut) throw new Error("The relayer doesn't support Gloam yet");
    return { relayer: q.relayer, fund: BigInt(q.fees.gloamFund.usdc), cashOut: BigInt(q.fees.gloamCashOut.usdc) };
  };
  const cashOutBps = () => sdk.readCashOutFeeBps(client as never, VAULT);
  const netOf = async (n: GloamNote) => n.amount - sdk.cashOutFee(n.amount, await cashOutBps()) - (await fees()).fund;
  const drop = async (fn: "saltIntoQuietOdds" | "saltIntoGloam", p: GloamIntoQuietOdds | GloamIntoGloam) =>
    client.readContract({
      address: BRIDGE, abi: bridgeAbi, functionName: "dropAddress",
      args: [await client.readContract({ address: BRIDGE, abi: bridgeAbi, functionName: fn, args: [p as never] })],
    });
  // A spend's Merkle path: the snapshot's leaves (root-checked by the SDK) plus newer blocks.
  const pathFor = async (commitment: Hex) => {
    const tree = sdk.createTreeSync(client as never, { pool: VAULT, fromBlock: VAULT_DEPLOY_BLOCK, seed: async () => snapshot?.tree ?? null });
    const path = await tree.pathForCommitment(commitment);
    if (!path) throw new Error("That Gloam note isn't in the vault's tree yet. Try again in a minute.");
    return path;
  };

  const account: GloamAccount = {
    id: "gloam",
    label: "Gloam",
    asset: ASSET.USDC,
    notes: async () => found,
    netOf,
    async choose(n) {
      const f = await fees();
      const net = n.amount - sdk.cashOutFee(n.amount, await cashOutBps()) - f.fund;
      if (net <= 0n) throw new Error("That note is smaller than the fees");
      chosen = { input: n, net, fee: f.fund, relayer: f.relayer };
      return net;
    },
    address: async () => (await keys.receiveKey(0)).tag,
    refresh,

    async balance(): Promise<SourceBalance> {
      return { available: found.reduce((s, n) => s + n.amount, 0n), pending: 0n };
    },

    // fundFrom checks amount + this against the balance; the note picked in prepare covers both.
    quoteFee: async (amount) => (await fees()).fund + sdk.cashOutFee(amount, await cashOutBps()),

    async prepare(note: ShieldNote): Promise<Prepared> {
      // Unshielding spends a whole note: the one chosen, at the fee quoted then.
      if (!chosen || chosen.net !== note.amount) throw new Error("Pick one of your Gloam notes: each moves in full");
      const c = chosen;
      return { input: c.input, into: { amount: c.net, precommitment: note.precommitment, ciphertext: note.ciphertext, relayer: c.relayer, fee: c.fee } };
    },

    async prove(p: Prepared): Promise<Prepared> {
      const to = await drop("saltIntoQuietOdds", p.into);
      const exit = await sdk.buildUnshieldIntent({
        chainId: CHAIN.id, poolAddress: VAULT, secretHex: p.input.secret, amountWei: p.input.amount, asset: USDC, to,
        path: await pathFor(p.input.commitment),
        prove: sdk.artifactProver(sdk.circuitArtifactUrls("unshield", CHAIN.id)),
      });
      const [proof, root, nullifier] = exit.exec.args as [Hex, Hex, Hex];
      return { ...p, unshield: { proof, root, nullifier, amount: p.input.amount } };
    },

    async submit(p: Prepared): Promise<Hex> {
      if (!p.unshield) throw new Error("Prove first");
      const res = await relayer.gloamFund(gloamFundBody(p.unshield, p.into));
      if (res.status !== "success") throw new Error(`Transaction reverted: ${res.txHash}`);
      found = found.filter((n) => n.commitment !== p.input.commitment);
      return res.txHash;
    },

    async cashOut({ account, amount, to, onStep }) {
      if (amount <= 0n) throw new Error("Enter an amount");
      onStep?.("sync");
      const f = await fees();
      const live = await sdk.assertDepositWithinLiveLimit(client as never, CHAIN.id, USDC, amount, VAULT).catch((e: Error) => {
        throw new Error(`Gloam won't take that deposit: ${e.message}`);
      });
      void live;
      const tag = to ?? (await keys.receiveKey(0)).tag;
      // The new Gloam note. Seal it to the Gloam address before any money moves, and keep
      // the ticket: whatever fails later, it opens in Gloam.
      const note = await sdk.makeBoundNotePoseidon(amount, USDC);
      const ticket = await sdk.sealToReceiveTag(
        sdk.encodeNotePackage({ pool: VAULT, asset: USDC, amountWei: amount.toString(), secret: note.secret as Hex, commitment: note.commitment as Hex, chainId: CHAIN.id, note: "from QuietOdds" }),
        tag,
      );
      saveTicket(note.commitment as Hex, ticket);
      const into: GloamIntoGloam = { amount, commitment: note.commitment as Hex, relayer: f.relayer, fee: f.cashOut };
      const target = await drop("saltIntoGloam", into);

      onStep?.("prove");
      const { proofBytes } = await sdk.artifactProver(sdk.circuitArtifactUrls("shield", CHAIN.id))({
        commitment: note.commitmentField.toString(), amount: amount.toString(), asset: BigInt(USDC).toString(), secret: note.secretField.toString(),
      } as never);
      // A private QuietOdds withdraw of amount + fee to the drop (proves the spend too).
      const w = await privateSpend({ account, asset: ASSET.USDC, amount: amount + f.cashOut, action: { type: "withdraw", recipient: target }, onStep });
      onStep?.("relay");
      const res = await relayer.gloamCashOut(gloamCashOutBody(into, proofBytes as Hex, ticket));
      if (res.status !== "success") throw new Error(`Gloam deposit reverted: ${res.txHash}. Your funds wait at ${target}; try again.`);
      return { withdrawTx: w.txHash, shieldTx: res.txHash, memoTx: res.memoTxHash, ticket };
    },
  };
  open = { owner, account };
  return account;
}

/// Sealed cash-out tickets, kept in this browser until Gloam has the note (only the
/// user's Gloam address can open them).
function saveTicket(commitment: Hex, ticket: string) {
  try {
    const all = JSON.parse(localStorage.getItem(TICKETS_KEY) ?? "{}");
    localStorage.setItem(TICKETS_KEY, JSON.stringify({ ...all, [commitment]: { ticket, at: Date.now() } }));
  } catch {
    // private mode: the ticket is still shown on screen
  }
}
