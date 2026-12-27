# QuietOdds

[![CI](https://github.com/AshiqAhamed17/quietodds/actions/workflows/ci.yml/badge.svg)](https://github.com/AshiqAhamed17/quietodds/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Status: public beta on Sepolia](https://img.shields.io/badge/status-public%20beta%20·%20Sepolia-orange)

**Private prediction markets on Ethereum.** The odds are public. Who's betting isn't.

> **Status: public beta on Sepolia testnet.** No real funds. Not audited yet. Formally verified where it matters most: see the [security page](https://quietodds.ashq.xyz/verified).

- **App:** https://quietodds.ashq.xyz
- **Security and verification:** https://quietodds.ashq.xyz/verified
- **Threat model:** [`docs/threat-model.md`](docs/threat-model.md)
- **Relayer status:** https://quietodds-relayer.vercel.app/health

On today's prediction markets and DEXs, every bet and every swap is tied to your wallet forever. Anyone can see what you backed, how much and when, and bots can see your swap coming. QuietOdds lets you deposit once into a shielded pool and then do everything else privately: bet, claim, swap in batches and withdraw. Each action is a zero-knowledge proof made in your browser and submitted by a relayer.

| What you can do | How it stays private |
|---|---|
| **Bet** on F1, football and crypto prices | A Noir proof spends a hidden note. The relayer sends the tx, so the chain only sees "someone bet 1 USDC on side 1". |
| **Shield inside a Uniswap swap** | Our v4 hook takes part of the swap output and deposits it into the shielded pool in the same swap. A queued private bet follows minutes later from the relayer. |
| **Batch swap privately** | You join a batch from your hidden balance. Every 5 minutes the batch swaps through the v4 pool as one trade, with a Chainlink price floor. |
| **Claim winnings** | A second circuit proves your payout `⌊stake·pot/winningSide⌋` and gives it back as a new hidden note. |
| **Withdraw** to any address | The recipient is bound in the proof. It can be a fresh wallet with 0 ETH. |
| **Browse** without leaking your IP | Every read the app makes goes through the EF's Anon-RPC mixnet. |

Markets settle through a **Chainlink CRE** workflow (ESPN for sports and F1, Chainlink price feeds for crypto). The money rules are **proved in Lean 4**.

## Try it

You need a browser wallet with a little Sepolia ETH, plus test USDC from the [Circle faucet](https://faucet.circle.com).

1. Open https://quietodds.ashq.xyz and connect your wallet. Unlocking signs one message to derive your private keys. They stay in your browser's memory.
2. **Deposit** at least 1.05 USDC. This is the only public step. If you already hold USDC in [Privacy Pools](https://v2.privacypools.com) or [Gloam](https://gloam.trade), use **Deposit → From Privacy Pools** or **From Gloam** instead: the note pays in directly, so your wallet never appears.
3. **Bet** on any open market, **swap** through the hook, or join a **batch**. Each one is a proof made in your browser and sent by the relayer.
4. **Claim** winnings from **Portfolio**, and **withdraw** to any address (ideally a fresh one), or **Withdraw → To Gloam** to land in your own Gloam account and pay privately from there.

Real Sepolia runs with every transaction hash are in [`docs/sepolia-runs.md`](docs/sepolia-runs.md).

---

## Architecture

```
 Browser (Next.js, quietodds.ashq.xyz)
 ├─ keys from a wallet signature or passkey (never leave memory)
 ├─ scan + decrypt notes ───────── reads ──► Anon-RPC mixnet ──► Sepolia RPC
 ├─ Noir proof (bb.js UltraHonk, in browser)
 ├─ Privacy Pools proof (0xbow SDK, Groth16, in browser) ── fund from Privacy Pools
 ├─ Gloam proofs (Gloam SDK, Groth16, in browser) ── fund from / cash out to Gloam
 └─ wallet txs: deposit, swap through the hook
            │ proof
            ▼
 Relayer (quietodds-relayer.vercel.app): verify proof → simulate → send, pays gas
            │
            ▼
 ┌──────────────────────── Sepolia ─────────────────────────────┐
 │ PrivacyPoolsDepositor ◄── PoolVault.transact (Privacy Pools)  │
 │ GloamBridge ◄─► Gloam vault (unshield / shieldBound, drops)   │
 │   └─ deposit(received − fee) ─┐                               │
 │ ShieldedPool ◄────────────────┘ Poseidon tree (depth 20)      │
 │   ├─ SpendVerifier / RedeemVerifier (UltraHonk)               │
 │   ├─ Markets (2–4 sides, 1% fee) ◄── ResolverReceiver ◄── CRE │
 │   └─ BatchSwapper ── unlock → swap / donate ──┐               │
 │ Uniswap v4 PoolManager ◄──────────────────────┘               │
 │   └─ ETH/USDC pool + QuietOddsHook (shield on swap,           │
 │      directional fee, sandwich skim → LPs)                    │
 └───────────────────────────────────────────────────────────────┘
 Chainlink CRE workflow (cron): ESPN / price feeds → report → ResolverReceiver
   = resolve markets, execute due batches, donate market fees to LPs
```

### Notes

Every private balance is a Poseidon commitment in one Merkle tree:

- **Balance note:** `H(1, asset, amount, precommitment)`
- **Position note** (a bet): `H(2, market, side, stake, precommitment)`
- **Ticket note** (a batch share): `H(3, batch, amountIn, precommitment)`

Notes are encrypted to your viewing key and posted on chain as ciphertext. Logging in on a new browser rescans the tree and recovers all of them.

---

## Deployed contracts (Sepolia v4, all verified on Etherscan)

| Contract | Address |
|---|---|
| ShieldedPool | [`0xEc5bf6028218083cff9B237f25DCdC15cbe387f4`](https://sepolia.etherscan.io/address/0xEc5bf6028218083cff9B237f25DCdC15cbe387f4) |
| Markets | [`0x1e46DE730b59DE38591aa24bEE3Dd941DaD7FbB9`](https://sepolia.etherscan.io/address/0x1e46DE730b59DE38591aa24bEE3Dd941DaD7FbB9) |
| QuietOddsHook | [`0xB6E4B86495538bC007BA4f3B59eda2EC4a07c0cC`](https://sepolia.etherscan.io/address/0xB6E4B86495538bC007BA4f3B59eda2EC4a07c0cC) |
| BatchSwapper | [`0x87Bf217893EC87eD737B6A48cE4747480249E11a`](https://sepolia.etherscan.io/address/0x87Bf217893EC87eD737B6A48cE4747480249E11a) |
| ResolverReceiver | [`0xC75fc644A05D1f04e244C39CcCcD9Cb63851AB78`](https://sepolia.etherscan.io/address/0xC75fc644A05D1f04e244C39CcCcD9Cb63851AB78) |
| SpendVerifier | [`0xae49c6b47AB8Aa5d82b0b5315cEfC2DC4A758382`](https://sepolia.etherscan.io/address/0xae49c6b47AB8Aa5d82b0b5315cEfC2DC4A758382) |
| Spend2Verifier | [`0x429A7123D449d1DF11a727f32C27E172962F7cA0`](https://sepolia.etherscan.io/address/0x429A7123D449d1DF11a727f32C27E172962F7cA0) |
| RedeemVerifier | [`0x95Fdb53CE9EFf556BDE64289F1F3CbBcD842aCC0`](https://sepolia.etherscan.io/address/0x95Fdb53CE9EFf556BDE64289F1F3CbBcD842aCC0) |
| PrivacyPoolsDepositor | [`0xF080F60C55E33354ce4db47f36803BEFDd55a680`](https://sepolia.etherscan.io/address/0xF080F60C55E33354ce4db47f36803BEFDd55a680) |
| GloamBridge | [`0xb20262e722942e6a023171A46dBe60Cd347AF6C5`](https://sepolia.etherscan.io/address/0xb20262e722942e6a023171A46dBe60Cd347AF6C5) |
| Relayer EOA | [`0x7deff3a32db3f55d8d571e4f19a57d87ed07c02f`](https://sepolia.etherscan.io/address/0x7deff3a32db3f55d8d571e4f19a57d87ed07c02f) |

- **Uniswap v4 pool:** ETH/USDC with a dynamic fee and tick spacing 60. Pool id `0xc760a3dad23b344efd1efd621b3f7da87b13006fe423b2ac3b444d1010ba9c06`, full-range position NFT 43661.
- **Two-note spends (v4, Dec 27 2026):** `ShieldedPool.spend2` joins two notes in one action, verified by `Spend2Verifier`. The spend and redeem verifiers are unchanged from v3 and reused.
- **Guard rails (v3, Dec 25 2026):** the owner can pause new deposits and cap them per deposit and in total per asset (on Sepolia: 1,000 USDC / 0.5 WETH per deposit, 50,000 USDC / 20 WETH in total). Withdrawals, bets and claims never check either. Changing the resolver (Markets) or the CRE forwarder and workflow owner (ResolverReceiver) is announced on chain and takes effect after 2 days.
- **Full address list:** [`deployments/`](deployments/), which also includes the Uniswap, Chainlink, CRE and Anon-RPC addresses we use. Earlier deployments are in `deployments/v1/`, `deployments/v2/` and `deployments/v3/`.

---

## How the Uniswap v4 hook works

The hook is [`contracts/src/QuietOddsHook.sol`](contracts/src/QuietOddsHook.sol). It uses `beforeSwap`, `afterSwap`, `beforeSwapReturnDelta` and `afterSwapReturnDelta` (permissions at L116).

| What | Where |
|---|---|
| **Shield on swap:** the swap's `hookData` carries `(amount, precommitment, ciphertext)`. In `afterSwap` the hook takes that much USDC out of the output (`poolManager.take`, L295) and deposits it into the ShieldedPool as a hidden note (L296). The returned unspecified delta charges the swapper for it (L197). All 4 swap shapes (exact in/out × both directions) work. | `_afterSwap` L185–198, `_shield` L273–298 |
| **Return deltas:** when USDC is the swap's specified currency, `beforeSwap` claims the shield amount up front with a `BeforeSwapDelta` (the pool then swaps the specified amount minus the shield for exact-in, plus it for exact-out). Otherwise `afterSwap` takes it from the unspecified side. | L137–183, delta at L180 |
| **Directional dynamic fee** (anti-sandwich, back leg): the hook remembers the block's starting price. A swap that reverses the block's move pays `base + (P₂−P₀)/P₀`, returned as an LP fee override. | `directionalFee` L205, override L159 |
| **Sandwich skim** (from OpenZeppelin's `AntiSandwichHook`): a one-for-zero swap that would get more than the block-start price has the extra skimmed and donated to in-range LPs in the same swap. | `_skim` L246–270, `poolManager.donate` L265 |
| **Batch swaps through `unlock`:** `executeBatch` opens `poolManager.unlock`. The callback swaps the whole batch, settles the input and takes the output. `minOut` is the Chainlink price minus slippage. | [`BatchSwapper.sol`](contracts/src/BatchSwapper.sol) `executeBatch` L192, `unlockCallback` L231, `_swap` L240, `minOutFor` L304 |
| **LP donate:** the 1% market fees go to the pool's LPs via `poolManager.donate`. | `donateFees` L221, `_donate` L268 |
| **Trading API:** the relayer proxies `/quote`, `/check_approval` and `/swap` (key server-side) for comparison quotes and plain cash-out swaps. | `relayer/src/public.ts` |

Hook tests are in `contracts/test/QuietOddsHook.t.sol` and `DirectionalFee.t.sol`:

- Fuzzing over all 4 swap shapes checks that the taken amount equals the shield amount and that balances are exact.
- 1,000-run sandwich fuzz: the attacker loses in both directions, while the same sandwich on a static-fee pool profits.

## Zero-knowledge circuits (Noir + UltraHonk)

| Circuit | What it checks |
|---|---|
| [`circuits/spend/src/main.nr`](circuits/spend/src/main.nr) (25,683 gates) | Note in the tree (L44); nullifier (L47); `amount = change + public + fee` with 128-bit range checks (L50–54); change note (L57). Binds the action (withdraw / bet / batch join), market, side, relayer, fee and recipient as public inputs, so a relayer can't redirect anything. |
| [`circuits/spend2/src/main.nr`](circuits/spend2/src/main.nr) (47,408 gates) | `spend` with two input notes of one asset under one root: both in the tree (L53, L55); both nullifiers, which must differ (L60–62); `amount + amount_2 = change + public + fee` with 128-bit checks (L65–70). Same public inputs as `spend` plus the second nullifier hash, so an action can use more than your largest note. |
| [`circuits/redeem/src/main.nr`](circuits/redeem/src/main.nr) (27,668 gates) | Position or ticket in the tree (L55); winning side (L63); `payout = ⌊x·num/den⌋` via a range-checked remainder (L67–74); fee ≤ payout and the output note (L77–80). The contract supplies `num/den` from Markets or BatchSwapper, never the user. |

- Proofs are made in the browser with bb.js (multi-threaded under COOP/COEP) in about 1 second.
- Verifiers are generated by `bb` and verified on chain.

## Chainlink CRE

The workflow is in [`cre/resolver/`](cre/resolver/) (TypeScript, cron trigger):

1. **Read** every market, both open batches and the accrued fees. It uses one Multicall3 `aggregate3`, because CRE allows 15 chain reads per run.
2. **Fetch results:** sports and F1 results come from ESPN through `HTTPClient` with median consensus. Price markets read Chainlink feeds.
3. **Send one report** to `ResolverReceiver.onReport` ([L67](contracts/src/ResolverReceiver.sol)). It carries a list of actions: RESOLVE, CANCEL, EXECUTE_BATCH and DONATE_FEES. The receiver accepts only the forwarder and the expected workflow owner.

Pure parsing logic and its tests: `cre/resolver/logic.ts` and `main.test.ts`. F1 race winners are read from ESPN's `winner` flag, and unlisted drivers go to "Anyone else".

```sh
cd cre && cre workflow simulate resolver --target staging-settings \
  --non-interactive --trigger-index 0 -e ../.env --broadcast
```

Its target configs (`config.staging.json`, `config.production.json`) are generated from `deployments/*.json`: run `bun run sync-config` in `cre/resolver/` after a redeploy.

We run it with `simulate --broadcast` (real reports to Sepolia through the simulation forwarder), not on a deployed DON.

## Funding from Privacy Pools

Users who already hold USDC in [Privacy Pools v2](https://v2.privacypools.com) (by 0xbow) can move it into a private QuietOdds balance without touching a public address: **Deposit → From Privacy Pools**.

```
 Browser: sign once → Privacy Pools keys → find approved notes (0xbow SDK)
   build the new QuietOdds note → data = abi.encode(precommitment, ciphertext, relayer, fee)
   prove PoolVault.transact with processor = PrivacyPoolsDepositor, params.data = data
            │ proof, data, noteData
            ▼
 Relayer POST /pp-fund: checks relayer + fee → simulate (runs PoolVault's verifier) → send
            ▼
 PrivacyPoolsDepositor.fund
   ├─ PoolVault.transact(...)  → pays `received` USDC to the depositor
   ├─ fee → relayer
   └─ ShieldedPool.deposit(received − fee, precommitment, ciphertext) → new private note
```

- **One transaction, no user wallet in it.** The proof binds `data`, so nobody can change the new note, the relayer or the fee ([`contracts/src/PrivacyPoolsDepositor.sol`](contracts/src/PrivacyPoolsDepositor.sol)).
- **Only approved deposits.** Privacy Pools spends need 0xbow's ASP approval. The tab shows approved and pending USDC separately.
- **What's public:** that some approved Privacy Pools note paid in, and the amount. See the [threat model](docs/threat-model.md#funding-from-privacy-pools-0xbow) for the trade-offs, including that Privacy Pools reads don't go through Anon-RPC.
- **How we checked it:** [`docs/privacy-pools-spike.md`](docs/privacy-pools-spike.md) (the live spike), forge tests against a mock vault with PoolVault's rules, relayer end-to-end tests, and the Sepolia runs in [`docs/sepolia-runs.md`](docs/sepolia-runs.md#funding-from-privacy-pools-v2). `npm run pp-e2e -w scripts` reruns it.

## Funding from and cashing out to Gloam

[Gloam](https://gloam.trade) is a shielded pool for private stablecoin payments. QuietOdds connects both ways: **Deposit → From Gloam** and **Withdraw → To Gloam**. One wallet signature opens your Gloam account (Gloam's "wallet notes", the same account as in the Gloam app).

Gloam's unshield proof binds only `[root, nullifier, asset, amount, to]`, so [`GloamBridge`](contracts/src/GloamBridge.sol) pays through **drops**: one-time CREATE2 addresses whose salt is the hash of where the money must go next.

```
 From Gloam (one relayed transaction):
   GloamBridge.fundFromGloam
     ├─ Gloam vault.unshield(note → drop)       drop = CREATE2(salt = hash(new note, relayer, fee))
     ├─ deploy the drop → it hands its USDC to the bridge
     ├─ fee → relayer
     └─ ShieldedPool.deposit(amount, precommitment, ciphertext) → new private note

 To Gloam (two relayed transactions):
   1. ShieldedPool.spend: private withdraw → drop     drop = CREATE2(salt = hash(Gloam note, relayer, fee))
   2. GloamBridge.cashOutToGloam: collect the drop → Gloam vault.shieldBound(new note)
      + the note, sealed to your Gloam address, posted on Gloam's payment board → your Gloam app finds it
```

- **Nobody can redirect it.** Whoever pays into a drop and whoever collects it, only the destination in its salt can receive the money. Copying an unshield proof only moves the money to the drop.
- **What's public:** that a Gloam note of that size cashed out into QuietOdds, or that QuietOdds paid that amount into Gloam. Hidden: which notes, your wallet, and whose accounts.
- **Fees:** Gloam keeps its cash-out fee (0.25% on Sepolia); our relayer charges its usual small fee per step.
- **How we checked it:** [`docs/gloam-spike.md`](docs/gloam-spike.md), forge tests against a mock vault with Gloam's rules, relayer end-to-end tests, the browser test [`scripts/gloam-ui-smoke.ts`](scripts/gloam-ui-smoke.ts), and a full shield → fund → bet → withdraw → re-shield run on Sepolia ([`docs/sepolia-runs.md`](docs/sepolia-runs.md#gloam)).

## Anon-RPC

Every read the app makes goes through the EF's Anon-RPC:

- **What is covered:** odds, pool state, note scanning, Merkle paths, batch state.
- **How:** [`app/lib/wagmi.ts`](app/lib/wagmi.ts) L13 sets the one wagmi transport with `fetchFn: anonFetch`, and [`app/lib/anonRpc.ts`](app/lib/anonRpc.ts) runs one hash-pinned `AnonRpcWorker` per tab. Reads are batched so each mixnet round trip carries many calls.
- **Default:** it is on by default. The nav chip shows the live state and lets you turn it off.
- **Old history comes from a snapshot:** unlocking loads the pool's past events from one CDN-cached file from the relayer ([`relayer/src/public.ts`](relayer/src/public.ts)), the same for every visitor, and scans only newer blocks through the mixnet. The browser checks the rebuilt Merkle root on chain before using it.

**Why it matters here.** A shielded pool hides the link between deposit and spend on chain. But an RPC node could see an IP read the Merkle tree and fetch a path, and then see the relayer submit a spend seconds later. That timing would link the two. Routing reads through the mixnet removes that link.

What is **not** covered, honestly:

- **Wallet transactions** (deposits, swaps) go through the wallet's own RPC.
- **The worker's one-time bootstrap read** of the public Nox specifier contract is direct.
- **Other direct requests:**
  - The optional Coinbase candle chart, labelled in the UI.
  - Our relayer. It sees the proof, not your IP's history.
  - The "From Privacy Pools" tab: the 0xbow SDK takes an RPC URL, not a transport, so its reads and its ASP requests go direct.
  - The Gloam tabs read Gloam's newer blocks through Anon-RPC and its history from a cached, root-checked snapshot (the relayer's `/gloam-snapshot`); the Gloam SDK fetches its proving keys from gloam.trade.
  - The Uniswap API proxy, which is server-side.
- **Fallback:** after 3 failed mixnet requests in a row, reads go direct while the worker reconnects (backoff from 15s to 120s). The chip says "Reconnecting · direct reads" while that happens.

## Lean 4 proofs

[`lean/`](lean/) has machine-checked proofs of the money rules (Lean 4 + Mathlib, zero `sorry`, standard axioms only). `cd lean && lake exe cache get && lake build`.

| Theorem | Shows |
|---|---|
| `spend_conserves_value` | The circuit's field equation plus 128-bit checks really means `amount = change + public + fee` over ℕ (no wraparound) |
| `spend2_conserves_value` | The same for the two-note spend: `amount + amount_2 = change + public + fee` over ℕ |
| `redeem_payout_exact` | The 96-bit checks pin `payout = ⌊x·num/den⌋` exactly |
| `pro_rata_conserves` | Winners together can never take more than the pot, and dust is less than one unit per person |
| `sandwich_unprofitable_fee_rule` | The hook's directional fee makes a one-block sandwich unprofitable. `capped_fee_counterexample` shows where the 50% cap stops it. |

[`lean/README.md`](lean/README.md) has the theorem → circuit line table and the trust gap. The constraints were transcribed by hand, and the toolchain is trusted.

## Tests

| Command | Count |
|---|---|
| `cd circuits && nargo test` | 45 |
| `cd contracts && forge test` | 163, including real proof fixtures, fuzzing and invariants |
| `cd cre/resolver && bun test` | 16 |
| `npm run test:e2e -w app` | 3 Playwright smoke tests on a local anvil: every page renders, old links redirect, and a real browser deposits, bets privately through the relayer, sees the position and withdraws everything from two notes in one action |

- **Circuit tests** cover wrong side, bad path, inflated payout and overflow.
- **Contract invariant:** pool balance ≥ unspent notes + pending batch inputs.
- **Revert tests** cover a reused nullifier, unknown root, bet after close, claim before resolve, and a tampered relayer, fee or recipient.

## Known limitations

- **Two notes per spend.** An action can combine your two largest notes (spend2), not more, so a balance spread over many small notes may need a few actions. The app shows what one action can use.
- **Anonymity set.** Testnet pool with few users. Deposit and withdrawal amounts and timing can still be matched by an observer. The delayed bet queue and batches help, but don't remove this.
- **Relayer.** It can't steal or redirect (everything is bound in the proof), but it can refuse to relay. Anyone can run one. If it is down or can't send, the app offers to send the action from your own wallet (no fee, you pay the gas), but then that wallet shows as the sender.
- **Resolution.** ESPN is a single data source. The fallback is cancel and refund. CRE runs as `simulate --broadcast`, not a deployed DON.
- **Curated markets.** Only the owner creates markets.
- **Thin pool.** The testnet pool is thin, so batch slippage is set to 5% (the contract default is 1%).
- **Not post-quantum.** UltraHonk uses KZG on BN254.
- **Not audited.** Tested and partly formally verified. An audit is planned before mainnet.

More in [`docs/threat-model.md`](docs/threat-model.md).

## Repository layout

| Folder | Contents |
|---|---|
| `circuits/` | Noir: `spend`, `spend2` (two notes), `redeem`, shared `lib` (notes, Merkle) |
| `contracts/` | Foundry: ShieldedPool, Markets, BatchSwapper, ResolverReceiver, QuietOddsHook, verifiers |
| `lib/` | Shared TS: keys, notes, Poseidon, Merkle, prover, relay client |
| `relayer/` | Hono + viem relayer: verify, simulate, send; fee quotes, rate limits, no IP logs |
| `cre/` | Chainlink CRE resolution workflow |
| `app/` | Next.js app |
| `lean/` | Lean 4 proofs |
| `scripts/` | Sepolia e2e runs, market creation, pool rebalance |
| `deployments/` | Addresses and recorded runs |

## Run it locally

```sh
npm install
cp .env.example .env                    # testnet keys only
npm run dev -w app                      # http://localhost:3000
npm run dev -w relayer                  # http://localhost:8787
npm run markets -w scripts -- demo 8    # short test markets that close in 8 min
npm run build:ipfs -w app               # static export in app/out + its IPFS CID
npm run test:e2e -w app                 # Playwright: anvil + DeployLocal + relayer + app, all local
```

**IPFS.** The app is plain static files: everything a server used to do (the pool and Gloam snapshots, the Uniswap API key) lives in the relayer. `npm run build:ipfs -w app` exports it to `app/out`, packs it into `app/quietodds.car` and records the root CID in [`app/lib/ipfs.json`](app/lib/ipfs.json). The build is reproducible: the same commit gives the same CID, so anyone can rebuild and compare. Open it through a subdomain gateway (`https://<cid>.ipfs.dweb.link/`); path gateways (`/ipfs/<cid>/`) break the app's absolute asset paths. Gateways can't send the cross-origin isolation headers, so the prover runs on one thread there. Market pages are `/market?id=N` so the export doesn't need to know market ids.

**Chains.** Every address comes from `deployments/*.json`: `deployments/<network>.json` holds a chain's external contracts (tokens, Uniswap, Chainlink, CRE, Privacy Pools, Gloam, Anon-RPC), and `quietodds-<network>.json` and its siblings hold ours. The app reads `NEXT_PUBLIC_CHAIN_ID` and the relayer reads `CHAIN_ID`; both default to Sepolia, and Privacy Pools, Gloam and Anon-RPC switch off on a chain whose files don't list them. The forge scripts pick the files from the RPC's chain id ([`script/Network.sol`](contracts/script/Network.sol)), and `bun run sync-config` in `cre/resolver/` regenerates the CRE target configs from the same files (a test fails if they drift). A new chain is its JSON files plus one entry in [`lib/src/deployments.ts`](lib/src/deployments.ts).

Toolchain: Node 24, Foundry, Nargo 1.0.0-beta.25 with bb, Bun (for CRE) and Lean via elan. CI runs the same checks on every push: see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Roadmap

- **Hardening for real funds:** deposit caps, a pause that never blocks exits, a resolver timelock, a send-it-yourself fallback when the relayer is down, two-note spends and an IPFS build are done; next are app tests.
- **Trustless results:** CRE on the Chainlink DON, two data sources per market and a dispute window.
- **Full redesign**, then an audit and a capped mainnet launch.
- **Later:** Lean proofs on the real Noir code (Lampe) and a native version on Aztec.

## Contributing and security

- How to build, test and send changes: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- How to report a vulnerability: [`SECURITY.md`](SECURITY.md)
- What changed between versions: [`CHANGELOG.md`](CHANGELOG.md)

## History

QuietOdds started at ETHGlobal Mumbai 2026 (v0.2). It is now developed as a standalone project. The original Sepolia runs are kept in [`docs/sepolia-runs.md`](docs/sepolia-runs.md), and the Uniswap v4 developer feedback in [`docs/feedback/uniswap-v4.md`](docs/feedback/uniswap-v4.md).

## License

MIT. The "From Privacy Pools" and Gloam tabs use MIT-licensed SDKs (`@0xbow/privacy-pools-v2-sdk`, `@gloamtrade/sdk`) that depend on `snarkjs` and `circomlibjs` (GPL-3.0). The app loads them only when you open those tabs, as separate chunks.
