// Funding from Privacy Pools v2, end to end on Sepolia (Phase 1.5):
//
//   1. USER2 deposits USDC into Privacy Pools (public, like any Privacy Pools deposit)
//   2. 0xbow's ASP approves it (PENDING → ACTIVE; minutes to days)
//   3. an approved note is withdrawn straight into a new QuietOdds note through
//      PrivacyPoolsDepositor, sent by our relayer (POST /pp-fund)
//   4. that balance places a private bet through the relayer (POST /spend)
//
//   npx tsx pp-e2e.ts status            Privacy Pools notes and the QuietOdds balance
//   npx tsx pp-e2e.ts deposit [usdc]    step 1 (registers the keystore first if needed)
//   npx tsx pp-e2e.ts run [usdc]        steps 3–4; without [usdc], bets from the existing balance
//
// Relayer at RELAYER_URL (default :8787). Keys come from USER2's signatures, exactly
// as in the app, and are never printed. Hashes land in deployments/pp-e2e-sepolia.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, decodeFunctionData, formatUnits, http, keccak256, parseUnits, toBytes,
  toHex, zeroAddress, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia as chain } from "viem/chains";
import {
  ASSET, KEY_MESSAGE, MerkleTree, buildSpend, deriveNote, encodeFundingData, encryptNote, fetchPoolState,
  keysFromSignature, marketsAbi, nextNoteIndex, ppFundBody, relayerApi, scanNotes, sepolia, shieldedBalance,
  spendBody, spendableNotes, type Keys,
} from "@quietodds/lib";
import { Prover } from "@quietodds/lib/prover";
import {
  APP_IDENTIFIER, CryptoService, DEFAULT_CIRCUIT_MANIFEST, DEFAULT_IPFS_GATEWAY_URLS, PoolSessionBuilder,
} from "@0xbow/privacy-pools-v2-sdk";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
const key = process.env.USER2_PRIVATE_KEY as Hex | undefined;
if (!key) throw new Error("USER2_PRIVATE_KEY is not set");

const RELAYER_URL = process.env.RELAYER_URL ?? "http://localhost:8787";
// publicnode: both SDKs scan wide eth_getLogs ranges, which free Alchemy keys refuse.
const RPC = process.env.LOGS_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const STAKE = parseUnits(process.env.PP_E2E_STAKE ?? "0.2", 6);
// Same settings as the app (app/lib/funding/privacyPools.ts).
const ASP_URL = "https://api-dev.0xbow.io";
const PP_DEPLOYMENT_BLOCK = toHex(10_932_354n);
const OXBOW_RELAYER = {
  url: "https://relayer-v2-staging-149184580131.us-east1.run.app", name: "0xBow Relayer", chainId: 11155111,
  chainType: "evm" as const, status: "active" as const,
  address: "0x4Ba5fF376865b370790A56276C63e7984DCFf1f7" as Address,
  processorAddress: "0x762665Dc7aAeeA25DC1759AEBef1F61730497f6e" as Address,
};
const circuits = JSON.parse(readFileSync(`${ROOT}app/lib/funding/sepolia-v9-circuits.json`, "utf8")) as Record<string, Record<string, string>>;
const MANIFEST = Object.fromEntries(
  Object.entries(circuits).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([f, x]) => [f, /Sha256$/.test(f) && !x.startsWith("0x") ? `0x${x}` : x]))]),
);
const TRANSACT_ABI = [{
  type: "function", name: "transact", stateMutability: "nonpayable", outputs: [],
  inputs: [
    { name: "_proof", type: "tuple", components: [
      { name: "pA", type: "uint256[2]" }, { name: "pB", type: "uint256[2][2]" },
      { name: "pC", type: "uint256[2]" }, { name: "pubSignals", type: "uint256[][]" },
    ] },
    { name: "_transactParams", type: "tuple", components: [{ name: "processor", type: "address" }, { name: "data", type: "bytes" }] },
    { name: "_noteData", type: "tuple[]", components: [{ name: "hint", type: "bytes32" }, { name: "data", type: "bytes" }] },
  ],
}] as const;

const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC), account });
const api = relayerApi(RELAYER_URL);
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;

interface PpNote { status: string; value: string; tokenId: Address; commitment: Hex }
interface Session {
  discoverNotes(): Promise<unknown>;
  exportAccount(): Promise<{ notes: PpNote[] }>;
  isKeystoreRegistered(): Promise<boolean>;
  registerKeystore(): Promise<unknown>;
  deposit(p: { tokenId: Address; value: Hex }): Promise<{ txHash: Hex }>;
  delegates: { withdraw: { core: { prepareTransact(p: Record<string, unknown>): Promise<{ transactTx: { data: Hex } }> } } };
}

