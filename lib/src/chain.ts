// Reads the pool's public history: every leaf (with its backup ciphertext)
// and every burned nullifier. Works with any viem client, including one
// routed through Anon-RPC.
import type { Address, PublicClient } from "viem";
import { parseAbiItem } from "viem";
import type { PoolLeaf } from "./wallet.ts";

const LEAF_INSERTED = parseAbiItem("event LeafInserted(uint256 indexed index, uint256 leaf, bytes ciphertext)");
const SPEND = parseAbiItem(
  "event Spend(uint256 indexed nullifierHash, uint256 indexed actionType, uint256 asset, uint256 publicAmount)",
);
const REDEEM = parseAbiItem("event Redeem(uint256 indexed nullifierHash, uint256 indexed kind, uint256 indexed id)");
/** spend2's second input note; its first is in the `Spend` event. */
const SPEND_SECOND = parseAbiItem("event SpendSecondNote(uint256 indexed nullifierHash2, uint256 indexed nullifierHash)");
/** Every event that burns a nullifier, fetched in one eth_getLogs call. */
const BURNS = [SPEND, REDEEM, SPEND_SECOND] as const;

export interface PoolState {
  leaves: PoolLeaf[];
  nullifiers: Set<bigint>;
  toBlock: bigint;
}

/** Scans in chunks; public RPCs cap the block range of eth_getLogs. */
export async function fetchPoolState(
  client: PublicClient,
  pool: Address,
  fromBlock: bigint,
  {
    chunk = 40_000n,
    toBlock,
    onProgress,
    firstIndex = 0,
  }: {
    chunk?: bigint;
    toBlock?: bigint;
    onProgress?: (scannedBlocks: bigint, totalBlocks: bigint) => void;
    /** Incremental scan: leaves below this index are already known and dropped. */
    firstIndex?: number;
  } = {},
): Promise<PoolState> {
  const end = toBlock ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const total = end >= fromBlock ? end - fromBlock + 1n : 0n;
  onProgress?.(0n, total);
  const leaves: PoolLeaf[] = [];
  const nullifiers = new Set<bigint>();
  for (let start = fromBlock; start <= end; start += chunk) {
    const stop = start + chunk - 1n < end ? start + chunk - 1n : end;
    const range = { address: pool, fromBlock: start, toBlock: stop };
    const [inserted, burns] = await Promise.all([
      retry(() => client.getLogs({ ...range, event: LEAF_INSERTED })),
      retry(() => client.getLogs({ ...range, events: BURNS })),
    ]);
    for (const l of inserted) {
      leaves.push({ index: Number(l.args.index!), leaf: l.args.leaf!, ciphertext: l.args.ciphertext! });
    }
    for (const l of burns) {
      nullifiers.add(l.eventName === "SpendSecondNote" ? l.args.nullifierHash2! : l.args.nullifierHash!);
    }
    onProgress?.(stop - fromBlock + 1n, total);
  }
  leaves.sort((a, b) => a.index - b.index);
  // An incremental scan overlaps the previous one (lagging nodes), so drop leaves already known.
  if (firstIndex > 0) leaves.splice(0, leaves.findIndex((l) => l.index >= firstIndex) === -1 ? leaves.length : leaves.findIndex((l) => l.index >= firstIndex));
  leaves.forEach((l, i) => {
    if (l.index !== firstIndex + i) throw new Error(`missing leaf ${firstIndex + i}: rescan from the pool's deploy block`);
  });
  return { leaves, nullifiers, toBlock: end };
}

/** The pool's state as JSON (bigints as decimal strings), for a cached snapshot. */
export interface PoolStateJson {
  leaves: { index: number; leaf: string; ciphertext: `0x${string}` }[];
  nullifiers: string[];
  toBlock: string;
}

export const poolStateToJson = (s: PoolState): PoolStateJson => ({
  leaves: s.leaves.map((l) => ({ index: l.index, leaf: l.leaf.toString(), ciphertext: l.ciphertext })),
  nullifiers: [...s.nullifiers].map(String),
  toBlock: s.toBlock.toString(),
});

/** Parses a snapshot and checks its leaves run 0, 1, 2… with no gaps. */
export function poolStateFromJson(j: PoolStateJson): PoolState {
  const leaves = j.leaves.map((l) => ({ index: l.index, leaf: BigInt(l.leaf), ciphertext: l.ciphertext }));
  leaves.forEach((l, i) => {
    if (l.index !== i) throw new Error(`snapshot is missing leaf ${i}`);
  });
  return { leaves, nullifiers: new Set(j.nullifiers.map(BigInt)), toBlock: BigInt(j.toBlock) };
}

/** Load-balanced RPCs can answer from a node a block behind ("range extends
 *  beyond current head"), or, for old ranges, from a node that has pruned them
 *  (publicnode behind the Anon-RPC mixnet, ~2 in 3 tries). Retrying lands on
 *  another node; pruned history gets more tries. */
async function retry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const pruned = /pruned|history unavailable/i.test(e instanceof Error ? e.message : String(e));
      if (i >= (pruned ? 10 : attempts)) throw e;
      await new Promise((r) => setTimeout(r, pruned ? 500 : 1500 * i));
    }
  }
}
