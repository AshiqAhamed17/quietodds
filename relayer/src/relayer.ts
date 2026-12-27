// The relayer pays gas for spends and redeems, so a user's wallet never
// appears next to their bets. It is untrusted: the proof binds its address
// and fee, so it can only submit a call exactly as the user built it, or
// refuse. Everything here is about refusing early and cheaply.
import {
  BaseError, ContractFunctionRevertedError, parseAbi, stringToHex, zeroAddress, type Account, type Address, type Chain,
  type Hex, type PublicClient, type Transport, type WalletClient,
} from "viem";
import {
  ACTION, ASSET, TAG, batchSwapperAbi, decodeFundingData, gloamBridgeAbi, marketsAbi, privacyPoolsDepositorAbi, redeemPublicInputs,
  shieldedPoolAbi, spend2PublicInputs, spendPublicInputs, ticketTerms, type PpNoteData, type PpTransactProof, type RedeemArgs,
  type RedeemTerms, type SpendArgs, type GloamIntoGloam, type GloamIntoQuietOdds, type GloamUnshield,
} from "@quietodds/lib";
import type { CircuitName, Prover } from "@quietodds/lib/prover";
import type { FeePolicy } from "./config.ts";

export class RelayError extends Error {
  constructor(public status: 400 | 409 | 500 | 503, message: string) {
    super(message);
  }
}

export interface SpendRequest {
  args: SpendArgs;
  /** A second input note (spend2 proof). */
  nullifierHash2?: bigint;
  proof: Hex;
  changeCiphertext: Hex;
  outCiphertext: Hex;
}

export interface RedeemRequest {
  args: RedeemArgs;
  proof: Hex;
  outCiphertext: Hex;
}

/** A Privacy Pools v2 withdrawal into a new QuietOdds note (PrivacyPoolsDepositor.fund). */
export interface PpFundRequest {
  proof: PpTransactProof;
  /** encodeFundingData(...): bound into the proof's context. */
  data: Hex;
  noteData: PpNoteData[];
}

export interface GloamFundRequest {
  unshield: GloamUnshield;
  into: GloamIntoQuietOdds;
}

export interface GloamCashOutRequest {
  into: GloamIntoGloam;
  shieldProof: Hex;
  /** The new Gloam note sealed to the user's Gloam address (gloam2t.…), for the payment board. */
  ticket: string;
}

export interface RelayResult {
  txHash: Hex;
  status: "success" | "reverted";
  blockNumber: string;
  gasUsed: string;
}

export interface Quote {
  relayer: Address;
  chainId: number;
  gasPrice: string;
  validForSeconds: number;
  /** Minimum fee per call kind, in the asset's base units. */
  fees: {
    withdraw: { usdc: string; weth: string };
    bet: { usdc: string };
    batchJoin: { usdc: string; weth: string };
    /** Ticket redeems pay in the batch's output asset. */
    redeem: { usdc: string; weth: string };
    /** Funding from Privacy Pools; taken out of the withdrawn USDC. */
    ppFund: { usdc: string };
    /** Funding from Gloam and cashing out to it; taken out of the moved USDC. */
    gloamFund: { usdc: string };
    gloamCashOut: { usdc: string };
  };
}

/** Pool backups are a few hundred bytes; cap them so calldata stays cheap. */
const MAX_CIPHERTEXT_BYTES = 1024;
const QUOTE_TTL_MS = 15_000;

/** Sealed Gloam tickets are a few KB (ML-KEM-768 + P-256); cap them. */
const MAX_TICKET_CHARS = 16_384;
const payMemoAbi = parseAbi(["function postMemo(bytes32 paymentCommitment, bytes memo)"]);

const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);

