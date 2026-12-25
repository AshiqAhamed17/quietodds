import { describe, expect, it } from "vitest";
import { poolStateFromJson, poolStateToJson, type PoolState } from "../src/index.ts";

describe("pool snapshot", () => {
  const state: PoolState = {
    leaves: [
      { index: 0, leaf: 11n, ciphertext: "0xaa" },
      { index: 1, leaf: 2n ** 250n, ciphertext: "0xbb" },
    ],
    nullifiers: new Set([7n, 2n ** 200n]),
    toBlock: 12_345_678n,
  };

  it("round-trips through JSON", () => {
    const back = poolStateFromJson(JSON.parse(JSON.stringify(poolStateToJson(state))));
    expect(back).toEqual(state);
  });

  it("rejects a snapshot with a missing leaf", () => {
    const j = poolStateToJson(state);
    expect(() => poolStateFromJson({ ...j, leaves: [j.leaves[1]] })).toThrow(/missing leaf 0/);
  });
});
