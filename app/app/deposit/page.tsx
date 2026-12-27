"use client";

import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useAccount, usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import { ASSET } from "@quietodds/lib";
import { AmbientField } from "@/components/AmbientField";
import { ActionStatus, useAction } from "@/components/ActionStatus";
import { PrivateGate } from "@/components/PrivateGate";
import { usePrivateAccount } from "@/components/PrivateAccount";
import { DEPLOYMENT, erc20Abi, explorerAddress, shieldedPoolAbi } from "@/lib/contract";
import { privateSpend } from "@/lib/private";
import { SubmitVia, useSubmitter } from "@/components/SubmitVia";
import { nextShieldNote } from "@/lib/funding";
import { AmountInput, TokenPicker } from "@/components/Token";
import { PrivacyPoolsFund } from "@/components/PrivacyPoolsFund";
import { GloamFund } from "@/components/GloamFund";
import { GloamCashOut } from "@/components/GloamCashOut";

const ASSETS = [
  { id: ASSET.USDC, label: "USDC", decimals: 6, token: DEPLOYMENT.usdc },
  { id: ASSET.WETH, label: "WETH", decimals: 18, token: DEPLOYMENT.weth },
] as const;

const wethAbi = [{ type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] }] as const;
const fmt = (v: bigint, d: number) => Number(formatUnits(v, d)).toLocaleString("en-US", { maximumFractionDigits: d === 6 ? 2 : 6 });

export default function DepositPage() {
  return (
    <>
      <AmbientField />
      <main className="wrap page">
        <p className="eyebrow">Shielded pool</p>
        <h1>Deposit &amp; withdraw</h1>
        <p className="lead">
          A wallet deposit is public (your wallet sends tokens to the pool). Funding from Privacy Pools isn&apos;t: it
          arrives from an approved Privacy Pools note, not your wallet. Everything after it is private: bets, swaps,
          claims and withdrawals spend hidden notes through the relayer. Withdraw to a fresh address and nothing links it
          back to the deposit.
        </p>
        <PrivateGate>
          <div className="two-col">
            <Deposit />
            <Withdraw />
          </div>
        </PrivateGate>
      </main>
    </>
  );
}

/// Privacy Pools and Gloam only show on a chain where they're live (DEPLOYMENT).
const SOURCES = [
  { id: "wallet", label: "From wallet", live: true },
  { id: "privacyPools", label: "From Privacy Pools", live: !!DEPLOYMENT.privacyPools },
  { id: "gloam", label: "From Gloam", live: !!DEPLOYMENT.gloam },
] as const;

