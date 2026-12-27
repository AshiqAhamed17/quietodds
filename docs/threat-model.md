# QuietOdds threat model

What QuietOdds protects, who could attack it, and where the limits are. This covers the current public beta (v0.3) on Sepolia testnet. It is not audited yet.

## What we protect

1. **Funds.** Nobody can take, create or redirect money in the shielded pool.
2. **Unlinkability.** After a deposit, an observer can't tell which wallet placed a bet, picked a side, joined a batch, claimed a payout or made a withdrawal.
3. **Fair settlement.** Markets resolve to the real result, and payouts follow the pro-rata rule exactly.
4. **Swappers and LPs.** Swappers on our pool, and LPs, are protected from one-block sandwich attacks.

## Assumptions

- Poseidon is collision resistant.
- UltraHonk (KZG on BN254) is sound. The Noir compiler, Barretenberg and the generated Solidity verifiers are correct. This is not post-quantum.
- Ethereum (Sepolia) is live and finalises.
- The user's keys stay in their browser. Keys are derived from a wallet signature or a passkey and live in memory only.

## Actors

### Relayer

- **Can't:**
  - **Steal or redirect funds.** The recipient, relayer address, fee, action, market and side are all public inputs to the proof. Changing any of them makes the proof invalid.
  - **Replay a spend.** Nullifiers are stored on chain.
- **Can:**
  - **Refuse to relay (censorship).** Mitigation: the relayer is a stateless open-source service that anyone can run. If the relayer is down or can't send, the app offers to send the action from the user's own wallet: the proof names that wallet as relayer with fee 0, so only it can submit. The cost is privacy: that wallet shows as the sender, which links it to the action (and to deposits made from it). The app says so before the user switches, and never remembers the choice.
  - **See the proof's public inputs** (amount, market, side) and the requester's IP. It doesn't keep IP logs and rate-limits by IP in memory only. The amount, market and side become public on chain anyway.

### RPC node

