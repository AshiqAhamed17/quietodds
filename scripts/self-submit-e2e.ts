// Self-submit on Sepolia (task 2.3): with no relayer, Rahul proves a withdraw
// that names his own wallet as relayer with fee 0, and sends it himself.
// His whole biggest USDC note goes to a fresh address.
//   npm run self-submit -w scripts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, formatUnits, http, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia as chain } from "viem/chains";
import {
  ASSET, KEY_MESSAGE, MerkleTree, buildSpend, fetchPoolState, keysFromSignature, nextNoteIndex, scanNotes, selfRelay,
  sepolia, spendableNotes, submitSpend,
} from "@quietodds/lib";
import { Prover } from "@quietodds/lib/prover";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
const key = process.env.USER2_PRIVATE_KEY;
if (!key || !process.env.SEPOLIA_RPC_URL) throw new Error("USER2_PRIVATE_KEY and SEPOLIA_RPC_URL must be set");

const pub = createPublicClient({ chain, transport: http(process.env.LOGS_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
const rahul = createWalletClient({ chain, transport: http(process.env.SEPOLIA_RPC_URL), account: privateKeyToAccount(key as Hex) });
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;

async function main() {
  const keys = keysFromSignature(await rahul.signMessage({ message: KEY_MESSAGE }));
  const state = await fetchPoolState(pub, sepolia.pool, sepolia.deployBlock);
  const notes = await scanNotes(keys, state.leaves, (h) => state.nullifiers.has(h));
  const tree = new MerkleTree(state.leaves.map((l) => l.leaf));
  const note = spendableNotes(notes, ASSET.USDC)[0];
  if (!note || note.data.kind !== "balance") throw new Error("Rahul has no private USDC");
  console.log(`rahul ${rahul.account.address}: biggest note ${usdc(note.data.amount)}`);

  const fresh = privateKeyToAccount(generatePrivateKey()).address as Address;
  const plan = await buildSpend({
    keys, note, tree, publicAmount: note.data.amount, ...selfRelay(rahul.account.address),
    action: { type: "withdraw", recipient: fresh }, changeIndex: nextNoteIndex(notes),
  });
  const prover = await Prover.create();
  const { proof } = await prover.prove("spend", plan.inputs);
  await prover.destroy();

  const res = await submitSpend(pub, rahul, sepolia.pool, plan, proof);
  const got = await pub.readContract({ address: sepolia.usdc, abi: erc20, functionName: "balanceOf", args: [fresh] });
  console.log(`  ✓ self-submitted withdraw ${res.txHash} ${res.status} gas ${res.gasUsed}`);
  console.log(`  fresh ${fresh} holds ${usdc(got)} (no relayer fee)`);

  const file = `${ROOT}deployments/e2e-sepolia.json`;
  const record = JSON.parse(readFileSync(file, "utf8"));
  record.selfSubmit = {
    step: `rahul: withdraw ${usdc(note.data.amount)} to fresh ${fresh}, sent from his own wallet (no relayer, fee 0)`,
    tx: res.txHash,
    gasUsed: res.gasUsed,
    freshBalance: got.toString(),
  };
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