const OUT = `${ROOT}deployments/pp-e2e-sepolia.json`;
const record: { steps: { step: string; tx: Hex; gasUsed: string }[]; [k: string]: unknown } = existsSync(OUT)
  ? JSON.parse(readFileSync(OUT, "utf8"))
  : { network: "sepolia", depositor: sepolia.privacyPools.depositor, poolVault: sepolia.privacyPools.poolVault, steps: [] };
async function step(name: string, tx: Hex, gasUsed?: string) {
  const gas = gasUsed ?? (await pub.waitForTransactionReceipt({ hash: tx })).gasUsed.toString();
  record.steps.push({ step: name, tx, gasUsed: gas });
  writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
  console.log(`  ✓ ${name}  ${tx}  gas ${gas}`);
}

/** Privacy Pools account from 0xbow's "Standardized Secret Derivation" signature, as in the app. */
async function ppSession(): Promise<Session> {
  const addressHash = keccak256(toBytes(account.address));
  const signature = await wallet.signTypedData({
    domain: { name: "Standardized Secret Derivation", version: "1", verifyingContract: zeroAddress, salt: keccak256(toHex(APP_IDENTIFIER)) },
    message: {
      purpose: "This signature is used to deterministically derive application-specific secrets from your master seed. It is not a transaction and will not cost any gas.",
      addressHash,
    },
    primaryType: "SecretDerivation",
    types: { SecretDerivation: [{ name: "purpose", type: "string" }, { name: "addressHash", type: "bytes32" }] },
  });
  const keys = new CryptoService().deriveKeysFromSignature({ signature, signerAddress: account.address, addressHash, revocableKeyIndex: "0x0" });
  const session = await PoolSessionBuilder.create({
    chainId: chain.id, rpcUrl: RPC, ownerAddress: account.address, deploymentBlock: PP_DEPLOYMENT_BLOCK,
    protocolKeys: { ...keys, revocableKeyIndex: "0x0" }, aspUrl: ASP_URL, relayers: [OXBOW_RELAYER],
    circuitGatewayUrls: ["https://ipfs.filebase.io/ipfs", "https://gateway.pinata.cloud/ipfs", ...DEFAULT_IPFS_GATEWAY_URLS],
    circuitManifest: MANIFEST as unknown as typeof DEFAULT_CIRCUIT_MANIFEST,
    walletInteractor: { type: "viem", walletClient: wallet as never },
    // Memory, never a file: a stored note cursor kept an approved note PENDING for weeks (docs/privacy-pools-spike.md).
    persistentStorage: { type: "memory" },
  } as never);
  return session as unknown as Session;
}

async function ppNotes(s: Session) {
  await s.discoverNotes();
  return (await s.exportAccount()).notes.filter((n) => n.tokenId.toLowerCase() === sepolia.usdc.toLowerCase());
}

async function quietOdds(keys: Keys) {
  const state = await fetchPoolState(pub, sepolia.pool, sepolia.deployBlock);
  const notes = await scanNotes(keys, state.leaves, (h) => state.nullifiers.has(h));
  return { tree: new MerkleTree(state.leaves.map((l) => l.leaf)), notes };
}

const qoKeys = async () => keysFromSignature(await wallet.signMessage({ message: KEY_MESSAGE }));

async function status() {
  const [s, keys] = await Promise.all([ppSession(), qoKeys()]);
  console.log(`account ${account.address}`);
  console.log("Privacy Pools:");
  const notes = await ppNotes(s);
  for (const n of notes) console.log(`  ${n.status.padEnd(8)} ${usdc(BigInt(n.value))}  ${n.commitment.slice(0, 12)}…`);
  if (notes.length === 0) console.log("  (no notes)");
  console.log(`QuietOdds private balance: ${usdc(shieldedBalance((await quietOdds(keys)).notes, ASSET.USDC))}`);
}

async function deposit(amount: string) {
  const s = await ppSession();
  if (!(await s.isKeystoreRegistered())) {
    console.log("registering the Privacy Pools keystore…");
    await s.registerKeystore();
  }
  console.log(`depositing ${amount} USDC into Privacy Pools (+1% vetting fee)…`);
  const r = await s.deposit({ tokenId: sepolia.usdc, value: toHex(parseUnits(amount, 6)) });
  await step(`Privacy Pools deposit ${amount} USDC (public)`, r.txHash);
  console.log("now wait for the ASP: `npx tsx pp-e2e.ts status` until it shows ACTIVE");
}

