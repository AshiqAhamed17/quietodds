# QuietOdds relayer

Submits users' spend and redeem proofs and pays the gas, so a user's wallet never
appears next to their bets. It is untrusted: every proof binds the relayer's
address and fee, so it can only submit a call exactly as the user built it.

| Route | |
|---|---|
| `GET /health` | relayer address, ETH balance, latest block |
| `GET /fee-quote` | minimum fee per call kind, in USDC/WETH base units |
| `POST /spend` | `{ args: SpendArgs, nullifierHash2?, proof, changeCiphertext, outCiphertext }` (bet, batch join or withdraw). With `nullifierHash2` the proof is a two-note spend2 proof and the relayer calls `ShieldedPool.spend2`; same fee. |
| `POST /redeem` | `{ args: RedeemArgs, proof, outCiphertext }` |
| `POST /gloam-fund` | `{ unshield, into }`: a Gloam note into a new private note, through `GloamBridge.fundFromGloam` |
| `POST /gloam-cashout` | `{ into, shieldProof, ticket }`: collects a cash-out drop into a Gloam note (`GloamBridge.cashOutToGloam`), then posts the sealed ticket on Gloam's payment board |
| `GET /pool-snapshot` | The pool's leaves and nullifiers as one CDN-cached JSON file (the app rebuilds the tree and checks its root on chain). `POOL_SNAPSHOT_RPC_URL` sets a full-history node; default: the chain's public RPC |
| `GET /gloam-snapshot` | Gloam's vault events, payment-board posts and leaf list, cached the same way |
| `POST /uniswap/:action` | `quote`, `check_approval` or `swap` on the Uniswap Trading API for this chain only; the key (`UNISWAP_API_KEY`) stays on the relayer |
| `POST /pp-fund` | `{ proof, data, noteData }`: a Privacy Pools v2 withdrawal into a new private note, through `PrivacyPoolsDepositor.fund` |

Live: https://quietodds-relayer.vercel.app

Bigints are decimal strings; `spendBody` / `redeemBody` / `ppFundBody` / `gloamFundBody` / `gloamCashOutBody` / `relayerApi` in `@quietodds/lib` build them.

Before sending, it checks the proof names this relayer and pays at least the
quoted fee, the root is known and the nullifier unspent, then verifies the proof
with bb.js and simulates the call. Gas limits come from the node's estimate
(Sepolia prices storage far above what local tooling assumes). Sends are
serialized; a nullifier already in flight is refused.

For `/pp-fund`, `data` is `encodeFundingData({ precommitment, ciphertext, relayer, fee })`,
which the Privacy Pools proof binds. The relayer checks it names this relayer
and pays the quoted `ppFund` fee, then simulates: the simulation runs PoolVault's
own Groth16 verifier, so a bad proof is refused before any gas is spent. A
self-submit (`relayer` = zero, fee 0) is sent from the user's wallet instead.

No request bodies, IPs or ciphertexts are logged; the rate limiter keeps
per-IP counters for one minute only.

```sh
npm start            # reads ../.env: RELAYER_PRIVATE_KEY, SEPOLIA_RPC_URL (or RELAYER_RPC_URL)
npm test             # anvil + DeployLocal + full deposit/bet/redeem/withdraw + pp-fund (mock vault)
```

Optional env: `CHAIN_ID` (11155111; any chain in `lib/src/deployments.ts`, which then
needs `RELAYER_RPC_URL`), `PORT` (8787), `CORS_ORIGIN` (*), `RELAYER_RPC_URL`,
`RELAYER_SPEND_GAS`, `RELAYER_REDEEM_GAS`, `RELAYER_PP_FUND_GAS`, `RELAYER_MIN_FEE_USDC`,
`RELAYER_MAX_FEE_USDC`, `RELAYER_MAX_FEE_WETH`.

Fees follow gas cost between a floor (0.05 USDC) and an optional cap. On testnets
the cap is on by default at 0.10 USDC / 0.00005 WETH per call: testnet gas is
free, so the relayer pays the rest during a gas spike. Set a cap to `none` to
turn it off. Keep the relayer topped up with Sepolia ETH: with the cap on,
`GET /health` balance is what limits how many calls it can send.

## Deploy (Vercel)

The relayer runs as one Vercel Node function, built locally with the Build
Output API (esbuild bundle + bb.js's linux WASM/binary) and uploaded prebuilt:

```sh
vercel link --project quietodds-relayer          # once
vercel env add RELAYER_PRIVATE_KEY production --sensitive   # once, paste the key
vercel env add SEPOLIA_RPC_URL production                   # once
npm run deploy -w relayer
```

The project is not connected to GitHub: a Git-triggered build would replace
this prebuilt function with an empty site. Deploy only with `npm run deploy`.

A warm instance serves requests in order, so nonces don't collide; the
function may run up to 300s while it waits for a receipt.
