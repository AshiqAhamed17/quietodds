import { http, createConfig } from "wagmi";
import { injected } from "wagmi/connectors";
import { CHAIN, DEPLOYMENT } from "./contract";
import { anonFetch } from "./anonRpc";

/// The one chain this build serves (contract.ts), injected wallet (MetaMask,
/// Rabby, ...). Every read goes through Anon-RPC where the chain has it (see
/// anonRpc.ts), batched so each mixnet round trip carries as many calls as possible.
export const config = createConfig({
  chains: [CHAIN],
  connectors: [injected()],
  transports: {
    [CHAIN.id]: http(DEPLOYMENT.publicRpc, { fetchFn: anonFetch, batch: { batchSize: 100, wait: 50 }, timeout: 60_000 }),
  },
  batch: { multicall: { wait: 50 } },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
