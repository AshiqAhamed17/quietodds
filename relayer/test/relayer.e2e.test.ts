// Full private flow against a local anvil, through the relayer's HTTP API:
// deposit -> relayed bet -> resolve -> relayed redeem -> relayed withdraw.
// Proofs come from bb.js, so this also checks them against the real verifiers.
// Then funding from Privacy Pools through PrivacyPoolsDepositor, against
// MockPoolVault (same processor and context rules as the real PoolVault).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createTestClient, createWalletClient, http, parseAbi, toFunctionSelector, zeroAddress, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  ASSET, MerkleTree, RelayerHttpError, buildRedeem, buildSpend, deriveNote, encodeFundingData, encryptNote,
  fetchPoolState, gloamBridgeAbi, gloamCashOutBody, gloamFundBody, keysFromSpendingKey, marketsAbi, nextNoteIndex,
  ppFundBody, privacyPoolsDepositorAbi,
  redeemBody, relayerApi, scanNotes, shieldedBalance, shieldedPoolAbi, spendBody, spendableNotes,
  pickNotes, unspentPositions, type FundingData, type OwnedNote, type PpNoteData,
} from "@quietodds/lib";
import { Prover } from "@quietodds/lib/prover";
import { defaultFees } from "../src/config.ts";
import { createRelayer } from "../src/relayer.ts";
import { createApp } from "../src/server.ts";
import { createPublicReads } from "../src/public.ts";

const PORT = 8611;
const RPC = `http://127.0.0.1:${PORT}`;
const CONTRACTS = fileURLToPath(new URL("../../contracts", import.meta.url));
const DEPLOYMENT = fileURLToPath(new URL("../../deployments/quietodds-local.json", import.meta.url));
// anvil dev accounts 0 and 1
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const USER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const RELAYER_KEY = `0x${"5e".repeat(32)}` as const; // funded in beforeAll

const tokenAbi = parseAbi([
  "function mint(address,uint256)",
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);

const artifact = (name: string) => {
  const a = JSON.parse(readFileSync(`${CONTRACTS}/out/${name}.sol/${name}.json`, "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object as Hex };
};
// Read after they're compiled in beforeAll (CI starts with no contracts/out).
let mockVault: ReturnType<typeof artifact>;

let anvil: ChildProcess;
let prover: Prover;
let dep: { ShieldedPool: Address; Markets: Address; USDC: Address; deployBlock: number };
let vault: Address;
let depositor: Address;
let gloamVault: Address;
let gloamBridge: Address;
let board: Address;
let mockGloam: ReturnType<typeof artifact>;
let mockBoard: ReturnType<typeof artifact>;
const uniswapCalls: { url: string; key: string; body: string }[] = [];
let get: (path: string) => Promise<Response>;
let postRaw: (path: string, body: unknown) => Promise<Response>;

const transport = http(RPC);
const pub = createPublicClient({ chain: foundry, transport });
const testClient = createTestClient({ chain: foundry, mode: "anvil", transport });
const deployer = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(DEPLOYER_KEY) });
const user = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(USER_KEY) });
const relayerWallet = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(RELAYER_KEY) });
const RELAYER = relayerWallet.account.address;

const keys = keysFromSpendingKey(0x5eed5eedn);
let api: ReturnType<typeof relayerApi>;

async function wallet() {
  const state = await fetchPoolState(pub, dep.ShieldedPool, BigInt(dep.deployBlock));
  const notes = await scanNotes(keys, state.leaves, (h) => state.nullifiers.has(h));
  return { tree: new MerkleTree(state.leaves.map((l) => l.leaf)), notes };
}

const usdcOf = (a: Address) => pub.readContract({ address: dep.USDC, abi: tokenAbi, functionName: "balanceOf", args: [a] });

