import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { BackendType } from "@aztec/bb.js";
import { chainOf, deploymentFor } from "@quietodds/lib";
import { Prover } from "@quietodds/lib/prover";
import type { Config } from "./config.ts";
import { createRelayer } from "./relayer.ts";
import { createApp } from "./server.ts";
import { createPublicReads } from "./public.ts";

/** The relayer app on `cfg.chainId`, shared by the Node server and the Vercel function. */
export async function buildApp(cfg: Config) {
  const transport = http(cfg.rpcUrl);
  const deployment = deploymentFor(cfg.chainId);
  const chain = chainOf(deployment);
  const relayer = createRelayer({
    publicClient: createPublicClient({ chain, transport }),
    walletClient: createWalletClient({ chain, transport, account: privateKeyToAccount(cfg.privateKey) }),
    prover: await Prover.create({
      threads: 1,
      // Serverless file systems are read-only outside /tmp; pin WASM so the
      // backend doesn't depend on the host's native binary support.
      ...(process.env.VERCEL ? { crsPath: "/tmp/bb-crs", backend: BackendType.Wasm } : {}),
      onError: (e) => console.error(`proof verification error: ${e instanceof Error ? e.message : String(e)}`),
    }),
    pool: cfg.pool,
    markets: cfg.markets,
    ppDepositor: cfg.ppDepositor,
    gloam: cfg.gloam,
    ethUsdFeed: cfg.ethUsdFeed,
    fees: cfg.fees,
  });
  const reads = createPublicReads({ deployment, chain, snapshotRpc: cfg.snapshotRpcUrl, uniswapKey: cfg.uniswapApiKey });
  return { relayer, app: createApp(relayer, { corsOrigin: cfg.corsOrigin, reads }) };
}
