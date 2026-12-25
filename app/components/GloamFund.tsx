"use client";

import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { usePublicClient, useWalletClient } from "wagmi";
import { ActionStatus, useAction } from "@/components/ActionStatus";
import { usePrivateAccount } from "@/components/PrivateAccount";
import { DEPLOYMENT, explorerAddress } from "@/lib/contract";
import { fundFrom } from "@/lib/funding";
import { GLOAM_APP_URL, connectGloam, openGloamAccount, type GloamAccount, type GloamNote } from "@/lib/funding/gloam";

export const usdc = (v: bigint) => Number(formatUnits(v, 6)).toLocaleString("en-US", { maximumFractionDigits: 3 });

/// Opens the user's Gloam account (one signature) for either Gloam panel.
export function useGloam() {
  const { data: wallet } = useWalletClient();
  const client = usePublicClient();
  const [account, setAccount] = useState<GloamAccount | null>(() => openGloamAccount(wallet?.account.address));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      if (!wallet || !client) throw new Error("Connect your wallet first");
      setAccount(await connectGloam(wallet as never, client as never));
    }, "Couldn't open Gloam");
  return { account: account ?? openGloamAccount(wallet?.account.address), connect, attempt, loading, error };
}

export function GloamConnect({ g, lead }: { g: ReturnType<typeof useGloam>; lead: string }) {
  return (
    <div className="form">
      <p className="hint">{lead} Your wallet signs once to open your Gloam account in this tab (the same account as in the Gloam app); its keys are never stored.</p>
      <button className="btn primary" onClick={() => void g.connect()} disabled={g.loading}>
        {g.loading ? "Opening Gloam…" : "Open my Gloam account"}
      </button>
      {g.loading && <p className="hint">Finding your Gloam notes can take a minute.</p>}
      {g.error && <p className="field-error">{g.error}</p>}
      <a className="doclink" href={GLOAM_APP_URL} target="_blank" rel="noreferrer">
        New to Gloam? gloam.trade ↗
      </a>
    </div>
  );
}

/// "From Gloam": moves one of the user's Gloam USDC notes, in full, into a new
/// private QuietOdds balance in one relayed transaction.
export function GloamFund() {
  const acct = usePrivateAccount();
  const g = useGloam();
  const [notes, setNotes] = useState<{ note: GloamNote; net: bigint }[] | null>(null);
  const { state, run } = useAction();
  const account = g.account;

  // The account was scanned when it opened: show those notes with what each nets.
  useEffect(() => {
    if (!account) return;
    let live = true;
    void (async () => {
      const ns = await account.notes();
      const rows = await Promise.all(ns.map(async (note) => ({ note, net: await account.netOf(note) })));
      if (live) setNotes(rows);
    })().catch(() => live && setNotes([]));
    return () => {
      live = false;
    };
  }, [account]);

  if (!account) return <GloamConnect g={g} lead="Hold USDC in Gloam? Move a note here without it touching a public address." />;

  const load = () =>
    g.attempt(async () => {
      await account.refresh();
      const ns = await account.notes();
      setNotes(await Promise.all(ns.map(async (note) => ({ note, net: await account.netOf(note) }))));
    }, "Couldn't read your Gloam notes");

  const move = (note: GloamNote) =>
    run(async (onStep) => {
      const amount = await account.choose(note);
      const r = await fundFrom({ source: account, account: acct, amount, onStep });
      void load();
      return { txHash: r.txHash, summary: `Moved a ${usdc(note.amount)} USDC Gloam note into your private balance: ${usdc(amount)} USDC after fees.` };
    });

  return (
    <div className="form">
      {notes === null ? (
        <p className="hint">Reading your Gloam notes…</p>
      ) : notes.length === 0 ? (
        <p className="hint">No USDC notes in this Gloam account on Sepolia. Deposit in the Gloam app first.</p>
      ) : (
        notes.map(({ note, net }) => (
          <div className="kv" key={note.commitment}>
            <span>
              {usdc(note.amount)} USDC note → <b className="mono">{usdc(net)}</b> private
            </span>
            <button className="btn" onClick={() => void move(note)} disabled={state.busy || net <= 0n}>
              Move
            </button>
          </div>
        ))
      )}
      <button className="btn" onClick={() => void load()} disabled={g.loading || state.busy}>
        {g.loading ? "Checking…" : "Check again"}
      </button>
      {g.error && <p className="field-error">{g.error}</p>}
      <p className="hint">
        A Gloam note moves in full. Gloam keeps its cash-out fee (0.25% on Sepolia) and the relayer takes a small fee.
        Public: that a Gloam note of this size cashed out into QuietOdds. Hidden: which note, your wallet, and who owns the
        QuietOdds balance.
      </p>
      <a className="doclink mono" href={explorerAddress(DEPLOYMENT.gloam!.bridge)} target="_blank" rel="noreferrer">
        GloamBridge ↗
      </a>
      <ActionStatus
        state={state}
        steps={{ sync: "Checking your Gloam note", prove: "Proving the Gloam unshield in your browser", relay: "Relayer is submitting" }}
      />
    </div>
  );
}
