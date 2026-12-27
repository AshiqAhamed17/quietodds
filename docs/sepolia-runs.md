# Sepolia runs

A record of real end-to-end runs on Ethereum Sepolia with the v0.2 contracts (November 2026). Every hash is a real Sepolia transaction and links to Etherscan. These runs were first recorded for the ETHGlobal Mumbai 2026 build; see [CHANGELOG.md](../CHANGELOG.md).

## Full flow with three wallets

The run used three test wallets (Priya, Rahul and Arjun), the live relayer, the v4 hook and CRE. Script outputs are in [`deployments/batch-e2e-sepolia.json`](../deployments/batch-e2e-sepolia.json).

**Look at the sender of each private action. It is always the relayer, never the user.**

| # | Step | Tx |
|---|---|---|
| 1 | Priya deposits 4 USDC (public, from her wallet) | [0x5a0b…2bab](https://sepolia.etherscan.io/tx/0x5a0bb2f6997e26864995e954295219b05ab62c071a20a4c197f96bf8d7482bab) |
| 1 | Rahul deposits 4 USDC | [0x4b04…72c0](https://sepolia.etherscan.io/tx/0x4b04b6a09348c9ee78c7ecc7219445f1a3a61d792d3e78e9546c2f18e7fb72c0) |
| 1 | Arjun deposits 4 USDC | [0x0d79…7e8a](https://sepolia.etherscan.io/tx/0x0d7917367ec9cf4df1226d7b148163776eb868330eebb3fa6b4b6a1957bb7e8a) |
| 2 | Priya's private bet, 1 USDC on side 0 (relayed) | [0x6945…9f2c](https://sepolia.etherscan.io/tx/0x6945c16a0adb39e6e56be730c774b8322e265d4a1b5e32879562cae31df49f2c) |
| 2 | Rahul's private bet, 1 USDC on side 2 (relayed) | [0x8618…7f27](https://sepolia.etherscan.io/tx/0x8618f9beec71990c2f13926acb065c284a25bed1eaf34dad0a9ca4f83131d27f) |
| 2 | Arjun's private bet, 1 USDC on side 1 (relayed) | [0xdee5…e624](https://sepolia.etherscan.io/tx/0xdee508bcde25762d4e1678de49df38f273d31254f1b16dfba7ba225687c0e624) |
| 2 | Swap 2 USDC → ETH through the hook, shielding 1 USDC in the same swap | [0x9240…7473](https://sepolia.etherscan.io/tx/0x924058a19bb4e1166c93f1373f78dea718659ebd9f9514121863f86e043d7473) |
| 2 | …the queued private bet from that shielded USDC, minutes later (relayed) | [0x135f…9d9b](https://sepolia.etherscan.io/tx/0x135f6fcabacc1873ae01eb680e70b0972c200afcfbb79a17b01766c5eac49d9b) |
| 3, 5, 7 | **One CRE report:** resolves market 1 (Arsenal), swaps batch #1 through the v4 pool (3.2 USDC → 0.001393 WETH, floor 0.001370) and donates 0.03 USDC of fees to LPs | [0xc74f…80e7](https://sepolia.etherscan.io/tx/0xc74f806af868206ff80adb6b14515d8b70506473753788e6bf15b389bbb080e7) |
| 5 | Priya, Rahul and Arjun join batch #1 privately (relayed) | [0xd12e…5e56](https://sepolia.etherscan.io/tx/0xd12e9690efd9847545098ea1d6976557464d240e4022dee1aaa93efedfa45e56), [0xf8b1…3c8c](https://sepolia.etherscan.io/tx/0xf8b1fe608871e839ef089df48591ea7f7473144d1b5415ff6edfba7f072e3c8c), [0x2bb1…0ad8](https://sepolia.etherscan.io/tx/0x2bb17e5b437db15c182ef2374ff9f234dd8ff40799dfdcc3d95c42ffdd9d0ad8) |
| 6 | Three batch tickets redeemed for hidden WETH notes (relayed) | [0xe378…34d0](https://sepolia.etherscan.io/tx/0xe378c3921459905bf6e7a98005706b2d0c44a333a20a5be11687dd5eb7cb34d0), [0x5b14…3bdb](https://sepolia.etherscan.io/tx/0x5b14af719bc1c7707f86eb0cff9d9d1a7c4ad07af868045cf22ca7a959f93bdb), [0xb964…9d0c](https://sepolia.etherscan.io/tx/0xb964c72fe2910d1d5df02951926b91ab425f96c6215cd3402d91aca544879d0c) |
| 4 | Rahul claims his win on market 1: 2.97 USDC as a hidden note (relayed) | [0x1045…3cec](https://sepolia.etherscan.io/tx/0x104513473c8d9b91992feed13052d1367ad89a84fd4cc5706e4786784e503cec) |
| 8 | Priya withdraws 0.000482 WETH to a **fresh address with 0 ETH** ([`0x5c69…B317`](https://sepolia.etherscan.io/address/0x5c6926b24f016518dC510f203a3455220A5fB317), nonce 0) | [0x24fb…f566](https://sepolia.etherscan.io/tx/0x24fbf8602c04d2d13dd9307fec64814ae1dbefa38ea5000ea4bd49156270f566) |

## From the live app (browser proofs)

| Step | Tx |
|---|---|
| Private bet placed from quietodds.vercel.app | [0xf5df…0c1d](https://sepolia.etherscan.io/tx/0xf5df610021a0080599e351119412c7acb629bc74bb3d27688f72696c950f0c1d) |
| Batch #3 executed from the batch page (permissionless) | [0xfc50…c7ef](https://sepolia.etherscan.io/tx/0xfc50f7af4756eeeae8c1558dfa615a3c6725e6f002b4e654707fe55b0f62c7ef) |
| Swap through the hook from the swap page, shielding 3 USDC | [0x66e9…2d64](https://sepolia.etherscan.io/tx/0x66e90117827555d49592aa2d0f35f116a14958127fd2b415e502ee5947222d64) |
| Private bet of 5 USDC on the F1 replay market #21 | [0x0ee6…e383](https://sepolia.etherscan.io/tx/0x0ee65e35d0b0be08466f80b246584c1a80228b251ff4776f40bf8209841de383) |
| CRE resolves the F1 replay from ESPN (Verstappen), cancels an empty market, donates fees | [0xfbef…e3f8](https://sepolia.etherscan.io/tx/0xfbef8a32c38e693c48876dcd3d31df9ecdec38f0a37ff909d22179e91eafe3f8) |
| Winnings claimed as a hidden note | [0x9f52…a52a](https://sepolia.etherscan.io/tx/0x9f52b342ac58886651dc0ef607c34c6194e8b9631d12d140414ba95a9deaa52a) |
| CRE resolves a Chainlink price market (ETH > $2,300), cancels three ESPN markets that got no bets, and donates fees, in one report | [0x30ff…12c1](https://sepolia.etherscan.io/tx/0x30ff9752b0b87244a26f024cddddd481dde39a5f81e360b39b86a9b5e16212c1) |

## Funding from Privacy Pools v2

Run with `scripts/pp-e2e.ts`, `scripts/pp-spike/` and `scripts/pp-ui-smoke.ts` (all from USER2).

| Step | Tx |
|---|---|
| Deposit 2 USDC into Privacy Pools (public) | [0xd958…f250](https://sepolia.etherscan.io/tx/0xd95808d942287e6544d1a07e17242c7904e34b24d412f44de629caa62309f250) |
| Spike: a Privacy Pools `transact` with our own processor and `data`, paying out 1 USDC (1.26M gas) | [0xd392…417e](https://sepolia.etherscan.io/tx/0xd392dc3a408708a51b1a7335e441e0eb8ad1ba2b86e11967e544d4da0e71417e) |
| From the deposit page in a browser: 0.95 USDC from Privacy Pools → 0.9 USDC private note + 0.05 relayer fee, through `PrivacyPoolsDepositor` (2.29M gas, proved in the browser in ~40 s) | [0x3324…6062](https://sepolia.etherscan.io/tx/0x3324a9dd83f637610c94b434212be5e31a0cb72ee0fceb86c1f7d4a74fb76062) |
| Private bet of 0.2 USDC on market #42 from that balance (relayed) | [0x903d…634a](https://sepolia.etherscan.io/tx/0x903d764ddb633529ee42a4247cb738c654c0b4b7a35c4ecbb5b624acbd98634a) |
| `pp-e2e run 1.5` through the live relayer: a second Privacy Pools deposit of 2 USDC (public) | [0x4ea1…39cd](https://sepolia.etherscan.io/tx/0x4ea1cf1490af517a116abaa4335baa1cf9fe13b6ac118207d8affadda76839cd) |
| …once approved: 1.55 USDC from it → a 1.5 USDC private note + 0.05 relayer fee (proved in 17 s in Node, 2.26M gas) | [0x7f94…9d86](https://sepolia.etherscan.io/tx/0x7f942066229a3d63b7216f61c4e3f2161c0d2cbdcb82e0d21cb54bb39fd49d86) |
| …and a 0.2 USDC private bet from that new note (relayed) | [0x2ed7…32c5](https://sepolia.etherscan.io/tx/0x2ed7bd0f27c01764ad351cb83afda44a7d222ecf1ee0b0916e37db14d26132c5) |

## Gloam

From USER2, against Gloam's Sepolia vault through `GloamBridge`. The spike ([`scripts/gloam-spike`](../scripts/gloam-spike), stand-in relayer) and the browser runs ([`scripts/gloam-ui-smoke.ts`](../scripts/gloam-ui-smoke.ts)):

| Step | Tx |
|---|---|
| Spike: fund from Gloam, a 2 USDC note → note #97 (1.995 USDC), one transaction | [0x2b93…42e3](https://sepolia.etherscan.io/tx/0x2b930d7407da5bbe938f8184265b2246208d85bd596ae86df5e8d7fd0c8f42e3) |
| Spike: cash out 1 USDC — withdraw to a drop, shield, payment-board post | [0x2718…f5af](https://sepolia.etherscan.io/tx/0x27182203190bb4574168f67fa52c7e1ef8d30f906dc1109b243e8c5e4db3f5af), [0xf1fc…07ef](https://sepolia.etherscan.io/tx/0xf1fc84bdcf9f3d14c7b78af2c0120055c4b664cbc53758c3fcf06a21699007ef), [0x9800…41d1](https://sepolia.etherscan.io/tx/0x9800675b884f214a52191e47d06bab5d55f3026f957468883d69d003594641d1) |
| Browser, "From Gloam": a 1 USDC note → 0.948 USDC private (23 s) | [0x7fa0…04b5d](https://sepolia.etherscan.io/tx/0x7fa0be18997d9ad4e99d9eedc8eafddc0b8a8004053dd3ad6f36eef505304b5d) |
| Browser, "To Gloam": 0.5 USDC into the account's Gloam address (62 s) | [0x7699…b216a](https://sepolia.etherscan.io/tx/0x769927d03eca3a561da11f46fa80e17eb15eae5ad6f7a218564cfebb110b216a) |

The end-to-end run (`npx tsx gloam-spike.ts e2e`) through the relayer's `/gloam-fund` and `/gloam-cashout` routes ([`deployments/gloam-e2e-sepolia.json`](../deployments/gloam-e2e-sepolia.json)):

| Step | Tx | Gas |
|---|---|---|
| Shield 2 USDC from the wallet into Gloam (public) | [0x6532…d1b3](https://sepolia.etherscan.io/tx/0x6532860f218f0df9c1c3fd899324046a80604c9140cd9d504ae2719a4dc0d1b3) | 1.54M |
| Fund from Gloam: a 0.5 USDC note → a 0.44875 USDC private note (relayed) | [0xd9b5…f12e](https://sepolia.etherscan.io/tx/0xd9b5fe56f039c5da7643ead4c20ffb70f34966ea7ce956b56c1d02bf7d75f12e) | 1.68M |
| Private bet of 0.2 USDC on market #42 from that note (relayed) | [0x5b9a…1c58](https://sepolia.etherscan.io/tx/0x5b9a8af8a78e1f3ad29ebdebf77e45b3f87c9996baf563b46d5f2ae0b59c1c58) | 5.61M |
| Cash out 1/2: private withdraw of 0.55 USDC to a drop (relayed) | [0x628a…2538](https://sepolia.etherscan.io/tx/0x628a9b0b3df45493f8656a47bbaa88f4069b29d30de4ca289a57224736f22538) | 4.87M |
| Cash out 2/2: the drop → a 0.5 USDC Gloam note, and its sealed ticket on the payment board (one relayer request) | [0x5ff1…77b4](https://sepolia.etherscan.io/tx/0x5ff18e7417022753325bac7e4aad0072b6dbca9fb74145b83c07f3befbef77b4), [0x6b1c…8e9a](https://sepolia.etherscan.io/tx/0x6b1cf947bb6499656b164b6198aa11935f2fde203dec17790145509b11168e9a) | 1.77M + 0.17M |

The account's Gloam scan then finds the 0.5 USDC as a received payment.

## v4 run: two-note spends (December 2026)

The v4 contracts add `ShieldedPool.spend2`. The full e2e ran again on them (`npm run e2e -w scripts`), and its last step now joins two notes. Script outputs are in [`deployments/e2e-sepolia.json`](../deployments/e2e-sepolia.json); the v3 run is in `deployments/v3/`.

| Step | Tx | Gas |
|---|---|---|
| CRE resolves the E2E replay market (Arsenal) | [0x0ce9…c499](https://sepolia.etherscan.io/tx/0x0ce97fed311da27206c927444daea3d00a9f3c86cf50e67cbec2427f83f4c499) | 0.41M |
| Rahul claims 9.9 USDC privately (relayed) | [0xf408…7ae7](https://sepolia.etherscan.io/tx/0xf40854409b63db3a8ff74cb8a447896cbb7cbe7c770cf38d4e2c8d997a887ae7) | 4.88M |
| **Two notes, one action:** Rahul withdraws 13.75 USDC, his 9.85 USDC winnings plus his 3.95 USDC bet change, to a fresh address (relayed `spend2`) | [0xd206…af6b](https://sepolia.etherscan.io/tx/0xd2062a895d039956bd60ede70831d3b1c65f86cdb9b4bb5be8470ceb8bebaf6b) | 5.19M |

Neither note alone covers 13.75 USDC. Before v4 this took two withdrawals, and two transactions to the same fresh address would link them.

## v3 run and self-submit (December 2026)

The v3 contracts (deposit caps, resolver timelock). Script outputs are in [`deployments/v3/e2e-sepolia.json`](../deployments/v3/e2e-sepolia.json).

| Step | Tx |
|---|---|
| CRE resolves the E2E replay market (Arsenal) | [0xef55…26ea](https://sepolia.etherscan.io/tx/0xef557bf371b63b6d92b11251b5dfda141515399ebbf7397e2d7551bea55226ea) |
| Rahul claims 9.9 USDC privately (relayed) | [0x4a12…26fc](https://sepolia.etherscan.io/tx/0x4a1263509058fa89318a92a7a973a90332fb85f831bb5567689f82fad3f126fc) |
| Rahul withdraws 9.7 USDC to a fresh address (relayed) | [0xfc37…8b64](https://sepolia.etherscan.io/tx/0xfc374ab92372d231f4b3222a7efec0dd2ab47c39c32907d800204c472e7b8b64) |
| **No relayer:** Rahul withdraws his last 3.95 USDC to a fresh address, sent from his own wallet with fee 0 (`npm run self-submit -w scripts`) | [0x0355…c3da](https://sepolia.etherscan.io/tx/0x0355ab0cc786365bcd1024cc51eb03523a773735ad784306b4666634d022c3da) |

The last one is what the app's "Send from my wallet" fallback does. Its sender is Rahul's wallet, which is the privacy cost.

## Typical Sepolia gas

| Action | Gas |
|---|---|
| Deposit | 1.2M |
| Relayed private bet | ~6.0M (UltraHonk verify ≈ 2.4M plus two tree inserts) |
| Batch join | 5.7M |
| Redeem | 4.9M |
| Withdraw | 5.0M |
| Withdraw from two notes (`spend2`) | 5.2M |
| Shielded swap | 1.4–1.9M |
| Fund from Privacy Pools (`PrivacyPoolsDepositor.fund`) | 2.3M |
| Fund from Gloam (`GloamBridge.fundFromGloam`) | 1.7–1.8M |
| Cash out to Gloam (`GloamBridge.cashOutToGloam` + board post) | 1.8M + 0.17M |
| CRE report (resolve + batch + donate) | 1.46M |
