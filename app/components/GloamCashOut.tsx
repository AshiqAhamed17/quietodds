"use client";

import { useState } from "react";
import { parseUnits } from "viem";
import { ActionStatus, useAction } from "@/components/ActionStatus";
import { usePrivateAccount } from "@/components/PrivateAccount";
import { AmountInput } from "@/components/Token";
import { GloamConnect, useGloam, usdc } from "@/components/GloamFund";

/// "To Gloam": moves part of the private QuietOdds balance into a Gloam note,
/// sealed to the user's own Gloam address (or one they paste), so it shows up in
/// their Gloam app.
export function GloamCashOut() {
  const acct = usePrivateAccount();
  const g = useGloam();
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [ticket, setTicket] = useState<string | null>(null);
  const { state, run } = useAction();

  if (!g.account) return <GloamConnect g={g} lead="Send winnings or balance into Gloam, where you can pay privately." />;
  const account = g.account;

  const cashOut = () =>
    run(async (onStep) => {
      const value = parseUnits(amount || "0", 6);
      setTicket(null);
      const r = await account.cashOut({ account: acct, amount: value, to: to.trim() || undefined, onStep });
      setTicket(r.memoTx ? null : r.ticket);
      return {
        txHash: r.shieldTx,
        summary: r.memoTx
          ? `Sent ${usdc(value)} USDC into Gloam. It shows up in your Gloam app as a received payment.`
          : `Sent ${usdc(value)} USDC into Gloam. Paste the code below into Gloam to receive it.`,
      };
    });

  return (
    <div className="form">
      <label>
        Amount to send
        <AmountInput symbol="USDC" value={amount} onChange={setAmount} />
      </label>
      <label>
        To Gloam address (empty: your own)
        <input value={to} placeholder="gloamr2.…" onChange={(e) => setTo(e.target.value)} />
      </label>
      <button className="btn primary" onClick={() => void cashOut()} disabled={state.busy}>
        {state.busy ? "Working…" : `Send ${amount || 0} USDC to Gloam`}
      </button>
      {ticket && (
        <label>
          Your Gloam code (paste it into Gloam&apos;s receive screen)
          <textarea className="mono" readOnly rows={3} value={ticket} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
      <p className="hint">
        Two relayed transactions: a private withdraw to a one-time drop address, then a Gloam deposit from it into a note
        only your Gloam address can open. Public: that QuietOdds paid this amount into Gloam. Hidden: which QuietOdds note
        paid, and whose Gloam account received it. Relayer fees apply to both steps; Gloam&apos;s deposit limit on Sepolia
        is 500 USDC.
      </p>
      <ActionStatus
        state={state}
        steps={{ sync: "Preparing the Gloam note", prove: "Proving in your browser", relay: "Relayer is submitting" }}
      />
    </div>
  );
}