export interface RelayerDeps {
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain, Account>;
  prover: Prover;
  pool: Address;
  markets: Address;
  ethUsdFeed?: Address;
  /** PrivacyPoolsDepositor. Unset: POST /pp-fund is off. */
  ppDepositor?: Address;
  /** GloamBridge and Gloam's payment board. Unset: the Gloam routes are off. */
  gloam?: { bridge: Address; board: Address };
  fees: FeePolicy;
  log?: (line: string) => void;
}

export function createRelayer(d: RelayerDeps) {
  const account = d.walletClient.account;
  const log = d.log ?? ((line: string) => console.log(line));
  /** Calls being submitted, keyed by what makes them single-use (nullifier, new note). */
  const inFlight = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();
  let cached: { at: number; quote: Quote; raw: Record<string, bigint> } | undefined;

  async function gasPrice() {
    const block = await d.publicClient.getBlock();
    return (block.baseFeePerGas ?? 0n) * 2n + d.fees.priorityFee;
  }

  async function ethUsd8(): Promise<bigint> {
    if (d.ethUsdFeed) {
      try {
        const [, answer] = await d.publicClient.readContract({ address: d.ethUsdFeed, abi: feedAbi, functionName: "latestRoundData" });
        if (answer > 0n) return answer;
      } catch {
        // fall through to the fallback price
      }
    }
    return d.fees.ethUsdFallback * 10n ** 8n;
  }

  async function quoteRaw() {
    if (cached && Date.now() - cached.at < QUOTE_TTL_MS) return cached;
    const [price, usd] = await Promise.all([gasPrice(), ethUsd8()]);
    const wei = (gas: bigint) => (gas * price * d.fees.marginBps) / 10_000n;
    const usdc = (gas: bigint) => clamp((wei(gas) * usd) / 10n ** 20n, d.fees.minUsdc, d.fees.maxUsdc); // wei * $/ETH(8dp) -> USDC(6dp)
    const weth = (gas: bigint) => clamp(wei(gas), d.fees.minWeth, d.fees.maxWeth);
    const raw = {
      withdrawUsdc: usdc(d.fees.spendGas),
      withdrawWeth: weth(d.fees.spendGas),
      betUsdc: usdc(d.fees.spendGas),
      joinUsdc: usdc(d.fees.spendGas),
      joinWeth: weth(d.fees.spendGas),
      redeemUsdc: usdc(d.fees.redeemGas),
      redeemWeth: weth(d.fees.redeemGas),
      ppFundUsdc: usdc(d.fees.ppFundGas),
      gloamFundUsdc: usdc(d.fees.gloamFundGas),
      gloamCashOutUsdc: usdc(d.fees.gloamCashOutGas),
    };
    const quote: Quote = {
      relayer: account.address,
      chainId: d.walletClient.chain.id,
      gasPrice: price.toString(),
      validForSeconds: QUOTE_TTL_MS / 1000,
      fees: {
        withdraw: { usdc: raw.withdrawUsdc.toString(), weth: raw.withdrawWeth.toString() },
        bet: { usdc: raw.betUsdc.toString() },
        batchJoin: { usdc: raw.joinUsdc.toString(), weth: raw.joinWeth.toString() },
        redeem: { usdc: raw.redeemUsdc.toString(), weth: raw.redeemWeth.toString() },
        ppFund: { usdc: raw.ppFundUsdc.toString() },
        gloamFund: { usdc: raw.gloamFundUsdc.toString() },
        gloamCashOut: { usdc: raw.gloamCashOutUsdc.toString() },
      },
    };
    cached = { at: Date.now(), quote, raw };
    return cached;
  }

  let batches: Address | undefined;
  async function batchSwapper(): Promise<Address> {
    batches ??= await d.publicClient.readContract({ address: d.pool, abi: shieldedPoolAbi, functionName: "batches" });
    return batches;
  }

  async function requireFee(fee: bigint, key: string) {
    const { raw } = await quoteRaw();
    const min = (raw[key] * d.fees.toleranceBps) / 10_000n;
    if (fee < min) throw new RelayError(400, `fee too low: need at least ${min}`);
  }

  function checkCommon(relayer: Address, ciphertexts: Hex[]) {
    if (relayer.toLowerCase() !== account.address.toLowerCase()) {
      throw new RelayError(400, `proof names relayer ${relayer}, this relayer is ${account.address}`);
    }
    for (const c of ciphertexts) {
      if ((c.length - 2) / 2 > MAX_CIPHERTEXT_BYTES) throw new RelayError(400, "ciphertext too large");
    }
  }

  async function checkState(root: bigint, nullifierHash: bigint) {
    if (inFlight.has(`n:${nullifierHash}`)) throw new RelayError(409, "this note is already being spent");
    const [known, spent] = await Promise.all([
      d.publicClient.readContract({ address: d.pool, abi: shieldedPoolAbi, functionName: "isKnownRoot", args: [root] }),
      d.publicClient.readContract({ address: d.pool, abi: shieldedPoolAbi, functionName: "nullified", args: [nullifierHash] }),
    ]);
    if (spent) throw new RelayError(409, "note already spent");
    if (!known) throw new RelayError(409, "unknown or expired root: rebuild the proof from a fresh tree");
  }

  async function verify(circuit: CircuitName, proof: Hex, publicInputs: Hex[]) {
    if (!(await d.prover.verify(circuit, proof, publicInputs))) throw new RelayError(400, "invalid proof");
  }

  /** Serialized so nonces never collide; one transaction at a time. */
  function send(
    label: string,
    key: string,
    call: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] },
  ) {
    inFlight.add(key);
    const job = queue.then(async (): Promise<RelayResult> => {
      const request = { ...call, account } as const;
      try {
        // A revert here costs nothing; on chain it would cost the relayer gas.
        await d.publicClient.simulateContract(request as never);
        // The node's estimate, never a local one: Sepolia's gas schedule
        // prices storage and code far above what Foundry/viem assume.
        const gas = await d.publicClient.estimateContractGas(request as never);
        const tip = d.fees.priorityFee;
        const block = await d.publicClient.getBlock();
        const hash = await d.walletClient.writeContract(<never>{
          ...(request as object),
          gas: (gas * 12n) / 10n,
          maxPriorityFeePerGas: tip,
          maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + tip,
        });
        const receipt = await d.publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
        log(`${label} ${hash} ${receipt.status} gas=${receipt.gasUsed}`);
        return {
          txHash: hash,
          status: receipt.status,
          blockNumber: receipt.blockNumber.toString(),
          gasUsed: receipt.gasUsed.toString(),
        };
      } catch (e) {
        throw toRelayError(e);
      } finally {
        inFlight.delete(key);
      }
    });
    queue = job.catch(() => undefined);
    return job;
  }

  return {
    address: account.address,

    async quote(): Promise<Quote> {
      return (await quoteRaw()).quote;
    },

    async spend(r: SpendRequest): Promise<RelayResult> {
      const a = r.args;
      checkCommon(a.relayer, [r.changeCiphertext, r.outCiphertext]);
      if (a.asset !== ASSET.USDC && a.asset !== ASSET.WETH) throw new RelayError(400, "unknown asset");
      let feeKey: string;
      if (a.actionType === ACTION.WITHDRAW) {
        if (a.recipient === zeroAddress) throw new RelayError(400, "withdraw needs a recipient");
        feeKey = a.asset === ASSET.USDC ? "withdrawUsdc" : "withdrawWeth";
      } else if (a.actionType === ACTION.BET) {
        if (a.asset !== ASSET.USDC) throw new RelayError(400, "bets are USDC only");
        feeKey = "betUsdc";
      } else if (a.actionType === ACTION.BATCH_JOIN) {
        feeKey = a.asset === ASSET.USDC ? "joinUsdc" : "joinWeth";
      } else {
        throw new RelayError(400, "unsupported action");
      }
      await requireFee(a.fee, feeKey);
      await checkState(a.root, a.nullifierHash);
      const label = a.actionType === ACTION.BET ? "bet" : a.actionType === ACTION.BATCH_JOIN ? "join" : "withdraw";
      const cts = [r.changeCiphertext, r.outCiphertext] as const;
      const n2 = r.nullifierHash2;
      if (n2 === undefined) {
        await verify("spend", r.proof, spendPublicInputs(a));
        return send(label, `n:${a.nullifierHash}`, {
          address: d.pool, abi: shieldedPoolAbi, functionName: "spend", args: [a, r.proof, ...cts],
        });
      }
      // Two notes: the same fee (one proof, one extra nullifier write), both notes checked.
      if (n2 === a.nullifierHash) throw new RelayError(400, "the two notes must differ");
      await checkState(a.root, n2);
      await verify("spend2", r.proof, spend2PublicInputs(a, n2));
      inFlight.add(`n:${n2}`);
      return send(`${label} (2 notes)`, `n:${a.nullifierHash}`, {
        address: d.pool, abi: shieldedPoolAbi, functionName: "spend2", args: [a, n2, r.proof, ...cts],
      }).finally(() => inFlight.delete(`n:${n2}`));
    },

    async redeem(r: RedeemRequest): Promise<RelayResult> {
      const a = r.args;
      checkCommon(a.relayer, [r.outCiphertext]);
      if (a.kind !== TAG.POSITION && a.kind !== TAG.TICKET) throw new RelayError(400, "unsupported redeem kind");
      let terms: RedeemTerms;
      if (a.kind === TAG.POSITION) {
        try {
          const [num, den, requiredSide, anySide] = await d.publicClient.readContract({
            address: d.markets, abi: marketsAbi, functionName: "redeemTerms", args: [a.id],
          });
          terms = { num, den, requiredSide: BigInt(requiredSide), anySide };
        } catch {
          throw new RelayError(409, "market is not resolved yet");
        }
      } else {
        try {
          const [num, den, assetOut] = await d.publicClient.readContract({
            address: await batchSwapper(), abi: batchSwapperAbi, functionName: "redeemTerms", args: [a.id],
          });
          terms = ticketTerms(num, den, assetOut);
        } catch {
          throw new RelayError(409, "batch has not executed yet");
        }
      }
      await requireFee(a.fee, terms.assetOut === ASSET.WETH ? "redeemWeth" : "redeemUsdc");
      await checkState(a.root, a.nullifierHash);
      await verify("redeem", r.proof, redeemPublicInputs(a, terms));
      return send("redeem", `n:${a.nullifierHash}`, {
        address: d.pool,
        abi: shieldedPoolAbi,
        functionName: "redeem",
        args: [a, r.proof, r.outCiphertext],
      });
    },

    /**
     * Withdraws a Privacy Pools note straight into a new QuietOdds note. The
     * Groth16 proof isn't checked here: the simulation runs PoolVault's own
     * verifier for free, and it reverts before we pay gas if anything is off.
     */
    async ppFund(r: PpFundRequest): Promise<RelayResult> {
      if (!d.ppDepositor) throw new RelayError(503, "Privacy Pools funding is not enabled on this relayer");
      let f: ReturnType<typeof decodeFundingData>;
      try {
        f = decodeFundingData(r.data);
      } catch {
        throw new RelayError(400, "data is not abi.encode(precommitment, ciphertext, relayer, fee)");
      }
      // Self-submit (relayer 0) goes straight from the user's wallet, never through us.
      checkCommon(f.relayer, [f.ciphertext]);
      await requireFee(f.fee, "ppFundUsdc");
      const key = `pc:${f.precommitment}`;
      if (inFlight.has(key)) throw new RelayError(409, "this deposit is already being submitted");
      return send("pp-fund", key, {
        address: d.ppDepositor,
        abi: privacyPoolsDepositorAbi,
        functionName: "fund",
        args: [r.proof, r.data, r.noteData],
      });
    },

    /**
     * A Gloam note into a new QuietOdds note, in one GloamBridge call. Like
     * /pp-fund, the proof isn't checked here: the simulation runs Gloam's verifier.
     */
    async gloamFund(r: GloamFundRequest): Promise<RelayResult> {
      if (!d.gloam) throw new RelayError(503, "Gloam funding is not enabled on this relayer");
      // The bridge pays `fee` to `into.relayer`, whoever sends it: only take it if it's us.
      checkCommon(r.into.relayer, [r.into.ciphertext]);
      await requireFee(r.into.fee, "gloamFundUsdc");
      const key = `gl:${r.into.precommitment}`;
      if (inFlight.has(key)) throw new RelayError(409, "this deposit is already being submitted");
      return send("gloam-fund", key, {
        address: d.gloam.bridge,
        abi: gloamBridgeAbi,
        functionName: "fundFromGloam",
        args: [r.unshield, r.into],
      });
    },

    /**
     * Collects a cash-out drop into a Gloam note, then posts the note's sealed
     * ticket on Gloam's payment board so the user's Gloam app finds it. The drop
     * must already hold the QuietOdds withdraw (POST /spend first).
     */
    async gloamCashOut(r: GloamCashOutRequest): Promise<RelayResult & { memoTxHash?: Hex }> {
      if (!d.gloam) throw new RelayError(503, "Gloam cash-out is not enabled on this relayer");
      checkCommon(r.into.relayer, []);
      if (!/^gloam2?t\./.test(r.ticket) || r.ticket.length > MAX_TICKET_CHARS) throw new RelayError(400, "ticket must be a sealed Gloam ticket (gloam2t.…)");
      await requireFee(r.into.fee, "gloamCashOutUsdc");
      const key = `gc:${r.into.commitment}`;
      if (inFlight.has(key)) throw new RelayError(409, "this cash-out is already being submitted");
      const res = await send("gloam-cashout", key, {
        address: d.gloam.bridge,
        abi: gloamBridgeAbi,
        functionName: "cashOutToGloam",
        args: [r.into, r.shieldProof],
      });
      if (res.status !== "success") return res;
      try {
        const memo = await send("gloam-memo", `gm:${r.into.commitment}`, {
          address: d.gloam.board,
          abi: payMemoAbi,
          functionName: "postMemo",
          args: [r.into.commitment, stringToHex(r.ticket)],
        });
        return { ...res, memoTxHash: memo.txHash };
      } catch {
        // The note is in Gloam either way; the app still holds the ticket to hand over.
        return res;
      }
    },

    async health() {
      const [block, balance] = await Promise.all([
        d.publicClient.getBlockNumber(),
        d.publicClient.getBalance({ address: account.address }),
      ]);
      return {
        ok: balance > 0n,
        relayer: account.address,
        chainId: d.walletClient.chain.id,
        pool: d.pool,
        ppDepositor: d.ppDepositor ?? null,
        gloamBridge: d.gloam?.bridge ?? null,
        block: block.toString(),
        balanceWei: balance.toString(),
        queued: inFlight.size,
      };
    },
  };
}

export type Relayer = ReturnType<typeof createRelayer>;

/** The gas cost, raised to the floor and, if there is one, lowered to the cap. */
function clamp(v: bigint, min: bigint, max?: bigint): bigint {
  if (v < min) return min;
  return max !== undefined && v > max ? max : v;
}

function toRelayError(e: unknown): RelayError {
  if (e instanceof RelayError) return e;
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    // Errors from another contract (PoolVault) aren't in our ABI: show the selector.
    if (revert) return new RelayError(409, `reverted: ${revert.data?.errorName ?? revert.reason ?? revert.signature ?? "unknown"}`);
    return new RelayError(503, `chain error: ${e.shortMessage}`);
  }
  return new RelayError(500, "internal error");
}
