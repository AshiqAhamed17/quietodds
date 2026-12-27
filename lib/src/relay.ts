// Client for the relayer's HTTP API. Bigints travel as decimal strings.
import type { Hex } from "viem";
import type { RedeemArgs, RedeemPlan, SpendArgs, SpendPlan } from "./witness.ts";
import type { GloamIntoGloam, GloamIntoQuietOdds, GloamUnshield, PpNoteData, PpTransactProof } from "./funding.ts";

export interface RelayResult {
  txHash: Hex;
  status: "success" | "reverted";
  blockNumber: string;
  gasUsed: string;
}

export interface RelayQuote {
  relayer: `0x${string}`;
  chainId: number;
  gasPrice: string;
  validForSeconds: number;
  fees: {
    withdraw: { usdc: string; weth: string };
    bet: { usdc: string };
    batchJoin: { usdc: string; weth: string };
    redeem: { usdc: string; weth: string };
    /** Missing on relayers older than /pp-fund. */
    ppFund?: { usdc: string };
    /** Missing on relayers older than the Gloam routes. */
    gloamFund?: { usdc: string };
    gloamCashOut?: { usdc: string };
  };
}

const strings = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));

/** POST /spend body; with `nullifierHash2` (a two-note plan) the relayer calls spend2. */
export const spendBody = (
  plan: Pick<SpendPlan, "args" | "changeCiphertext" | "outCiphertext" | "nullifierHash2">,
  proof: Hex,
) => ({
  args: strings<SpendArgs>(plan.args),
  ...(plan.nullifierHash2 !== undefined && { nullifierHash2: plan.nullifierHash2.toString() }),
  proof,
  changeCiphertext: plan.changeCiphertext,
  outCiphertext: plan.outCiphertext,
});

export const redeemBody = (plan: Pick<RedeemPlan, "args" | "outCiphertext">, proof: Hex) => ({
  args: strings<RedeemArgs>(plan.args),
  proof,
  outCiphertext: plan.outCiphertext,
});

const dec = (v: bigint) => v.toString();

/** POST /pp-fund body: the Privacy Pools proof plus the bound funding data. */
export const ppFundBody = (proof: PpTransactProof, data: Hex, noteData: readonly PpNoteData[]) => ({
  proof: {
    pA: proof.pA.map(dec),
    pB: proof.pB.map((row) => row.map(dec)),
    pC: proof.pC.map(dec),
    pubSignals: proof.pubSignals.map((row) => row.map(dec)),
  },
  data,
  noteData: noteData.map((n) => ({ hint: n.hint, data: n.data })),
});

/** POST /gloam-fund body: a Gloam unshield to the drop for `into`. */
export const gloamFundBody = (unshield: GloamUnshield, into: GloamIntoQuietOdds) => ({
  unshield: strings(unshield),
  into: strings(into),
});

/**
 * POST /gloam-cashout body. `ticket` is the new Gloam note sealed to the user's
 * Gloam address (gloam2t.…), posted on Gloam's payment board after the shield.
 */
export const gloamCashOutBody = (into: GloamIntoGloam, shieldProof: Hex, ticket: string) => ({
  into: strings(into),
  shieldProof,
  ticket,
});

export interface GloamCashOutResult extends RelayResult {
  /** The payment-board post; missing if it failed (the ticket can still be handed over). */
  memoTxHash?: Hex;
}

export class RelayerHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit, fetchFn: typeof fetch = fetch): Promise<T> {
  const res = await fetchFn(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new RelayerHttpError(res.status, (body as { error?: string }).error ?? res.statusText);
  return body as T;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const relayerApi = (baseUrl: string, fetchFn: typeof fetch = fetch) => ({
  quote: () => call<RelayQuote>(`${baseUrl}/fee-quote`, undefined, fetchFn),
  health: () => call<Record<string, unknown>>(`${baseUrl}/health`, undefined, fetchFn),
  spend: (body: ReturnType<typeof spendBody>) => call<RelayResult>(`${baseUrl}/spend`, post(body), fetchFn),
  redeem: (body: ReturnType<typeof redeemBody>) => call<RelayResult>(`${baseUrl}/redeem`, post(body), fetchFn),
  ppFund: (body: ReturnType<typeof ppFundBody>) => call<RelayResult>(`${baseUrl}/pp-fund`, post(body), fetchFn),
  gloamFund: (body: ReturnType<typeof gloamFundBody>) => call<RelayResult>(`${baseUrl}/gloam-fund`, post(body), fetchFn),
  gloamCashOut: (body: ReturnType<typeof gloamCashOutBody>) =>
    call<GloamCashOutResult>(`${baseUrl}/gloam-cashout`, post(body), fetchFn),
});
