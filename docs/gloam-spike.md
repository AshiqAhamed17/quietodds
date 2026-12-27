# Spike: QuietOdds ⇄ Gloam

Phase 1.6.1. Question: can private funds move between [Gloam](https://gloam.trade) (a shielded pool for stablecoin payments) and a private QuietOdds balance without passing through a public address the user controls, in both directions?

Code: [`contracts/src/GloamBridge.sol`](../contracts/src/GloamBridge.sol) and [`scripts/gloam-spike/gloam-spike.ts`](../scripts/gloam-spike/gloam-spike.ts). Run on Ethereum Sepolia against Gloam's vault `0x465E…a0ef` (Groth16, final keys) with `@gloamtrade/sdk@0.18.0`.

## Result

**Both directions work, the funding one in a single transaction.** On 2026-12-25:

| Step | Tx | Gas |
|---|---|---|
| Shield 2 USDC from the wallet into Gloam, as a wallet-notes note (deposit index 0) | [`0x5701…7920`](https://sepolia.etherscan.io/tx/0x5701453104e5736bd4343cd94414aaccc98aa3348f52df89242534f600307920) | 1.53M |
| **Fund from Gloam:** `GloamBridge.fundFromGloam` unshields the 2 USDC note to a drop, collects 1.995 USDC (Gloam's 0.25% cash-out fee) and deposits it as QuietOdds note #97 | [`0x2b93…42e3`](https://sepolia.etherscan.io/tx/0x2b930d7407da5bbe938f8184265b2246208d85bd596ae86df5e8d7fd0c8f42e3) | 1.77M |
| **Cash out to Gloam, 1/3:** a private QuietOdds withdraw of 1 USDC to a drop (relayed) | [`0x2718…f5af`](https://sepolia.etherscan.io/tx/0x27182203190bb4574168f67fa52c7e1ef8d30f906dc1109b243e8c5e4db3f5af) | 4.87M |
| **2/3:** `GloamBridge.cashOutToGloam` collects the drop and shields 1 USDC into a new Gloam note | [`0xf1fc…07ef`](https://sepolia.etherscan.io/tx/0xf1fc84bdcf9f3d14c7b78af2c0120055c4b664cbc53758c3fcf06a21699007ef) | 1.77M |
| **3/3:** the note, sealed to the account's own Gloam address, posted on Gloam's payment board | [`0x9800…41d1`](https://sepolia.etherscan.io/tx/0x9800675b884f214a52191e47d06bab5d55f3026f957468883d69d003594641d1) | 0.17M |
| The account's wallet-notes scan (what the Gloam app runs) finds the 1 USDC as a received payment | — | — |

## How it works

Gloam's unshield proof binds only `[root, nullifier, asset, amount, to]`, and a QuietOdds withdraw binds only its recipient. Neither can carry "and then put it in this note". So the recipient is a **drop**: a CREATE2 address of `GloamBridge` whose salt is the hash of where the money goes next.

- **Into QuietOdds:** `salt = keccak256("quietodds", amount, precommitment, keccak256(ciphertext), relayer, fee)`.
- **Into Gloam:** `salt = keccak256("gloam", amount, commitment, relayer, fee)`.

Collecting a drop deploys a tiny contract at that address (`GloamDrop`), whose constructor hands its USDC to the bridge and leaves no code. The bridge then does what the salt says, and only that. Anyone may pay into a drop or collect it: someone who copies an unshield proof and sends it straight to the vault only moves the money to the drop, where the user's own destination is the only one that can collect it.

`fundFromGloam` does the unshield and the collection in one call, so if Gloam's cash-out fee turned out higher than planned (the collection comes up short), the whole call reverts and the Gloam note stays unspent. Cash-out is two transactions (the QuietOdds pool only lets the named relayer send a spend), and between them the money waits at the drop, where only the planned Gloam note can collect it.

The Gloam side uses **wallet notes**: one wallet signature derives the account's Gloam keys, the same way the Gloam app does. So QuietOdds can find the user's Gloam notes, and a cash-out sealed to their Gloam address shows up in their Gloam app.

## What we found on the way

| Finding | Impact | What we did |
|---|---|---|
| A cash-out's new Gloam note secret lived only in memory; a crash after the shield (a type error building the ticket) lost a 1 USDC test note | The real flow must not lose it | Seal the ticket to the user's Gloam address **before** any money moves, and keep it; the app shows it as a code the user can paste into Gloam if posting fails |
| Gloam's public leaf list (`gloam.trade/api/vault-leaves`) answers `unavailable` for Ethereum Sepolia (it works for its other networks) | The browser would have to walk the vault's history | QuietOdds serves the Gloam vault's public events from a cached route, checked against the vault's root, like the pool snapshot (both now served by the relayer) |
| Gloam's `gloamReadTransport` sends old ranges to Tenderly, which caps `eth_getLogs` at 1,400 blocks | ~300 requests for the vault's history | Read through publicnode (works directly, not over the mixnet) and the cached route |
| Ethereum Sepolia's cash-out fee is 0.25% (`readCashOutFeeBps`); the proof doesn't fix it | The planned amount can be off if the fee changes | The bridge requires at least the planned amount and gives any surplus to the relayer; a shortfall reverts |
| The Gloam SDK's Groth16 path needs `snarkjs` and `circomlibjs` (GPL-3.0), like Privacy Pools | Same licence question | Same answer: loaded only on its tab (Phase 1.7) |

## Questions for Gloam

1. Is paying an unshield to a not-yet-deployed CREATE2 address (a drop) fine with the vault and relay, and could `gloam.trade`'s relay submit `fundFromGloam`?
2. Could the leaf list serve Ethereum Sepolia?
3. Would they list QuietOdds as a partner once this is live?

## Decision

**Atomic funding through `GloamBridge`, and a two-step cash-out into the user's own Gloam address.** No stealth addresses or one-time keys are needed.