/** Step 3: an ACTIVE Privacy Pools note → a new QuietOdds note, through /pp-fund. Returns its note index. */
async function fund(keys: Keys, amount: bigint): Promise<number> {
  const s = await ppSession();
  const q = await api.quote();
  if (!q.fees.ppFund) throw new Error(`the relayer at ${RELAYER_URL} has no /pp-fund yet`);
  const fee = BigInt(q.fees.ppFund.usdc);
  const total = amount + fee;
  const input = (await ppNotes(s))
    .filter((n) => n.status === "ACTIVE" && BigInt(n.value) >= total)
    .sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1))[0];
  if (!input) throw new Error(`no approved Privacy Pools note covers ${usdc(total)} (amount + relayer fee)`);

  const { notes } = await quietOdds(keys);
  const index = nextNoteIndex(notes);
  const ciphertext = await encryptNote(keys.viewingKey, { kind: "balance", index, asset: ASSET.USDC, amount });
  const data = encodeFundingData({ precommitment: deriveNote(keys, index).precommitment, ciphertext, relayer: q.relayer, fee });
  const depositor = sepolia.privacyPools.depositor;

  console.log(`proving the Privacy Pools transact (${usdc(total)} from a ${usdc(BigInt(input.value))} note)…`);
  const t0 = Date.now();
  const res = await s.delegates.withdraw.core.prepareTransact({
    inputCommitments: [input.commitment], amount: toHex(total), tokenId: sepolia.usdc, relayAddress: q.relayer,
    feeAmount: "0x0", processorAddress: depositor, amountOut: toHex(total), recipientAddress: depositor,
    transactParams: { processor: depositor, data }, pendingKeystoreRegistration: false,
  });
  console.log(`  proved in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  const [proof, params, noteData] = decodeFunctionData({ abi: TRANSACT_ABI, data: res.transactTx.data }).args;
  if (params.processor.toLowerCase() !== depositor.toLowerCase() || params.data !== data) throw new Error("proof isn't bound to our deposit");
  const r = await api.ppFund(ppFundBody(proof, data, [...noteData]));
  if (r.status !== "success") throw new Error(`pp-fund reverted: ${r.txHash}`);
  await step(`fund ${usdc(amount)} from Privacy Pools into QuietOdds (relayed, fee ${usdc(fee)})`, r.txHash, r.gasUsed);
  return index;
}

/** The newest market that's open for at least another 10 minutes. */
async function openMarket(): Promise<bigint> {
  const now = (await pub.getBlock()).timestamp;
  const count = await pub.readContract({ address: sepolia.markets, abi: marketsAbi, functionName: "marketCount" });
  for (let id = count; id > 0n; id--) {
    if (sepolia.hiddenMarkets.includes(id)) continue;
    const m = await pub.readContract({ address: sepolia.markets, abi: marketsAbi, functionName: "getMarket", args: [id] });
    if (m.closeTime > now + 600n) return id;
  }
  throw new Error("no open market");
}

/** Step 4: a private bet, from the note just funded when there is one. */
async function bet(keys: Keys, funded?: number) {
  const q = await api.quote();
  const fee = BigInt(q.fees.bet.usdc);
  const { tree, notes } = await quietOdds(keys);
  const covers = spendableNotes(notes, ASSET.USDC).filter((n) => n.data.kind === "balance" && n.data.amount >= STAKE + fee);
  const note = covers.find((n) => n.data.index === funded) ?? covers[0];
  if (!note) throw new Error(`no private note covers ${usdc(STAKE + fee)}`);
  const market = await openMarket();
  const prover = await Prover.create();
  try {
    const plan = await buildSpend({
      keys, note, tree, publicAmount: STAKE, fee, relayer: q.relayer,
      action: { type: "bet", market, side: 0n }, changeIndex: nextNoteIndex(notes),
    });
    const { proof } = await prover.prove("spend", plan.inputs);
    const r = await api.spend(spendBody(plan, proof));
    if (r.status !== "success") throw new Error(`bet reverted: ${r.txHash}`);
    await step(`private bet ${usdc(STAKE)} on market ${market}, side 0 (relayed)`, r.txHash, r.gasUsed);
  } finally {
    await prover.destroy();
  }
}

async function run(amount?: string) {
  console.log(`relayer ${RELAYER_URL}`);
  const keys = await qoKeys();
  const funded = amount ? await fund(keys, parseUnits(amount, 6)) : undefined;
  await bet(keys, funded);
  console.log(`QuietOdds private balance now ${usdc(shieldedBalance((await quietOdds(keys)).notes, ASSET.USDC))}`);
}

const [cmd = "status", arg] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = { status, deposit: () => deposit(arg ?? "2"), run: () => run(arg) };
if (!commands[cmd]) throw new Error(`unknown command ${cmd}`);
try {
  await commands[cmd]();
  process.exit(0);
} catch (e) {
  // Errors can echo RPC URLs, which may embed API keys.
  console.error((e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 1500));
  process.exit(1);
}