- **The risk:** without protection, the node sees your IP read the Merkle tree, fetch your note's path and poll a market. Seconds later the relayer submits a spend against that root. That timing links your IP to the bet.
- **Mitigation:** every read the app makes goes through the EF's Anon-RPC mixnet (`app/lib/wagmi.ts`, `app/lib/anonRpc.ts`).
- **Pool history snapshot:** unlocking first loads the pool's past leaves and nullifiers from the relayer's `/pool-snapshot`, one CDN-cached file that every visitor gets, then scans only the newer blocks through the mixnet. (Old log ranges fail over the mixnet: publicnode's backends behind its exit nodes have pruned them.) Fetching the snapshot says no more than loading the page or asking the relayer for a fee quote. The browser checks the rebuilt tree's root with `ShieldedPool.isKnownRoot` and falls back to a full mixnet scan if it doesn't match, so a bad snapshot can't make you prove against fake leaves. It could hide a spent nullifier, which would only make a spent note look spendable until the relayer refuses it.
- **Gaps:**
  - Wallet transactions use the wallet's RPC.
  - The worker's one-time bootstrap read is direct.
  - After 3 failed mixnet requests in a row, reads go direct until the worker reconnects. The UI says so.

### On-chain observer

- **Sees:** deposits (public, from your wallet), relayed spends (amount, market, side, from the relayer), withdrawals (amount, recipient), and batch totals.
- **Can try to link you by:**
  - **Amounts:** for example, deposit 7.31 USDC and withdraw 7.26 later.
  - **Timing:** a deposit followed by a bet a moment later.
  - **A small anonymity set:** few users on testnet.
- **Mitigations:**
  - Round amounts work best.
  - Queued bets after a swap wait a random 1–10 minutes.
  - Batches merge everyone into one trade.
  - Change notes split balances.
- **Not solved:** strong timing and amount correlation with few users. Privacy grows with the number of users.

### Funding from Privacy Pools (0xbow)

"Deposit → From Privacy Pools" withdraws a Privacy Pools v2 note straight into `PrivacyPoolsDepositor`, which shields it into a new QuietOdds note in the same transaction. Our relayer sends it.

- **What stays hidden:** which Privacy Pools note paid in, the user's wallet, and who owns the new QuietOdds note. No wallet of the user's appears in the transaction.
- **What is public:** that some approved Privacy Pools note paid in, the amount, and the new note's commitment and encrypted backup.
- **Bound by the proof:** Privacy Pools binds `keccak256(abi.encode(params, noteData))` into the proof's context, and `params.data` holds the new note's precommitment, its backup, the relayer and the fee. A relayer can't swap in its own note, raise the fee or send it to another processor. `fund` also checks the relayer is the sender (or zero with no fee, for a self-submit).
- **Trust in the ASP:** Privacy Pools only lets approved deposits spend. 0xbow's Association Set Provider can delay a deposit (it stays PENDING; we've seen this take weeks on Sepolia) or reject it. A rejected deposit can only leave Privacy Pools by ragequit, to the original depositing address. QuietOdds can't help with either; the tab shows PENDING funds separately.
- **Linking by amount and timing:** the same advice as for deposits. A Privacy Pools deposit of 7.31 USDC followed by a 7.26 USDC fund is linkable by an observer. Round amounts and a gap help.
- **Reads skip Anon-RPC:** the SDK takes an RPC URL, not a transport, so Privacy Pools reads (note discovery, Merkle data) go straight to the RPC node, and ASP data comes from 0xbow's server. The node and 0xbow see the user's IP read Privacy Pools state, not which note is theirs: the SDK fetches whole sets, not per-note data.
- **Keys:** one wallet signature (0xbow's "Standardized Secret Derivation" message, separate from the QuietOdds key message) derives the Privacy Pools keys. They and the discovered notes live in the tab's memory only.
- **Code we load:** the SDK runs in the browser and makes the Privacy Pools proof. Its proving keys come from IPFS and are checked against the sha256 digests in the pinned circuit manifest.

### Funding from and cashing out to Gloam

"Deposit → From Gloam" and "Withdraw → To Gloam" move USDC between [Gloam](https://gloam.trade) and QuietOdds through `GloamBridge`.

- **Drops instead of bound calldata:** Gloam's unshield binds `[root, nullifier, asset, amount, to]` and a QuietOdds withdraw binds its recipient, so the recipient is a CREATE2 drop whose salt hashes the next destination (the new note, the relayer, the fee). Anyone can pay into a drop or collect it; only that destination can receive. A copied unshield proof only moves the money to the drop.
- **Funding is atomic:** the unshield and the deposit happen in one call. If Gloam's cash-out fee is higher than planned, the collection comes up short and the whole call reverts, leaving the Gloam note unspent.
- **Cash-out is two steps:** between the private withdraw and the shield, the money waits at the drop, where only the planned Gloam note can collect it. If the shield keeps failing (Gloam paused, a deposit limit), it stays there until it succeeds; the app checks Gloam's live limit first.
- **The new Gloam note's secret:** made in the browser, sealed to the user's Gloam address before any money moves, kept in local storage until Gloam has it, and posted on Gloam's payment board after the shield. If the post fails, the app shows the sealed code to paste into Gloam. Only that Gloam address can open it. Until the user's Gloam app sweeps it, the browser that made it could spend it.
- **What is public:** a Gloam unshield of that size to a contract-created address, a QuietOdds deposit from the bridge, and for cash-outs a QuietOdds withdraw to a drop and a Gloam deposit from the bridge. Amount and timing can link them, as with any deposit.
- **Keys:** one wallet signature of Gloam's wallet-notes message derives the Gloam keys, the same derivation the Gloam app uses. They stay in the tab's memory. A wallet that doesn't sign deterministically gets a different account (and finds nothing).
- **Reads and code:** Gloam's history comes from the relayer's `/gloam-snapshot` (the same cached file for everyone; the Gloam SDK checks the rebuilt tree's root against the vault before a spend uses it), newer blocks through Anon-RPC. The Gloam SDK fetches its proving keys from gloam.trade.
- **Trust in Gloam:** its vault and verifier, its owner's timelocked settings (fees, limits), and its payment board for discovery.

### Resolver (Chainlink CRE + data sources)

- **Who can report:** `ResolverReceiver` only accepts reports from the configured forwarder and workflow owner.
- **Price markets:**
  - They read Chainlink feeds.
  - `resolveFromFeed` is also permissionless, but only with a feed update at or after close time and no older than the staleness limit.
- **Sports and F1:**
  - Results come from ESPN, with median consensus across CRE nodes. That is a single data source, so a wrong ESPN result means a wrong resolution.
  - A market whose winning side has no stake is cancelled and refunded. The owner can cancel stale markets.
  - Future work: a multi-source check and a dispute window.
- **Current limit:** CRE runs as `cre workflow simulate --broadcast` from our machine, not a deployed DON. Until it is deployed, the trust is in our operator key plus the simulation forwarder. Moving to the DON is on the roadmap.

### Market creator (owner)

- **Can:**
  - Create markets (curated).
  - Set slippage within bounds.
  - Cancel stale markets and batches. Both refund 1:1.
  - Pause new deposits, and cap them per deposit and in total per asset (ShieldedPool guard rails, for a capped launch).
  - Propose a new resolver (Markets) or a new CRE forwarder and workflow owner (ResolverReceiver). The change is public on chain and only takes effect 2 days later, so anyone can see it coming and withdraw or wait for open markets to settle first. It can be cancelled during the wait.
- **Can't:**
  - Move user funds.
  - Pause or cap exits: withdrawals, bets, claims and refunds never check the pause or the caps (tested, plus a fuzzed invariant).
  - Change a market's outcome after it is resolved.
  - Swap the resolver instantly to settle a market their way.
- **Not done yet:** the owner is one key, not a multisig. A Safe is planned before mainnet.

### MEV searchers

- **Sandwiching a swap on our pool:**
  - The hook stores the price at the start of the block.
  - A swap that reverses the block's move pays `base + (P₂ − P₀)/P₀`.
  - One-for-zero swaps that would beat the block-start price have the difference skimmed to LPs.
- **Proof:** `lean/QuietOdds/Sandwich.lean` proves a one-block sandwich isn't profitable under that fee. `capped_fee_counterexample` shows the 50% cap stops protecting once the price more than doubles in a block.
- **Not covered:** multi-block attacks.
- **Sandwiching a batch:**
  - `minOut` comes from Chainlink minus slippage, so a manipulated pool makes `executeBatch` revert instead of filling badly.
  - A front-run before a batch only gives the batch a better price.
  - The BatchSwapper is exempt from the directional fee, because two opposite batches can run in one block.
- **Dust griefing on batches:** minimum join is 1 USDC or 0.0005 WETH.

## Contract-level risks

| Risk | Mitigation |
|---|---|
| Value created inside the circuit by field wraparound | 128-bit range checks on every amount; `spend_conserves_value` proves the field equation then holds over ℕ |
| Payout rounding drains the pot | `payout = ⌊x·num/den⌋` pinned by range-checked remainder (`redeem_payout_exact`); `pro_rata_conserves` proves the sum ≤ pot; dust stays in the pool |
| User chooses their own payout ratio | `num/den/side` come from `Markets.redeemTerms` / `BatchSwapper.redeemTerms`, not the user |
| Double spend | Nullifier set; reused nullifier reverts (tested). A two-note spend burns both nullifiers and can't name the same note twice (circuit and contract both check) |
| Stale or fake Merkle root | 64-root history; unknown root reverts (tested) |
| Hook delta accounting errors | PoolManager enforces zero net deltas; fuzz over all 4 swap shapes checks the taken amount and balances |
| Reentrancy via hook → pool deposit | The pool takes hook deposits through its normal `deposit` path; `nonReentrant` on spend, redeem, executeBatch and donateFees |
| `PrivacyPoolsDepositor` keeps or redirects funds | No admin and no other entry point; it pays the fee to `relayer` and deposits `received − fee` in the same call, and holds nothing after (tested). A note in another token pays it nothing and reverts. Tampered `data` fails Privacy Pools' context check (tested against a mock vault with the same rules, and live on Sepolia) |
| `GloamBridge` keeps or redirects funds | No admin; each drop can be collected once, only into the destination its salt commits to; holds nothing after a call (tested: front-run unshield, wrong parameters, short payout, double collection, bad shield proof) |
| Pool insolvency | Invariant test: token balance ≥ unspent notes + pending batch inputs |

## Note loss

- **Recovery:** keys are deterministic (the same wallet signature or passkey gives the same keys), and every note is posted on chain encrypted to the viewing key. Logging in on a new browser rescans and recovers everything.
- **Risks:**
  - Losing the wallet or passkey loses the notes.
  - Anyone with the viewing key can see (not spend) your history.

## Out of scope

- A compromised browser or extension: it can read keys from memory.
- Front-end supply chain: the app is served from Vercel.
- Network-level attacks on the relayer or Vercel.
- Legal and compliance questions around private betting.
