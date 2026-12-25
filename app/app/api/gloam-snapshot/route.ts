// Gloam's Ethereum Sepolia vault, as public data: its events and payment-board
// posts (what a wallet-notes scan reads) and its leaf list (what a spend's
// Merkle path needs). gloam.trade keeps a leaf list for its other networks, but
// not for Sepolia, and the browser can't walk the vault's history over the
// mixnet (old log ranges hit pruned nodes). Same for every visitor and cached,
// like /api/pool-snapshot; the browser checks the tree's root against the vault.
import { NextResponse } from "next/server";
import { createPublicClient, http } from "viem";
import { createTreeSync, payMemoBoardFor, readWalletScanEvents, type TreeSnapshot } from "@gloamtrade/sdk";
import { CHAIN, DEPLOYMENT } from "@/lib/contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const RPC = process.env.POOL_SNAPSHOT_RPC_URL ?? DEPLOYMENT.publicRpc;

/// publicnode is load-balanced, and some of its nodes have pruned old logs ("pruned
/// history unavailable"). The Gloam SDK takes that answer as final, so ask again here:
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
const client = createPublicClient({ chain: CHAIN, transport: http(RPC, { retryCount: 5, fetchFn: retryPruned }) });

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

export async function GET() {
  if (!DEPLOYMENT.gloam) return NextResponse.json({ error: "no Gloam on this chain" }, { status: 404 });
  const { vault, vaultDeployBlock } = DEPLOYMENT.gloam;
  try {
    const events = await readWalletScanEvents(client as never, {
      pool: vault,
      fromBlock: vaultDeployBlock,
      board: payMemoBoardFor(CHAIN.id),
    });
    let tree: TreeSnapshot | null = null;
    const sync = createTreeSync(client as never, {
      pool: vault,
      fromBlock: vaultDeployBlock,
      store: { load: async () => null, save: async (s) => void (tree = s) },
    });
    await sync.sync();
    return new NextResponse(json({ events, tree }), {
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
      },
    });
  } catch (e) {
    // RPC errors can echo the URL, which may carry an API key.
    console.error("gloam-snapshot:", (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 500));
    return NextResponse.json({ error: "snapshot unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
