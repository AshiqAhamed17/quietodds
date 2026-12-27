# Changelog

All notable changes to QuietOdds. Dates are in UTC.

## [Unreleased]

### Added

- **Fund from Privacy Pools v2.** "Deposit → From Privacy Pools" moves an approved Privacy Pools note into a private QuietOdds balance in one relayed transaction, with no user wallet in it. New contract `PrivacyPoolsDepositor` on Sepolia (`0x418C…783E`), relayer route `POST /pp-fund`, and `encodeFundingData` / `ppFundBody` / `relayerApi.ppFund` in `@quietodds/lib`.
- `scripts/pp-e2e.ts` (Privacy Pools deposit → fund → private bet on Sepolia) and `scripts/pp-ui-smoke.ts` (the tab in a real browser).
- **Fund from and cash out to Gloam.** "Deposit → From Gloam" moves a Gloam note into a private QuietOdds balance in one relayed transaction; "Withdraw → To Gloam" sends part of the private balance into the user's own Gloam address. New contract `GloamBridge` on Sepolia (`0xe662…14a3`), using one-time CREATE2 drops so neither direction can be redirected; relayer routes `POST /gloam-fund` and `POST /gloam-cashout`; a cached, root-checked `/api/gloam-snapshot`. Spike write-up in `docs/gloam-spike.md`.
- Privacy Pools sections in the README and threat model; the spike write-up in `docs/privacy-pools-spike.md`.
- **Send it yourself when the relayer is down.** If the relayer doesn't answer or can't send, bets, withdrawals, batch joins and claims offer "Send from my wallet": the proof names the user's wallet as relayer with fee 0 and the wallet sends it. The app warns first that the wallet then shows as the sender, and the choice resets on reload. `selfRelay` / `submitSpend` / `submitRedeem` in `@quietodds/lib`, a self-submit proof fixture and tests, and `scripts/self-submit-e2e.ts` (run on Sepolia).
- **App smoke tests.** `npm run test:e2e -w app` brings up anvil, a fresh `DeployLocal`, the relayer and a production build of the app (`app/e2e/stack.ts`), then Playwright checks every page and runs the private flow in a real browser with real proofs: deposit, relayed bet, portfolio, second deposit, and one withdraw of everything from two notes. A small injected wallet forwards to anvil's dev accounts. Runs in CI. `localDeployment` in `@quietodds/lib` builds a chain-31337 deployment from `DeployLocal`'s output.
- **IPFS build.** `npm run build:ipfs -w app` exports the app as static files, packs a CAR and records its root CID in `app/lib/ipfs.json`; `/verified` shows the CID with gateway links. Same commit, same CID (fixed build id; the record is left out of the export so committing it doesn't change it). The pool and Gloam snapshots and the Uniswap Trading API proxy moved from Next.js API routes to the relayer (`GET /pool-snapshot`, `GET /gloam-snapshot`, `POST /uniswap/:action`; `UNISWAP_API_KEY` now goes on the relayer). Market pages moved to `/market?id=N`; the Vercel build redirects old `/markets/N` links.
- **Two-note spends (join-split).** A bet, batch join or withdrawal can now combine your two largest notes, so you're no longer capped at your largest note. New circuit `circuits/spend2` (47k gates, 9 tests), `Spend2Verifier`, and `ShieldedPool.spend2`, which shares `spend`'s checks and routing and also rejects the same note twice; Lean theorem `spend2_conserves_value`. The relayer's `POST /spend` takes an optional `nullifierHash2`; `buildSpend({ note2 })`, `pickNotes` and `maxSpendable` in `@quietodds/lib`; wallet sync reads the new `SpendSecondNote` event. The app picks one or two notes on its own and shows what one action can use.

### Changed

- Relayer errors from other contracts' reverts show the error selector instead of "unknown".
- **v4 redeploy on Sepolia** for `spend2`: new ShieldedPool, Markets, BatchSwapper, ResolverReceiver, hook and pool, PrivacyPoolsDepositor and GloamBridge; the spend and redeem verifiers are reused. The v3 pool's liquidity was moved over (`script/RemoveLiquidity.s.sol`), and the v3 market set reopened (`npm run markets -w scripts -- v4`). The e2e passed on v4, ending with a two-note withdraw. v3 files are in `deployments/v3/`.
- **Guard rails (v3 redeploy on Sepolia).** `ShieldedPool` now has an owner who can pause new deposits (`setDepositsPaused`) and cap them per deposit and in total per asset (`setLimits`); spends and redeems never check either, so exits can't be paused. Changing the resolver (`Markets.proposeResolver` / `acceptResolver`) or the CRE forwarder and workflow owner (`ResolverReceiver.proposeConfig` / `applyConfig`) now waits 2 days. Unit tests plus a fuzzed invariant that exits never fail and deposits always follow the limits. The deposit form shows the pause and the limits. New addresses in the README; v2 files in `deployments/v2/`.
- **Chain-agnostic config.** Deployments are a `Record<chainId, Deployment>` (`deploymentFor`, `chainOf` in `@quietodds/lib`); the app reads `NEXT_PUBLIC_CHAIN_ID` and the relayer `CHAIN_ID` (both default to Sepolia). Forge scripts read every external address from `deployments/<network>.json` with `vm.parseJson` and write `*-<network>.json`; the CRE target configs are generated from the same files (`bun run sync-config`). Privacy Pools, Gloam and Anon-RPC switch off on a chain that doesn't list them.
- On testnet the relayer caps fees at 0.10 USDC / 0.00005 WETH per call, so a Sepolia gas spike doesn't price users out.

### Fixed

- Unlocking could fail with Anon-RPC on ("pruned history unavailable"): old log ranges fail over the mixnet. The app now loads past pool events from a cached, root-checked snapshot (`/api/pool-snapshot`) and scans only new blocks; pruned-history errors also get more retries.

## [0.3.0] - 2026-11-28

The first release as a standalone project: the same contracts on Sepolia, tidied into a public beta.

### Changed

- The app reads as a product in public beta. Event branding and demo wording are gone.
- One "Public beta · Sepolia testnet" badge in the nav, driven by the chain config, replaces the scattered "On Sepolia" captions.
- The nav follows the product: Markets · Portfolio · Deposit · Swap · Batch · Security.
- The README leads with the product, its status and how to try it. The Sepolia transaction log moved to [`docs/sepolia-runs.md`](docs/sepolia-runs.md).
- The threat model describes the current beta.
- Uniswap v4 feedback moved to [`docs/feedback/uniswap-v4.md`](docs/feedback/uniswap-v4.md).

### Added

- A footer on every page: Docs, Security, Threat model, GitHub and the network status.
- A page title and description for every page, a QuietOdds icon and a share image.
- A "Market not found" page for unknown market ids.
- `SECURITY.md`, `CONTRIBUTING.md` and this changelog.
- CI on GitHub Actions for circuits, contracts, the TypeScript packages, the CRE workflow and the app.

### Fixed

- Test and replay markets no longer show on the markets board. They stay on chain, reachable by URL, and still appear in your portfolio if you hold a position.
- A non-numeric market id in the URL no longer crashes the market page.
- Batch details on small screens are readable rows instead of a cramped grid.

## [0.2.0] - 2026-11-08

Built at ETHGlobal Mumbai 2026.

### Added

- Shielded pool with Poseidon notes in a depth-20 Merkle tree and nullifiers.
- Noir circuits `spend` and `redeem`, with UltraHonk proofs made in the browser.
- Private betting on football, F1 and crypto price markets, with pari-mutuel payouts.
- A relayer that verifies, simulates and submits proofs, so the user's wallet never appears.
- A Uniswap v4 hook that shields part of a swap into the pool, with a directional anti-sandwich fee and a skim donated to LPs.
- Private batch swaps through `PoolManager.unlock`, with a Chainlink price floor.
- A Chainlink CRE workflow that resolves markets, executes batches and donates fees.
- Anon-RPC for every read the app makes.
- Lean 4 proofs of the money rules, and a `/verified` page with live results.

[Unreleased]: https://github.com/AshiqAhamed17/quietodds/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/AshiqAhamed17/quietodds/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/AshiqAhamed17/quietodds/releases/tag/v0.2.0