beforeAll(async () => {
  anvil = spawn("anvil", ["--port", String(PORT), "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try {
      await pub.getBlockNumber();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  // --slow: one transaction per block. The deploy is over anvil's 30M block gas
  // limit, and automine leaves a transaction that didn't fit pending forever.
  execFileSync("forge", ["script", "script/DeployLocal.s.sol", "--rpc-url", RPC, "--broadcast", "--slow"], {
    cwd: CONTRACTS,
    stdio: "ignore",
    env: { ...process.env, DEPLOYER_PRIVATE_KEY: DEPLOYER_KEY },
  });
  // `forge script` compiles only what DeployLocal needs.
  execFileSync("forge", ["build", "src/PrivacyPoolsDepositor.sol", "src/GloamBridge.sol", "test/mocks/MockPoolVault.sol", "test/mocks/MockGloamVault.sol", "test/mocks/MockPayMemo.sol"], { cwd: CONTRACTS, stdio: "ignore" });
  await testClient.setBalance({ address: RELAYER, value: 10n ** 20n });
  dep = JSON.parse(readFileSync(DEPLOYMENT, "utf8"));
  mockVault = artifact("MockPoolVault");
  vault = await deploy(mockVault.abi, mockVault.bytecode, []);
  const d = artifact("PrivacyPoolsDepositor");
  depositor = await deploy(d.abi, d.bytecode, [vault, dep.ShieldedPool]);
  mockGloam = artifact("MockGloamVault");
  mockBoard = artifact("MockPayMemo");
  gloamVault = await deploy(mockGloam.abi, mockGloam.bytecode, [dep.USDC]);
  board = await deploy(mockBoard.abi, mockBoard.bytecode, []);
  const b = artifact("GloamBridge");
  gloamBridge = await deploy(b.abi, b.bytecode, [gloamVault, dep.ShieldedPool]);
  prover = await Prover.create();
  const relayer = createRelayer({
    publicClient: pub as never,
    walletClient: relayerWallet,
    prover,
    pool: dep.ShieldedPool,
    markets: dep.Markets,
    ppDepositor: depositor,
    gloam: { bridge: gloamBridge, board },
    fees: { ...defaultFees, spendGas: 1n, redeemGas: 1n, ppFundGas: 1n, gloamFundGas: 1n, gloamCashOutGas: 1n }, // fee = the 0.05 USDC floor
    log: () => {},
  });
  const reads = createPublicReads({
    deployment: { pool: dep.ShieldedPool, deployBlock: BigInt(dep.deployBlock), publicRpc: RPC } as never,
    chain: foundry,
    uniswapKey: "test-key",
    fetchFn: async (url, init) => {
      uniswapCalls.push({ url: String(url), key: (init?.headers as Record<string, string>)["x-api-key"], body: String(init?.body) });
      return new Response(JSON.stringify({ routing: "CLASSIC" }), { status: 200 });
    },
  });
  const app = createApp(relayer, { submitLimitPerMinute: 100, reads }); // one test client sends every request
  get = (path) => Promise.resolve(app.request(`http://relayer${path}`));
  postRaw = (path, body) =>
    Promise.resolve(app.request(`http://relayer${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  api = relayerApi("http://relayer", (url, init) => Promise.resolve(app.request(url as string, init)));
}, 240_000);

async function deploy(abi: unknown[], bytecode: Hex, args: unknown[]): Promise<Address> {
  const hash = await deployer.deployContract({ abi, bytecode, args } as never);
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
}

afterAll(async () => {
  await prover?.destroy();
  anvil?.kill();
});

describe("relayer on a local chain", () => {
  let betBody: ReturnType<typeof spendBody>;

  it("serves health and a fee quote", async () => {
    expect((await api.health()).relayer).toBe(RELAYER);
    const q = await api.quote();
    expect(q.relayer).toBe(RELAYER);
    expect(q.fees.bet.usdc).toBe("50000");
  });

  it("relays a private bet from a deposit", async () => {
    const pc = deriveNote(keys, 0).precommitment;
    const ct = await encryptNote(keys.viewingKey, { kind: "balance", index: 0, asset: ASSET.USDC, amount: 100_000_000n });
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [user.account.address, 100_000_000n] });
    await user.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "approve", args: [dep.ShieldedPool, 100_000_000n] });
    const dh = await user.writeContract({ address: dep.ShieldedPool, abi: shieldedPoolAbi, functionName: "deposit", args: [ASSET.USDC, 100_000_000n, pc, ct] });
    await pub.waitForTransactionReceipt({ hash: dh });

    const { tree, notes } = await wallet();
    expect(shieldedBalance(notes, ASSET.USDC)).toBe(100_000_000n);
    const plan = await buildSpend({
      keys, note: spendableNotes(notes, ASSET.USDC)[0], tree, publicAmount: 30_000_000n, fee: 50_000n,
      relayer: RELAYER, action: { type: "bet", market: 1n, side: 1n }, changeIndex: nextNoteIndex(notes),
    });
    const { proof } = await prover.prove("spend", plan.inputs);
    betBody = spendBody(plan, proof);

    const res = await api.spend(betBody);
    expect(res.status).toBe("success");
    const totals = await pub.readContract({ address: dep.Markets, abi: marketsAbi, functionName: "getSideTotals", args: [1n] });
    expect(totals).toEqual([0n, 30_000_000n]);
    expect(await usdcOf(RELAYER)).toBe(50_000n);
  }, 120_000);

  it("refuses a replay, a tampered fee and a proof for another relayer", async () => {
    await expect(api.spend(betBody)).rejects.toMatchObject({ status: 409, message: "note already spent" });

    const { tree, notes } = await wallet();
    const change = spendableNotes(notes, ASSET.USDC)[0];
    expect(change.data.kind === "balance" && change.data.amount).toBe(69_950_000n);
    const plan = await buildSpend({
      keys, note: change, tree, publicAmount: 1_000_000n, fee: 50_000n, relayer: RELAYER,
      action: { type: "withdraw", recipient: user.account.address }, changeIndex: nextNoteIndex(notes),
    });
    const { proof } = await prover.prove("spend", plan.inputs);
    const tampered = spendBody({ ...plan, args: { ...plan.args, fee: 60_000n } }, proof);
    await expect(api.spend(tampered)).rejects.toMatchObject({ status: 400, message: "invalid proof" });

    const other = spendBody({ ...plan, args: { ...plan.args, relayer: user.account.address } }, proof);
    await expect(api.spend(other)).rejects.toMatchObject({ status: 400 });

    const cheap = await buildSpend({
      keys, note: change, tree, publicAmount: 1_000_000n, fee: 1n, relayer: RELAYER,
      action: { type: "withdraw", recipient: user.account.address }, changeIndex: nextNoteIndex(notes),
    });
    await expect(api.spend(spendBody(cheap, proof))).rejects.toThrow(RelayerHttpError);
    await expect(api.spend({ ...betBody, proof: "0x1234" as Hex })).rejects.toMatchObject({ status: 409 });
  }, 120_000);

  it("relays the winning redeem, then a withdraw to a fresh address", async () => {
    await testClient.increaseTime({ seconds: 2 * 86_400 });
    await testClient.mine({ blocks: 1 });
    await deployer.writeContract({ address: dep.Markets, abi: marketsAbi, functionName: "resolve", args: [1n, 1] });

    let { tree, notes } = await wallet();
    const [position] = unspentPositions(notes) as OwnedNote[];
    const [num, den, requiredSide, anySide] = await pub.readContract({
      address: dep.Markets, abi: marketsAbi, functionName: "redeemTerms", args: [1n],
    });
    const redeem = await buildRedeem({
      keys, note: position, tree, terms: { num, den, requiredSide: BigInt(requiredSide), anySide },
      fee: 50_000n, relayer: RELAYER, outIndex: nextNoteIndex(notes),
    });
    expect(redeem.payout).toBe(29_700_000n); // sole winner: pot minus the 1% fee
    const { proof } = await prover.prove("redeem", redeem.inputs);
    expect((await api.redeem(redeemBody(redeem, proof))).status).toBe("success");

    ({ tree, notes } = await wallet());
    expect(shieldedBalance(notes, ASSET.USDC)).toBe(69_950_000n + 29_650_000n);
    const winnings = spendableNotes(notes, ASSET.USDC).find((n) => n.data.kind === "balance" && n.data.amount === 29_650_000n)!;
    const fresh = privateKeyToAccount(`0x${"42".repeat(32)}`).address;
    const withdraw = await buildSpend({
      keys, note: winnings, tree, publicAmount: 29_600_000n, fee: 50_000n, relayer: RELAYER,
      action: { type: "withdraw", recipient: fresh }, changeIndex: nextNoteIndex(notes),
    });
    const w = await prover.prove("spend", withdraw.inputs);
    const res = await api.spend(spendBody(withdraw, w.proof));
    expect(res.status).toBe("success");
    expect(await usdcOf(fresh)).toBe(29_600_000n);
    expect(await usdcOf(RELAYER)).toBe(150_000n);
    console.log(`gas used: withdraw ${res.gasUsed}`);
  }, 180_000);

  it("relays one withdraw from two notes (spend2), more than either holds", async () => {
    // A second deposit: now 69.95 (bet change) + 10 USDC.
    let { notes } = await wallet();
    const index = nextNoteIndex(notes);
    const ct = await encryptNote(keys.viewingKey, { kind: "balance", index, asset: ASSET.USDC, amount: 10_000_000n });
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [user.account.address, 10_000_000n] });
    await user.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "approve", args: [dep.ShieldedPool, 10_000_000n] });
    const dh = await user.writeContract({
      address: dep.ShieldedPool, abi: shieldedPoolAbi, functionName: "deposit",
      args: [ASSET.USDC, 10_000_000n, deriveNote(keys, index).precommitment, ct],
    });
    await pub.waitForTransactionReceipt({ hash: dh });

    let tree: MerkleTree;
    ({ tree, notes } = await wallet());
    const picked = pickNotes(notes, ASSET.USDC, 79_950_000n);
    expect(picked).toHaveLength(2);
    const [a, b] = picked as [OwnedNote, OwnedNote];
    const fresh = privateKeyToAccount(`0x${"43".repeat(32)}`).address;
    const plan = await buildSpend({
      keys, note: a, note2: b, tree, publicAmount: 79_900_000n, fee: 50_000n, relayer: RELAYER,
      action: { type: "withdraw", recipient: fresh }, changeIndex: nextNoteIndex(notes),
    });
    const { proof } = await prover.prove(plan.circuit, plan.inputs);
    const body = spendBody(plan, proof);
    expect(body.nullifierHash2).toBe(b.secrets.nullifierHash.toString());

    // The same proof without its second note is a spend proof that doesn't verify.
    const { nullifierHash2: _, ...asOne } = body;
    await expect(api.spend(asOne)).rejects.toMatchObject({ status: 400, message: "invalid proof" });
    await expect(api.spend({ ...body, nullifierHash2: body.args.nullifierHash as string })).rejects.toMatchObject({ status: 400 });

    const res = await api.spend(body);
    expect(res.status).toBe("success");
    expect(await usdcOf(fresh)).toBe(79_900_000n);
    ({ notes } = await wallet());
    expect(shieldedBalance(notes, ASSET.USDC)).toBe(0n);
    await expect(api.spend(body)).rejects.toMatchObject({ status: 409, message: "note already spent" });
    console.log(`gas used: two-note withdraw ${res.gasUsed}`);
  }, 180_000);
});

describe("public reads for the static app", () => {
  it("serves a cached pool snapshot that matches the chain, spent notes included", async () => {
    const res = await get("/pool-snapshot");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=300");
    const snap = await res.json();
    const state = await fetchPoolState(pub, dep.ShieldedPool, BigInt(dep.deployBlock));
    expect(snap.leaves.map((l: { leaf: string }) => l.leaf)).toEqual(state.leaves.map((l) => l.leaf.toString()));
    // The spend2 test burned two nullifiers in one call; both are in the snapshot.
    expect([...snap.nullifiers].sort()).toEqual([...state.nullifiers].map(String).sort());
  });

  it("proxies the Uniswap Trading API with the key, for this chain only", async () => {
    const ok = await postRaw("/uniswap/quote", { tokenInChainId: foundry.id, amount: "1" });
    expect(ok.status).toBe(200);
    expect(uniswapCalls.at(-1)).toMatchObject({ url: "https://trade-api.gateway.uniswap.org/v1/quote", key: "test-key" });
    expect((await postRaw("/uniswap/quote", { tokenInChainId: 1 })).status).toBe(400);
    expect((await postRaw("/uniswap/drop_tables", {})).status).toBe(404);
    expect((await postRaw("/uniswap/quote", [1, 2])).status).toBe(400);
    expect(uniswapCalls).toHaveLength(1);
  });

  it("has no Gloam snapshot on a chain without Gloam", async () => {
    expect((await get("/gloam-snapshot")).status).toBe(404);
  });
});

describe("funding from Privacy Pools", () => {
  const noteData: PpNoteData[] = [{ hint: `0x${"07".padStart(64, "0")}`, data: "0xabcd" }];

  /** A "proof" for MockPoolVault: the context a real proof commits to, in pubSignals[0][0]. */
  async function fundBody(f: FundingData, boundTo = f) {
    const data = encodeFundingData(boundTo);
    const context = (await pub.readContract({
      address: vault, abi: mockVault.abi, functionName: "contextOf",
      args: [{ processor: depositor, data }, noteData],
    })) as bigint;
    const proof = { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [[context]] } as const;
    return ppFundBody(proof, encodeFundingData(f), noteData);
  }

  async function newNote(amount: bigint) {
    const { notes } = await wallet();
    const index = nextNoteIndex(notes);
    const ciphertext = await encryptNote(keys.viewingKey, { kind: "balance", index, asset: ASSET.USDC, amount });
    return { precommitment: deriveNote(keys, index).precommitment, ciphertext };
  }

  it("quotes a fee and moves a Privacy Pools withdrawal into a new private note", async () => {
    expect((await api.quote()).fees.ppFund?.usdc).toBe("50000");
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [vault, 10_000_000n] });
    await deployer.writeContract({ address: vault, abi: mockVault.abi, functionName: "setPayout", args: [dep.USDC, 10_000_000n] } as never);
    const before = { balance: shieldedBalance((await wallet()).notes, ASSET.USDC), relayer: await usdcOf(RELAYER) };

    const note = await newNote(9_950_000n);
    const res = await api.ppFund(await fundBody({ ...note, relayer: RELAYER, fee: 50_000n }));
    expect(res.status).toBe("success");

    expect(shieldedBalance((await wallet()).notes, ASSET.USDC)).toBe(before.balance + 9_950_000n);
    expect(await usdcOf(RELAYER)).toBe(before.relayer + 50_000n);
    expect(await usdcOf(depositor)).toBe(0n);
    console.log(`gas used: pp-fund ${res.gasUsed} (mock vault)`);
  }, 60_000);

  it("refuses another relayer, self-submit, a low fee and data the proof doesn't bind", async () => {
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [vault, 10_000_000n] });
    const note = await newNote(9_950_000n);
    const ok = { ...note, relayer: RELAYER, fee: 50_000n };

    await expect(api.ppFund(await fundBody({ ...ok, relayer: user.account.address }))).rejects.toMatchObject({ status: 400 });
    await expect(api.ppFund(await fundBody({ ...ok, relayer: zeroAddress, fee: 0n }))).rejects.toMatchObject({ status: 400 });
    await expect(api.ppFund(await fundBody({ ...ok, fee: 1n }))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("fee too low") });
    // The relayer can't swap in its own note: the vault rejects the context.
    await expect(api.ppFund(await fundBody({ ...ok, precommitment: 666n }, ok))).rejects.toMatchObject({ status: 409, message: `reverted: ${toFunctionSelector("BadContext()")}` });
    await expect(api.ppFund({ ...(await fundBody(ok)), data: "0x1234" })).rejects.toMatchObject({ status: 400 });
  }, 60_000);

  it("is a plain call on the depositor, so the user can also send it themselves", async () => {
    const note = await newNote(10_000_000n);
    const body = await fundBody({ ...note, relayer: zeroAddress, fee: 0n });
    const fresh = privateKeyToAccount(`0x${"43".repeat(32)}`);
    await testClient.setBalance({ address: fresh.address, value: 10n ** 18n });
    const self = createWalletClient({ chain: foundry, transport, account: fresh });
    const hash = await self.writeContract({
      address: depositor, abi: privacyPoolsDepositorAbi, functionName: "fund",
      args: [
        { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: body.proof.pubSignals.map((r) => r.map(BigInt)) },
        body.data, noteData,
      ],
    });
    expect((await pub.waitForTransactionReceipt({ hash })).status).toBe("success");
  }, 60_000);
});

describe("Gloam", () => {
  const ROOT = `0x${"01".padStart(64, "0")}` as Hex;
  const NULLIFIER = `0x${"02".padStart(64, "0")}` as Hex;
  const NOTE = 10_000_000n; // the Gloam note: 10 USDC, Gloam keeps 0.25% on the way out

  async function into(fee = 50_000n, relayer: Address = RELAYER) {
    const { notes } = await wallet();
    const index = nextNoteIndex(notes);
    const amount = NOTE - (NOTE * 25n) / 10_000n - fee;
    const ciphertext = await encryptNote(keys.viewingKey, { kind: "balance", index, asset: ASSET.USDC, amount });
    return { amount, precommitment: deriveNote(keys, index).precommitment, ciphertext, relayer, fee };
  }
  const read = (functionName: string, args: unknown[]) =>
    pub.readContract({ address: gloamBridge, abi: gloamBridgeAbi, functionName, args } as never) as Promise<never>;
  async function unshieldTo(p: Awaited<ReturnType<typeof into>>) {
    const drop = (await read("dropAddress", [await read("saltIntoQuietOdds", [p])])) as Address;
    const proof = (await pub.readContract({
      address: gloamVault, abi: mockGloam.abi, functionName: "unshieldProof", args: [ROOT, NULLIFIER, dep.USDC, NOTE, drop],
    })) as Hex;
    return { proof, root: ROOT, nullifier: NULLIFIER, amount: NOTE };
  }

  it("quotes Gloam fees and funds a private note from a Gloam note", async () => {
    const q = await api.quote();
    expect(q.fees.gloamFund?.usdc).toBe("50000");
    expect(q.fees.gloamCashOut?.usdc).toBe("50000");
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [gloamVault, 100_000_000n] });
    await deployer.writeContract({ address: gloamVault, abi: mockGloam.abi, functionName: "setFeeBps", args: [25n] } as never);
    const before = { balance: shieldedBalance((await wallet()).notes, ASSET.USDC), relayer: await usdcOf(RELAYER) };

    const p = await into();
    const res = await api.gloamFund(gloamFundBody(await unshieldTo(p), p));
    expect(res.status).toBe("success");
    expect(shieldedBalance((await wallet()).notes, ASSET.USDC)).toBe(before.balance + p.amount);
    expect(await usdcOf(RELAYER)).toBe(before.relayer + 50_000n);
    expect(await usdcOf(gloamBridge)).toBe(0n);
  }, 60_000);

  it("refuses a Gloam fund for another relayer or below the fee", async () => {
    const other = await into(50_000n, user.account.address);
    await expect(api.gloamFund(gloamFundBody(await unshieldTo(other), other))).rejects.toMatchObject({ status: 400 });
    const cheap = await into(1n);
    await expect(api.gloamFund(gloamFundBody(await unshieldTo(cheap), cheap))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("fee too low") });
  }, 60_000);

  it("cashes a drop out into a Gloam note and posts its ticket", async () => {
    const p = { amount: 5_000_000n, commitment: `0x${"77".padStart(64, "0")}` as Hex, relayer: RELAYER, fee: 50_000n };
    const drop = (await read("dropAddress", [await read("saltIntoGloam", [p])])) as Address;
    // What a QuietOdds withdraw to the drop pays.
    await deployer.writeContract({ address: dep.USDC, abi: tokenAbi, functionName: "mint", args: [drop, p.amount + p.fee] });
    const shieldProof = (await pub.readContract({
      address: gloamVault, abi: mockGloam.abi, functionName: "shieldProof", args: [p.commitment, p.amount, dep.USDC],
    })) as Hex;

    await expect(api.gloamCashOut(gloamCashOutBody(p, shieldProof, "not-a-ticket"))).rejects.toMatchObject({ status: 400 });
    const res = await api.gloamCashOut(gloamCashOutBody(p, shieldProof, "gloam2t.sealed-ticket"));
    expect(res.status).toBe("success");
    expect(res.memoTxHash).toBeDefined();
    expect(await pub.readContract({ address: gloamVault, abi: mockGloam.abi, functionName: "shielded", args: [p.commitment] })).toBe(p.amount);
    expect(await pub.readContract({ address: board, abi: mockBoard.abi, functionName: "count" })).toBe(1n);
  }, 60_000);
});