function Deposit() {
  const [source, setSource] = useState<(typeof SOURCES)[number]["id"]>("wallet");
  return (
    <section className="panel">
      <h2>Deposit</h2>
      <div className="chart-toggle" role="tablist" aria-label="Fund from">
        {SOURCES.filter((s) => s.live).map((s) => (
          <button key={s.id} role="tab" aria-selected={source === s.id} className={source === s.id ? "on" : ""} onClick={() => setSource(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {source === "wallet" ? <WalletDeposit /> : source === "privacyPools" ? <PrivacyPoolsFund /> : <GloamFund />}
    </section>
  );
}

function WalletDeposit() {
  const acct = usePrivateAccount();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [asset, setAsset] = useState(0);
  const [amount, setAmount] = useState("2");
  const { state, run } = useAction();
  const a = ASSETS[asset];

  const { data: wallet, refetch } = useReadContracts({
    contracts: ASSETS.map((x) => ({ abi: erc20Abi, address: x.token, functionName: "balanceOf" as const, args: [address!] as const })),
    query: { enabled: !!address },
  });
  const rails = useDepositRails(a.id, a.token);

  const wait = async (hash: `0x${string}`) => {
    const r = await client!.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    return r;
  };

  const deposit = () =>
    run(async (onStep) => {
      const value = parseUnits(amount, a.decimals);
      if (value <= 0n) throw new Error("Enter an amount");
      const have = await client!.readContract({ abi: erc20Abi, address: a.token, functionName: "balanceOf", args: [address!] });
      if (value > have) throw new Error(`Your wallet has ${fmt(have, a.decimals)} ${a.label}`);
      if (rails.paused) throw new Error(PAUSED);
      if (rails.maxDeposit && value > rails.maxDeposit) throw new Error(`The most one deposit can be is ${fmt(rails.maxDeposit, a.decimals)} ${a.label}`);
      if (rails.room !== undefined && value > rails.room) throw new Error(`The pool is near its ${a.label} cap: up to ${fmt(rails.room, a.decimals)} ${a.label} fits`);
      onStep("sync");
      const note = await nextShieldNote(acct, a.id, value);
      onStep("relay");
      const allowance = await client!.readContract({ abi: erc20Abi, address: a.token, functionName: "allowance", args: [address!, DEPLOYMENT.pool] });
      if (allowance < value) {
        await wait(await writeContractAsync({ abi: erc20Abi, address: a.token, functionName: "approve", args: [DEPLOYMENT.pool, value] }));
      }
      const hash = await writeContractAsync({
        abi: shieldedPoolAbi,
        address: DEPLOYMENT.pool,
        functionName: "deposit",
        args: [a.id, value, note.precommitment, note.ciphertext],
      });
      await wait(hash);
      void refetch();
      void acct.rescan();
      return { txHash: hash, summary: `Deposited ${amount} ${a.label} into your private balance.` };
    });

  const wrap = () =>
    run(async (onStep) => {
      onStep("relay");
      const hash = await writeContractAsync({ abi: wethAbi, address: DEPLOYMENT.weth, functionName: "deposit", value: parseUnits(amount, 18) });
      await wait(hash);
      void refetch();
      return { txHash: hash, summary: `Wrapped ${amount} ETH to WETH. Now deposit it.` };
    });

  return (
    <div className="form">
      <TokenPicker
        options={ASSETS.map((x, i) => ({ symbol: x.label, detail: `wallet ${fmt((wallet?.[i]?.result as bigint | undefined) ?? 0n, x.decimals)}` }))}
        value={a.label}
        onChange={(sym) => setAsset(ASSETS.findIndex((x) => x.label === sym))}
      />
      <label>
        Amount
        <AmountInput symbol={a.label} value={amount} onChange={setAmount} />
      </label>
      <button className="btn primary" onClick={() => void deposit()} disabled={state.busy || rails.paused}>
        {state.busy ? "Working…" : `Deposit ${amount || 0} ${a.label}`}
      </button>
      {rails.paused ? (
        <p className="field-error">{PAUSED}</p>
      ) : (
        (rails.maxDeposit || rails.room !== undefined) && (
          <p className="hint">
            Beta limits: {rails.maxDeposit ? `up to ${fmt(rails.maxDeposit, a.decimals)} ${a.label} per deposit` : "no per-deposit limit"}
            {rails.room !== undefined && `, ${fmt(rails.room, a.decimals)} ${a.label} left under the pool cap`}.
          </p>
        )
      )}
      {a.id === ASSET.WETH && (
        <button className="btn" onClick={() => void wrap()} disabled={state.busy}>
          Wrap {amount || 0} ETH → WETH first
        </button>
      )}
      <p className="hint">
        Public: your wallet and the amount. The note it creates is a commitment only your keys can open, with an encrypted
        backup so you can always recover it. Need test USDC? Circle&apos;s faucet (faucet.circle.com) or swap on our pool.
      </p>
      <a className="doclink mono" href={explorerAddress(DEPLOYMENT.pool)} target="_blank" rel="noreferrer">
        ShieldedPool ↗
      </a>
      <ActionStatus state={state} steps={{ sync: "Picking your next note through Anon-RPC", relay: "Confirm in your wallet (approve, then deposit)" }} />
    </div>
  );
}

const PAUSED = "New deposits are paused. Withdrawals, bets and claims still work.";

/// The pool's guard rails for one asset: the deposit pause, the per-deposit
/// limit and the room left under the TVL cap (undefined: no cap).
function useDepositRails(asset: bigint, token: Address) {
  const { data } = useReadContracts({
    contracts: [
      { abi: shieldedPoolAbi, address: DEPLOYMENT.pool, functionName: "depositsPaused" },
      { abi: shieldedPoolAbi, address: DEPLOYMENT.pool, functionName: "limits", args: [asset] },
      { abi: erc20Abi, address: token, functionName: "balanceOf", args: [DEPLOYMENT.pool] },
    ],
  });
  const paused = data?.[0]?.result === true;
  const [maxDeposit, tvlCap] = (data?.[1]?.result as readonly [bigint, bigint] | undefined) ?? [0n, 0n];
  const held = data?.[2]?.result as bigint | undefined;
  const room = tvlCap > 0n && held !== undefined ? (tvlCap > held ? tvlCap - held : 0n) : undefined;
  return { paused, maxDeposit: maxDeposit > 0n ? maxDeposit : undefined, room };
}

const DESTINATIONS = [
  { id: "address", label: "To an address", live: true },
  { id: "gloam", label: "To Gloam", live: !!DEPLOYMENT.gloam },
] as const;

function Withdraw() {
  const [dest, setDest] = useState<(typeof DESTINATIONS)[number]["id"]>("address");
  return (
    <section className="panel" id="withdraw">
      <h2>Withdraw privately</h2>
      <div className="chart-toggle" role="tablist" aria-label="Withdraw to">
        {DESTINATIONS.filter((d) => d.live).map((d) => (
          <button key={d.id} role="tab" aria-selected={dest === d.id} className={dest === d.id ? "on" : ""} onClick={() => setDest(d.id)}>
            {d.label}
          </button>
        ))}
      </div>
      {dest === "address" ? <AddressWithdraw /> : <GloamCashOut />}
    </section>
  );
}

function AddressWithdraw() {
  const acct = usePrivateAccount();
  const [asset, setAsset] = useState(0);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const { state, run } = useAction();
  const { submitter } = useSubmitter();
  const a = ASSETS[asset];

  const withdraw = () =>
    run(async (onStep) => {
      if (!isAddress(to)) throw new Error("Enter the address to withdraw to");
      const r = await privateSpend({
        account: acct,
        submit: submitter(),
        asset: a.id,
        amount: amount.trim() === "" || amount === "max" ? "max" : parseUnits(amount, a.decimals),
        action: { type: "withdraw", recipient: to as Address },
        onStep,
      });
      return { txHash: r.txHash, summary: `Sent ${fmt(r.amount, a.decimals)} ${a.label} to ${to.slice(0, 8)}…; ${r.self ? "sent from your wallet" : `relayer fee ${fmt(r.fee, a.decimals)}`}.` };
    });

  return (
    <div className="form">
      <TokenPicker
        options={ASSETS.map((x) => ({ symbol: x.label, detail: `private ${fmt(x.id === ASSET.USDC ? acct.balances.usdc : acct.balances.weth, x.decimals)}` }))}
        value={a.label}
        onChange={(sym) => setAsset(ASSETS.findIndex((x) => x.label === sym))}
      />
      <label>
        Amount (leave empty for your two biggest notes, whole)
        <AmountInput symbol={a.label} value={amount} placeholder="max" onChange={setAmount} />
      </label>
      <label>
        To address (use a fresh one)
        <input value={to} placeholder="0x…" onChange={(e) => setTo(e.target.value.trim())} />
      </label>
      <button className="btn primary" onClick={() => void withdraw()} disabled={state.busy}>
        {state.busy ? "Working…" : `Withdraw ${a.label}`}
      </button>
      <SubmitVia what="withdrawal" />
      <p className="hint">
        The relayer sends it, so your depositing wallet never appears. The recipient and fee are bound into the proof: the
        relayer can&apos;t redirect the funds.
      </p>
      <ActionStatus state={state} />
    </div>
  );
}
