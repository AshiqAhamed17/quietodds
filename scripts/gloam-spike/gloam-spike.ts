// Phase 1.6.1 spike: QuietOdds ⇄ Gloam on Ethereum Sepolia through GloamBridge.
//
//   npx tsx gloam-spike.ts status          the Gloam account (wallet notes) and the QuietOdds balance
//   npx tsx gloam-spike.ts shield [usdc]   deposit USDC from the wallet into Gloam (a wallet-derived note)
//   npx tsx gloam-spike.ts fund            a Gloam note → a private QuietOdds note, in one bridge call
//   npx tsx gloam-spike.ts cashout [usdc]  a private QuietOdds withdraw → a Gloam note sealed to the
//                                          account's own Gloam address (found by its Gloam app)
//
// USER2 from the repo's .env is the user; the deployer stands in for a relayer on the bridge calls.
// Keys are never printed. QuietOdds withdraws go through RELAYER_URL (default: the live relayer).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, erc20Abi, formatUnits, http, parseAbi, parseEventLogs, parseUnits,
  stringToHex, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as G from "@gloamtrade/sdk";
import {
  ASSET, KEY_MESSAGE, MerkleTree, buildSpend, deriveNote, encryptNote, fetchPoolState, keysFromSignature,
  nextNoteIndex, relayerApi, scanNotes, sepolia, shieldedBalance, spendBody, spendableNotes, type Keys,
} from "../../lib/src/index.ts";
import { Prover } from "../../lib/src/prover.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const STATE = fileURLToPath(new URL("./.gloam-state/", import.meta.url));
if (existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set in .env`);
  return v as Hex;
};

const net = G.testnetNetwork("ethereum")!;
const CHAIN_ID = net.chainId;
const VAULT = net.pool as Address;
const USDC = sepolia.usdc;
const BRIDGE = JSON.parse(readFileSync(`${ROOT}deployments/gloam-sepolia.json`, "utf8")).GloamBridge as Address;
const RELAYER_URL = process.env.RELAYER_URL ?? "https://quietodds-relayer.vercel.app";

const user = privateKeyToAccount(need("USER2_PRIVATE_KEY"));
const stand = privateKeyToAccount(need("DEPLOYER_PRIVATE_KEY"));
// publicnode, directly: from here it serves old log ranges. (Gloam's gloamReadTransport sends old
// ranges to Tenderly, which caps eth_getLogs at 1,400 blocks; the mixnet path hits pruned nodes.)
const read = createPublicClient({ chain: net.chain, transport: http(net.rpcUrl, { retryCount: 5 }) });
const qoRead = read;
const userWallet = createWalletClient({ chain: net.chain, transport: http(net.rpcUrl), account: user });
const standWallet = createWalletClient({ chain: net.chain, transport: http(net.rpcUrl), account: stand });
const api = relayerApi(RELAYER_URL);
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;

const bridgeAbi = parseAbi([
  "struct IntoQuietOdds { uint256 amount; uint256 precommitment; bytes ciphertext; address relayer; uint256 fee; }",
  "struct IntoGloam { uint256 amount; bytes32 commitment; address relayer; uint256 fee; }",
  "struct Unshield { bytes proof; bytes32 root; bytes32 nullifier; uint256 amount; }",
  "function saltIntoQuietOdds(IntoQuietOdds p) pure returns (bytes32)",
  "function saltIntoGloam(IntoGloam p) pure returns (bytes32)",
  "function dropAddress(bytes32 salt) view returns (address)",
  "function fundFromGloam(Unshield u, IntoQuietOdds p) returns (uint256)",
  "function cashOutToGloam(IntoGloam p, bytes shieldProof)",
  "event FundedFromGloam(address indexed drop, uint256 indexed leafIndex, uint256 received, uint256 fee)",
  "event CashedOutToGloam(address indexed drop, bytes32 indexed commitment, uint256 received, uint256 fee)",
]);
const shieldAbi = parseAbi(["function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable"]);

/** Groth16 prover from local copies of the circuit files, each checked against the SDK's pin. */
async function prover(circuit: "shield" | "unshield"): Promise<G.Prover> {
  const urls = G.circuitArtifactUrls(circuit, CHAIN_ID);
  mkdirSync(STATE, { recursive: true });
  const local = async (url: string) => {
    const file = `${STATE}${url.split("/").slice(-2).join("_")}`;
    if (!existsSync(file)) writeFileSync(file, new Uint8Array(await (await fetch(url)).arrayBuffer()));
    return file;
  };
  return G.artifactProver({ wasm: await local(urls.wasm), zkey: await local(urls.zkey) });
}

async function gloamKeys() {
  const { keys } = await G.setUpWalletNotes({ address: user.address, sign: (message) => userWallet.signMessage({ message }) });
  return keys;
}

async function gloamNotes(keys: G.WalletNoteKeys) {
  const events = await G.readWalletScanEvents(read as never, { pool: VAULT, fromBlock: BigInt(net.deployBlock), board: G.payMemoBoardFor(CHAIN_ID) });
  return G.scanWalletNotes({ keys, chainId: CHAIN_ID, pool: VAULT, events });
}

const qoKeys = async () => keysFromSignature(await userWallet.signMessage({ message: KEY_MESSAGE }));
async function quietOdds(keys: Keys) {
  const state = await fetchPoolState(qoRead as never, sepolia.pool, sepolia.deployBlock);
  const notes = await scanNotes(keys, state.leaves, (h) => state.nullifiers.has(h));
  return { tree: new MerkleTree(state.leaves.map((l) => l.leaf)), notes };
}

async function status() {
  const keys = await gloamKeys();
  const scan = await gloamNotes(keys);
  console.log(`account ${user.address}  Gloam address ${(await keys.receiveKey(0)).tag.slice(0, 24)}…`);
  for (const n of scan.notes.filter((n) => n.asset.toLowerCase() === USDC.toLowerCase())) {
    console.log(`  ${(n.spent ? "spent" : "unspent").padEnd(8)} ${usdc(n.amount)}  ${n.origin}  ${n.commitment.slice(0, 12)}…`);
  }
  console.log(`Gloam balance ${usdc(scan.balances[USDC.toLowerCase()] ?? 0n)}`);
  console.log(`QuietOdds private balance ${usdc(shieldedBalance((await quietOdds(await qoKeys())).notes, ASSET.USDC))}`);
}

async function shield(amount: string) {
  const keys = await gloamKeys();
  const value = parseUnits(amount, 6);
  const { nextDepositIndex } = await gloamNotes(keys);
  const note = await G.makeBoundNotePoseidon(value, USDC, await keys.depositSecret(CHAIN_ID, VAULT, nextDepositIndex));
  console.log(`proving the Gloam shield (deposit index ${nextDepositIndex})…`);
  const { proofBytes } = await (await prover("shield"))({
    commitment: note.commitmentField.toString(), amount: value.toString(), asset: BigInt(USDC).toString(), secret: note.secretField.toString(),
  } as never);
  await read.waitForTransactionReceipt({ hash: await userWallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "approve", args: [VAULT, value] }) });
  const hash = await userWallet.writeContract({ address: VAULT, abi: shieldAbi, functionName: "shieldBound", args: [USDC, value, note.commitment as Hex, proofBytes as Hex] });
  const r = await read.waitForTransactionReceipt({ hash });
  console.log(`shielded ${amount} USDC into Gloam  tx ${hash}  ${r.status}  gas ${r.gasUsed}`);
}

async function fund() {
  const [keys, qk] = await Promise.all([gloamKeys(), qoKeys()]);
  const scan = await gloamNotes(keys);
  const note = scan.unspent.find((n) => n.asset.toLowerCase() === USDC.toLowerCase() && n.leafIndex !== null);
  if (!note) throw new Error("no unspent Gloam USDC note: run `shield` first");
  const bps = await G.readCashOutFeeBps(read as never, VAULT);
  const arrives = note.amount - G.cashOutFee(note.amount, bps);
  const fee = 0n; // the stand-in relayer charges nothing in the spike
  const { notes } = await quietOdds(qk);
  const index = nextNoteIndex(notes);
  const p = {
    amount: arrives - fee,
    precommitment: deriveNote(qk, index).precommitment,
    ciphertext: await encryptNote(qk.viewingKey, { kind: "balance", index, asset: ASSET.USDC, amount: arrives - fee }),
    relayer: stand.address,
    fee,
  };
  const drop = await read.readContract({ address: BRIDGE, abi: bridgeAbi, functionName: "dropAddress", args: [await read.readContract({ address: BRIDGE, abi: bridgeAbi, functionName: "saltIntoQuietOdds", args: [p] })] });
  console.log(`unshielding a ${usdc(note.amount)} Gloam note (fee ${bps} bps) to drop ${drop}…`);

  const synced = await G.syncTree(read as never, { pool: VAULT, fromBlock: BigInt(net.deployBlock) } as never);
  const path = await synced.pathForCommitment(note.commitment);
  if (!path) throw new Error("note not in the synced tree yet");
  const exit = await G.buildUnshieldIntent({
    chainId: CHAIN_ID, poolAddress: VAULT, secretHex: note.secret, amountWei: note.amount, asset: USDC, to: drop, path,
    prove: await prover("unshield"),
  });
  const [proof, root, nullifier] = exit.exec.args as [Hex, Hex, Hex, Address, Address, bigint];
  const hash = await standWallet.writeContract({
    address: BRIDGE, abi: bridgeAbi, functionName: "fundFromGloam", args: [{ proof, root, nullifier, amount: note.amount }, p],
  });
  const r = await read.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`fundFromGloam reverted: ${hash}`);
  const [ev] = parseEventLogs({ abi: bridgeAbi, logs: r.logs, eventName: "FundedFromGloam" });
  console.log(`OK  tx ${hash}  gas ${r.gasUsed}  QuietOdds leaf ${ev.args.leafIndex}, received ${usdc(ev.args.received)}`);
  record("fund", { tx: hash, gas: r.gasUsed.toString(), drop, note: note.amount.toString(), deposited: p.amount.toString() });
}

async function cashout(amount: string) {
  const [keys, qk] = await Promise.all([gloamKeys(), qoKeys()]);
  const value = parseUnits(amount, 6);
  // The new Gloam note, with a fresh secret: it reaches the account through its Gloam address.
  const gnote = await G.makeBoundNotePoseidon(value, USDC);
  const p = { amount: value, commitment: gnote.commitment as Hex, relayer: stand.address, fee: 0n };
  const drop = await read.readContract({ address: BRIDGE, abi: bridgeAbi, functionName: "dropAddress", args: [await read.readContract({ address: BRIDGE, abi: bridgeAbi, functionName: "saltIntoGloam", args: [p] })] });
  // Seal the note to the account's Gloam address before any money moves, and keep the
  // ticket (only that address can open it): whatever fails later, it can still be posted.
  const tag = (await keys.receiveKey(0)).tag;
  const ticket = await G.sealToReceiveTag(G.encodeNotePackage({
    pool: VAULT, asset: USDC, amountWei: value.toString(), secret: gnote.secret as Hex, commitment: gnote.commitment as Hex, chainId: CHAIN_ID, note: "from QuietOdds",
  }), tag);
  record("cashout-ticket", { commitment: gnote.commitment, ticket });

  console.log(`1. private QuietOdds withdraw of ${usdc(value)} to drop ${drop} (relayed)…`);
  const q = await api.quote();
  const relayFee = BigInt(q.fees.withdraw.usdc);
  const { tree, notes } = await quietOdds(qk);
  const note = spendableNotes(notes, ASSET.USDC).find((n) => n.data.kind === "balance" && n.data.amount >= value + relayFee);
  if (!note) throw new Error(`no private note covers ${usdc(value + relayFee)}`);
  const plan = await buildSpend({
    keys: qk, note, tree, publicAmount: value, fee: relayFee, relayer: q.relayer,
    action: { type: "withdraw", recipient: drop }, changeIndex: nextNoteIndex(notes),
  });
  const qoProver = await Prover.create();
  try {
    const { proof } = await qoProver.prove("spend", plan.inputs);
    const w = await api.spend(spendBody(plan, proof));
    console.log(`   withdraw ${w.txHash}  ${w.status}`);
    record("cashout-withdraw", { tx: w.txHash, gas: w.gasUsed });
  } finally {
    await qoProver.destroy();
  }

  console.log("2. Gloam shield proof, then cashOutToGloam…");
  const { proofBytes } = await (await prover("shield"))({
    commitment: gnote.commitmentField.toString(), amount: value.toString(), asset: BigInt(USDC).toString(), secret: gnote.secretField.toString(),
  } as never);
  const hash = await standWallet.writeContract({ address: BRIDGE, abi: bridgeAbi, functionName: "cashOutToGloam", args: [p, proofBytes as Hex] });
  const r = await read.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`cashOutToGloam reverted: ${hash}`);
  console.log(`   OK  tx ${hash}  gas ${r.gasUsed}`);
  record("cashout-shield", { tx: hash, gas: r.gasUsed.toString(), drop });

  console.log("3. post the sealed note on the payment board…");
  const board = G.payMemoBoardFor(CHAIN_ID)!;
  const memoHash = await standWallet.writeContract({
    address: board.address, abi: G.PAY_MEMO_ABI, functionName: "postMemo", args: [gnote.commitment as Hex, stringToHex(ticket)],
  });
  const m = await read.waitForTransactionReceipt({ hash: memoHash });
  console.log(`   memo ${memoHash}  ${m.status}  gas ${m.gasUsed}`);
  record("cashout-memo", { tx: memoHash, gas: m.gasUsed.toString() });

  const found = (await gloamNotes(keys)).notes.find((n) => n.commitment.toLowerCase() === gnote.commitment.toLowerCase());
  console.log(found ? `   the account's Gloam scan finds it: ${usdc(found.amount)}, ${found.origin}` : "   NOT found by the account's Gloam scan yet");
}

function record(step: string, data: Record<string, unknown>) {
  mkdirSync(STATE, { recursive: true });
  const file = `${STATE}result.json`;
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(file, JSON.stringify({ ...all, [step]: data }, null, 2));
}

const [cmd = "status", arg] = process.argv.slice(2);
const run: Record<string, () => Promise<void>> = { status, shield: () => shield(arg ?? "2"), fund, cashout: () => cashout(arg ?? "1") };
if (!run[cmd]) throw new Error(`unknown command ${cmd}`);
try {
  await run[cmd]();
  process.exit(0);
} catch (e) {
  console.error((e instanceof Error ? `${e.name}: ${e.message}` : String(e)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 1500));
  process.exit(1);
}
