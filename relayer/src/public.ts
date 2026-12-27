// Public reads the static app can't serve itself: the pool and Gloam history
// snapshots, and a proxy to the Uniswap Trading API (its key stays here). They
// used to be Next.js API routes; with them here, the app is plain files that
// can be served from IPFS.
//
// Snapshots are the same for every caller and CDN-cached, so fetching one says
// nothing about who you are. The browser never trusts them: it rebuilds each
// Merkle tree and checks its root on chain.
import { createPublicClient, http, type Chain } from "viem";
import { createTreeSync, payMemoBoardFor, readWalletScanEvents, type TreeSnapshot } from "@gloamtrade/sdk";
import { fetchPoolState, poolStateToJson, type Deployment } from "@quietodds/lib";

export const SNAPSHOT_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const FRESH_MS = 60_000;
const UNISWAP = "https://trade-api.gateway.uniswap.org/v1";
export const UNISWAP_ACTIONS = new Set(["quote", "check_approval", "swap"]);

export interface PublicDeps {
  deployment: Deployment;
  chain: Chain;
  /** A node with full log history (publicnode by default; free tiers often cap eth_getLogs). */
  snapshotRpc?: string;
  uniswapKey?: string;
  fetchFn?: typeof fetch;
}

/// publicnode is load-balanced, and some of its nodes have pruned old logs ("pruned
/// history unavailable"). The Gloam SDK takes that answer as final, so ask again:
/// another try usually lands on a node that has them.
const retryPruned: typeof fetch = async (input, init) => {
  for (let i = 1; ; i++) {
    const res = await fetch(input, init);
    if (i >= 10) return res;
    const body = await res.clone().text();
    if (!/pruned|history unavailable/i.test(body)) return res;
    await new Promise((r) => setTimeout(r, 300));
  }
};

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** One in-flight build per key, reused for FRESH_MS; a failed build isn't kept. */
function cached(build: () => Promise<string>) {
  let at = 0;
  let value: Promise<string> | undefined;
  return () => {
    if (!value || Date.now() - at > FRESH_MS) {
      at = Date.now();
      value = build().catch((e) => {
        value = undefined;
        throw e;
      });
    }
    return value;
  };
}

export function createPublicReads(d: PublicDeps) {
  const rpc = d.snapshotRpc ?? d.deployment.publicRpc;
  const client = createPublicClient({ chain: d.chain, transport: http(rpc, { retryCount: 5, fetchFn: retryPruned }) });
  const fetchFn = d.fetchFn ?? fetch;

  const poolSnapshot = cached(async () => {
    const state = await fetchPoolState(client as never, d.deployment.pool, d.deployment.deployBlock, { chunk: 50_000n });
    return JSON.stringify(poolStateToJson(state));
  });

  const gloamSnapshot = cached(async () => {
    const g = d.deployment.gloam;
    if (!g) throw new Error("no Gloam on this chain");
    const events = await readWalletScanEvents(client as never, {
      pool: g.vault,
      fromBlock: g.vaultDeployBlock,
      board: payMemoBoardFor(d.chain.id),
    });
    let tree: TreeSnapshot | null = null;
    const sync = createTreeSync(client as never, {
      pool: g.vault,
      fromBlock: g.vaultDeployBlock,
      store: { load: async () => null, save: async (s) => void (tree = s) },
    });
    await sync.sync();
    return json({ events, tree });
  });

  return {
    hasGloam: !!d.deployment.gloam,
    poolSnapshot,
    gloamSnapshot,

    /** Forwards one Trading API call for this chain only. */
    async uniswap(action: string, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
      if (!d.uniswapKey) return { status: 503, text: json({ error: "UNISWAP_API_KEY is not configured on the relayer" }) };
      const chain = body.tokenInChainId ?? body.chainId ?? (body.quote as { chainId?: number } | undefined)?.chainId;
      if (chain !== undefined && Number(chain) !== d.chain.id) return { status: 400, text: json({ error: `${d.chain.name} only` }) };
      const res = await fetchFn(`${UNISWAP}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": d.uniswapKey },
        body: JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    },
  };
}

export type PublicReads = ReturnType<typeof createPublicReads>;

/** RPC errors can echo the URL, which may carry an API key. */
export const scrub = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 500);
