"use client";

import { createContext, useContext, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useWalletClient } from "wagmi";
import { relayer, type Submitter } from "@/lib/private";

interface ModeState {
  self: boolean;
  setSelf: (on: boolean) => void;
  /** A send failed on the relayer's side (it answers quotes but can't send). */
  failed: boolean;
  setFailed: (on: boolean) => void;
}
const Mode = createContext<ModeState>({ self: false, setSelf: () => {}, failed: false, setFailed: () => {} });

/// Who sends private actions: the relayer, or (when it's down) the user's own
/// wallet. One choice for the whole tab, back to the relayer on reload: sending
/// yourself costs privacy, so it is never remembered.
export function SubmitModeProvider({ children }: { children: React.ReactNode }) {
  const [self, setSelf] = useState(false);
  const [failed, setFailed] = useState(false);
  return <Mode.Provider value={{ self, setSelf, failed, setFailed }}>{children}</Mode.Provider>;
}

/// For useAction: remember that the relayer failed, so <SubmitVia> offers the wallet.
export function useRelayerFailed(): (on: boolean) => void {
  return useContext(Mode).setFailed;
}

/// Is the relayer answering? Shares the fee-quote query with useRelayFee.
function useRelayerUp(): boolean | undefined {
  const { data, isError } = useQuery({
    queryKey: ["relay-quote"],
    queryFn: () => relayer.quote(),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  return isError ? false : data ? true : undefined;
}

/// The submitter for privateSpend / privateRedeem, read when the action runs.
export function useSubmitter(): { self: boolean; submitter: () => Submitter } {
  const { self } = useContext(Mode);
  const { data: wallet } = useWalletClient();
  const client = usePublicClient();
  return {
    self,
    submitter: () => {
      if (!self) return { kind: "relayer" };
      if (!wallet || !client) throw new Error("Connect a wallet to send this yourself");
      return { kind: "self", wallet, client };
    },
  };
}

/// One line under a private action saying who sends it. If the relayer is
/// down it offers sending from the wallet, and while that's on it says
/// plainly what the user gives up.
export function SubmitVia({ what }: { what: string }) {
  const { self, setSelf, failed } = useContext(Mode);
  const up = useRelayerUp();
  const { data: wallet } = useWalletClient();
  const addr = wallet?.account.address;

  if (self) {
    return (
      <div className="callout" role="note">
        <p>
          <b>Sending from your wallet.</b> {addr ? <span className="mono">{addr.slice(0, 6)}…{addr.slice(-4)}</span> : "Your wallet"}{" "}
          pays the gas and shows on chain as the sender of this {what}. That links this wallet to the {what}, and to your deposits if
          you made them from it. The proof still hides which note paid, and there&apos;s no relayer fee.
        </p>
        <p>If privacy matters for this one, wait for the relayer instead.</p>
        <button type="button" className="btn" onClick={() => setSelf(false)}>
          Use the relayer
        </button>
      </div>
    );
  }
  if (up === false || failed) {
    return (
      <div className="callout" role="note">
        <p>
          <b>{failed ? "The relayer couldn't send your last action." : "The relayer isn't answering."}</b> Try again in a few minutes, or send this yourself from your wallet. You&apos;d pay the gas and
          your wallet would show as the sender.
        </p>
        <button type="button" className="btn" onClick={() => setSelf(true)}>
          Send from my wallet
        </button>
      </div>
    );
  }
  return null;
}
