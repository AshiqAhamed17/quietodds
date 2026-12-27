"use client";

import { useCallback, useState } from "react";
import { explorerTx } from "@/lib/contract";
import { RelayerUnavailable, SELF_SEND_LABEL, STEP_LABEL, type Step } from "@/lib/private";
import { useRelayerFailed, useSubmitter } from "./SubmitVia";

export interface ActionState {
  busy: boolean;
  step?: Step;
  error?: string;
  tx?: string;
  summary?: string;
}

/// Runs one private action and tracks its steps for <ActionStatus>.
export function useAction() {
  const [state, setState] = useState<ActionState>({ busy: false });
  const setFailed = useRelayerFailed();
  const run = useCallback(async (fn: (onStep: (s: Step) => void) => Promise<{ txHash?: string; summary?: string } | void>) => {
    setState({ busy: true, step: "sync" });
    try {
      const r = (await fn((step) => setState((s) => ({ ...s, step })))) || {};
      setState({ busy: false, step: "done", tx: r.txHash, summary: r.summary });
      setFailed(false);
    } catch (e) {
      if (e instanceof RelayerUnavailable) setFailed(true);
      const raw = e instanceof Error ? e.message : String(e);
      const msg = Object.entries(GUARD_RAILS).find(([name]) => raw.includes(name))?.[1] ?? raw;
      setState({ busy: false, error: msg.length > 300 ? msg.slice(0, 300) + "…" : msg });
    }
  }, [setFailed]);
  const reset = useCallback(() => setState({ busy: false }), []);
  return { state, run, reset };
}

/// ShieldedPool's guard-rail reverts, in words. They only ever stop new money coming in.
const GUARD_RAILS: Record<string, string> = {
  DepositsArePaused: "New deposits are paused right now. Withdrawals, bets and claims still work.",
  AboveMaxDeposit: "That's above the beta limit for one deposit. Try a smaller amount.",
  AboveTvlCap: "The pool is at its beta cap for this token. Try a smaller amount, or later.",
};

const ORDER: Step[] = ["sync", "prove", "relay", "done"];

/// `steps` overrides which steps show and their labels (e.g. a public deposit has no proof).
export function ActionStatus({ state, steps }: { state: ActionState; steps?: Partial<Record<Step, string>> }) {
  const { self } = useSubmitter();
  if (!state.busy && !state.step && !state.error) return null;
  const at = state.step ? ORDER.indexOf(state.step) : -1;
  return (
    <div className={`action-status ${state.error ? "err" : ""}`} aria-live="polite">
      {!state.error && (
        <ol>
          {ORDER.slice(0, 3).map((s, i) =>
            steps && !(s in steps) ? null : (
              <li key={s} className={i < at || state.step === "done" ? "ok" : i === at ? "now" : ""}>
                {steps?.[s] ?? (s === "relay" && self ? SELF_SEND_LABEL : STEP_LABEL[s])}
              </li>
            ),
          )}
        </ol>
      )}
      {state.error && <p className="mono">{state.error}</p>}
      {state.step === "done" && (
        <p className="mono">
          {state.summary ?? "Done."}{" "}
          {state.tx && (
            <a href={explorerTx(state.tx)} target="_blank" rel="noreferrer">
              View tx ↗
            </a>
          )}
        </p>
      )}
    </div>
  );
}
