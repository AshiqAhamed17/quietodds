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
  - **Refuse to relay (censorship).** Mitigation: the relayer is a stateless open-source service that anyone can run. A proof can be sent by any address, and the pool doesn't care who submits it. There is no self-submit button in the UI yet.
  - **See the proof's public inputs** (amount, market, side) and the requester's IP. It doesn't keep IP logs and rate-limits by IP in memory only. The amount, market and side become public on chain anyway.

### RPC node

- **The risk:** without protection, the node sees your IP read the Merkle tree, fetch your note's path and poll a market. Seconds later the relayer submits a spend against that root. That timing links your IP to the bet.
- **Mitigation:** every read the app makes goes through the EF's Anon-RPC mixnet (`app/lib/wagmi.ts`, `app/lib/anonRpc.ts`).
- **Pool history snapshot:** unlocking first loads the pool's past leaves and nullifiers from `/api/pool-snapshot`, one CDN-cached file that every visitor gets, then scans only the newer blocks through the mixnet. (Old log ranges fail over the mixnet: publicnode's backends behind its exit nodes have pruned them.) Fetching the snapshot says no more than loading the page. The browser checks the rebuilt tree's root with `ShieldedPool.isKnownRoot` and falls back to a full mixnet scan if it doesn't match, so a bad snapshot can't make you prove against fake leaves. It could hide a spent nullifier, which would only make a spent note look spendable until the relayer refuses it.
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
- **Can't:**
  - Move user funds.
  - Change a market's outcome after it is resolved.
- **Not done yet:** no multisig or timelock. Both are planned before mainnet.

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
| Double spend | Nullifier set; reused nullifier reverts (tested) |
| Stale or fake Merkle root | 64-root history; unknown root reverts (tested) |
| Hook delta accounting errors | PoolManager enforces zero net deltas; fuzz over all 4 swap shapes checks the taken amount and balances |
| Reentrancy via hook → pool deposit | The pool takes hook deposits through its normal `deposit` path; `nonReentrant` on spend, redeem, executeBatch and donateFees |
| `PrivacyPoolsDepositor` keeps or redirects funds | No admin and no other entry point; it pays the fee to `relayer` and deposits `received − fee` in the same call, and holds nothing after (tested). A note in another token pays it nothing and reverts. Tampered `data` fails Privacy Pools' context check (tested against a mock vault with the same rules, and live on Sepolia) |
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
