"use client";

import { useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { useWalletClient } from "wagmi";
import { ActionStatus, useAction } from "@/components/ActionStatus";
import { usePrivateAccount } from "@/components/PrivateAccount";
import { AmountInput } from "@/components/Token";
import { DEPLOYMENT, explorerAddress } from "@/lib/contract";
import { fundFrom } from "@/lib/funding";
import { PP_APP_URL, connectPrivacyPools, type PrivacyPoolsSource } from "@/lib/funding/privacyPools";

const usdc = (v: bigint) => Number(formatUnits(v, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 });

interface Loaded {
  source: PrivacyPoolsSource;
  registered: boolean;
  available: bigint;
  pending: bigint;
  fee: bigint;
}

/// "From Privacy Pools": moves approved Privacy Pools USDC into a new private
/// QuietOdds balance in one relayed transaction.
export function PrivacyPoolsFund() {
  const acct = usePrivateAccount();
  const { data: wallet } = useWalletClient();
  const [pp, setPp] = useState<Loaded | null>(null);
  const [amount, setAmount] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state, run } = useAction();

  const load = async (source: PrivacyPoolsSource) => {
    const [registered, notes, fee] = await Promise.all([source.registered(), source.notes(), source.quoteFee(0n)]);
    const sum = (s: string) => notes.filter((n) => n.status === s).reduce((t, n) => t + BigInt(n.value), 0n);
    setPp({ source, registered, available: sum("ACTIVE"), pending: sum("PENDING"), fee });
  };

  const attempt = async (fn: () => Promise<void>, fallback: string) => {
    setLoading(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message.split("\n")[0] : fallback);
    } finally {
      setLoading(false);
    }
  };

  const connect = () =>
    attempt(async () => {
      if (!wallet) throw new Error("Connect your wallet first");
      await load(await connectPrivacyPools(wallet as never));
    }, "Couldn't open Privacy Pools");

  const refresh = () =>
    attempt(async () => {
      if (pp) await load(pp.source);
    }, "Couldn't read your notes");

  const fund = () =>
    run(async (onStep) => {
      if (!pp) throw new Error("Open Privacy Pools first");
      const value = parseUnits(amount || "0", 6);
      const r = await fundFrom({ source: pp.source, account: acct, amount: value, onStep });
      void refresh();
      return { txHash: r.txHash, summary: `Moved ${usdc(value)} USDC from Privacy Pools into your private balance (relayer fee ${usdc(pp.fee)}).` };
    });

  if (!pp) {
    return (
      <div className="form">
        <p className="hint">
          Already hold USDC in Privacy Pools? Move it here without it touching a public address. Your wallet signs once
          to open your Privacy Pools account in this tab; its keys are never stored.
        </p>
        <button className="btn primary" onClick={() => void connect()} disabled={loading}>
          {loading ? "Opening Privacy Pools…" : "Open my Privacy Pools account"}
        </button>
        {loading && <p className="hint">Finding your notes can take a minute.</p>}
        {error && <p className="field-error">{error}</p>}
        <a className="doclink" href={PP_APP_URL} target="_blank" rel="noreferrer">
          No Privacy Pools funds yet? Deposit at privacypools.com ↗
        </a>
      </div>
    );
  }

  const max = pp.available > pp.fee ? pp.available - pp.fee : 0n;
  return (
    <div className="form">
      <div className="kv">
        <span>Approved, ready to move</span>
        <b className="mono">{usdc(pp.available)} USDC</b>
      </div>
      {pp.pending > 0n && (
        <div className="kv">
          <span>Waiting for approval</span>
          <b className="mono">{usdc(pp.pending)} USDC</b>
        </div>
      )}
      {!pp.registered && pp.available === 0n && pp.pending === 0n && (
        <p className="hint">No Privacy Pools account for this wallet yet. Deposit at privacypools.com first.</p>
      )}
      {pp.pending > 0n && (
        <p className="hint">
          New Privacy Pools deposits are reviewed by their Association Set Provider before they can be spent. It&apos;s
          often within an hour, but can take up to 7 days.
        </p>
      )}
      <label>
        Amount to move
        <AmountInput symbol="USDC" value={amount} placeholder={usdc(max)} onChange={setAmount} />
      </label>
      <button className="btn primary" onClick={() => void fund()} disabled={state.busy || max === 0n}>
        {state.busy ? "Working…" : `Move ${amount || 0} USDC into QuietOdds`}
      </button>
      <button className="btn" onClick={() => void refresh()} disabled={loading || state.busy}>
        {loading ? "Checking…" : "Check again"}
      </button>
      {error && <p className="field-error">{error}</p>}
      <p className="hint">
        Relayer fee {usdc(pp.fee)} USDC, taken from the Privacy Pools note. Public: that some approved Privacy Pools note
        paid in, and how much. Hidden: which note, your wallet, and who owns the QuietOdds balance. One note must cover
        the amount plus the fee; the rest stays in Privacy Pools as change.
      </p>
      <a className="doclink mono" href={explorerAddress(DEPLOYMENT.privacyPools!.depositor)} target="_blank" rel="noreferrer">
        PrivacyPoolsDepositor ↗
      </a>
      <ActionStatus
        state={state}
        steps={{
          sync: "Checking your Privacy Pools notes",
          prove: "Proving in your browser (the first time downloads the proving keys, tens of MB)",
          relay: "Relayer is submitting",
        }}
      />
    </div>
  );
}
