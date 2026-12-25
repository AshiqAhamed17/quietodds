// The pool's public history (leaves with their backup ciphertexts, and burned
// nullifiers) as one cached JSON file. Unlocking reads it, then scans only the
// blocks after it through Anon-RPC: old ranges are what publicnode's pruned
// backends drop when requests come through the mixnet.
//
// Everyone gets the same CDN-cached response, so fetching it says no more than
// loading the page. The browser doesn't trust it: it rebuilds the Merkle tree
// and checks the root with ShieldedPool.isKnownRoot through Anon-RPC.
import { NextResponse } from "next/server";
import { createPublicClient, http } from "viem";
import { fetchPoolState, poolStateToJson } from "@quietodds/lib";
import { CHAIN, DEPLOYMENT } from "@/lib/contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The same node the browser reads (app/lib/anonRpc.ts), unless a full-history RPC is configured.
const RPC = process.env.POOL_SNAPSHOT_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const client = createPublicClient({ chain: CHAIN, transport: http(RPC) });

export async function GET() {
  try {
    const state = await fetchPoolState(client as never, DEPLOYMENT.pool, DEPLOYMENT.deployBlock, { chunk: 50_000n });
    return NextResponse.json(poolStateToJson(state), {
      // Fresh for 5 minutes at the CDN, then served stale for up to a day while it refreshes.
      headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=86400" },
    });
  } catch {
    return NextResponse.json({ error: "snapshot unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
