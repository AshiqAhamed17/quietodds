// The whole QuietOdds stack on one machine, for the Playwright smoke tests:
//   anvil (:8645) -> DeployLocal -> relayer (:8789, in this process) -> the app (:3100)
// Playwright starts this as its web server and waits for the app's URL.
//   npx tsx e2e/stack.ts        (or just `npm run test:e2e -w app`)
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainOf, localDeployment, type LocalDeploymentJson } from "@quietodds/lib";
import { BackendType } from "@aztec/bb.js";
import { Prover } from "@quietodds/lib/prover";
import { createRelayer } from "../../relayer/src/relayer.ts";
import { createApp } from "../../relayer/src/server.ts";
import { createPublicReads } from "../../relayer/src/public.ts";
import { defaultFees } from "../../relayer/src/config.ts";
import { STACK } from "./stack-config.ts";

const ROOT = `${__dirname}/../../`;
const APP = `${ROOT}app`;
const children: ChildProcess[] = [];
const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

async function waitFor(url: string, init?: RequestInit) {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(url, init)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} never came up`);
}

// The app package isn't ESM, so no top-level await.
async function main() {
  // 1. A fresh chain and a fresh deployment.
  children.push(spawn("anvil", ["--port", String(STACK.anvilPort), "--silent"], { stdio: "ignore" }));
  await waitFor(STACK.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' });
  // --slow: anvil's automine leaves a transaction that doesn't fit the block pending forever.
  execFileSync("forge", ["script", "script/DeployLocal.s.sol", "--rpc-url", STACK.rpc, "--broadcast", "--slow"], {
    cwd: `${ROOT}contracts`,
    stdio: "ignore",
    env: { ...process.env, DEPLOYER_PRIVATE_KEY: STACK.deployerKey },
  });
  const local = JSON.parse(readFileSync(`${ROOT}deployments/quietodds-local.json`, "utf8")) as LocalDeploymentJson;
  const deployment = localDeployment(local, STACK.rpc);
  const chain = chainOf(deployment);
  console.log(`stack: pool ${local.ShieldedPool} on ${STACK.rpc}`);

  // 2. The relayer, with fees at their 0.05 USDC floor.
  const transport = http(STACK.rpc);
  const relayer = createRelayer({
    publicClient: createPublicClient({ chain, transport }) as never,
    walletClient: createWalletClient({ chain, transport, account: privateKeyToAccount(STACK.relayerKey) }),
    // WASM: the native backend's socket can time out while `next build` takes every core.
    prover: await Prover.create({ threads: 1, backend: BackendType.Wasm }),
    pool: deployment.pool,
    markets: deployment.markets,
    fees: { ...defaultFees, spendGas: 1n, redeemGas: 1n },
    log: (line) => console.log(`relayer: ${line}`),
  });
  const reads = createPublicReads({ deployment, chain });
  serve({ fetch: createApp(relayer, { reads, submitLimitPerMinute: 1000 }).fetch, port: STACK.relayerPort });
  console.log(`stack: relayer ${relayer.address} on ${STACK.relayerUrl}`);

  // 3. The app, built for this chain into its own folder (the normal .next stays untouched).
  const env = {
    ...process.env,
    NEXT_DIST_DIR: ".next-e2e",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_CHAIN_ID: "31337",
    NEXT_PUBLIC_LOCAL_DEPLOYMENT: JSON.stringify(local),
    NEXT_PUBLIC_LOCAL_RPC: STACK.rpc,
    NEXT_PUBLIC_RELAYER_URL: STACK.relayerUrl,
  };
  execFileSync("npx", ["next", "build"], { cwd: APP, env, stdio: ["ignore", "ignore", "inherit"] });
  children.push(spawn("npx", ["next", "start", "-p", String(STACK.appPort)], { cwd: APP, env, stdio: "ignore" }));
  await waitFor(STACK.appUrl);
  console.log(`stack: app on ${STACK.appUrl}`);
}

main().catch((e) => {
  console.error(e);
  for (const c of children) c.kill();
  process.exit(1);
});
