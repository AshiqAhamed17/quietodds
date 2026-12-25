"use client";

/// Funding from Privacy Pools v2 (0xbow). A Privacy Pools note is withdrawn
/// straight into PrivacyPoolsDepositor, which shields it into a new QuietOdds
/// note in the same transaction; our relayer submits it. The SDK (snarkjs,
/// 20–70 MB proving keys from IPFS) is imported only when the user opens this.
///
/// Privacy Pools reads go to `PP_RPC` directly, not through Anon-RPC: the SDK
/// takes an RPC URL, not a transport. The ASP API is 0xbow's own server.

import {
  decodeFunctionData, keccak256, toBytes, toHex, zeroAddress,
  type Account, type Address, type Chain, type Hex, type Transport, type WalletClient,
} from "viem";
import { encodeFundingData, ppFundBody, type PpNoteData, type PpTransactProof } from "@quietodds/lib";
import { CHAIN, DEPLOYMENT } from "@/lib/contract";
import { relayer } from "@/lib/private";
import circuits from "./sepolia-v9-circuits.json";
import type { FundingSource, ShieldNote, SourceBalance } from "./types";

type Wallet = WalletClient<Transport, Chain, Account>;

export const PP_APP_URL = "https://v2.privacypools.com";
const PP_RPC = DEPLOYMENT.publicRpc;
const ASP_URL = "https://api-dev.0xbow.io";
/// Creation block of the earliest V9 contract (the keystore), from Etherscan:
/// scanning from here instead of 0 makes note discovery much faster.
const DEPLOYMENT_BLOCK = toHex(10_932_354n);
/// ipfs.io (the SDK default) rate-limits the proving keys.
const GATEWAYS = ["https://ipfs.filebase.io/ipfs", "https://gateway.pinata.cloud/ipfs"];
/// The builder needs one relayer entry; we never relay through 0xbow's.
const OXBOW_RELAYER = {
  url: "https://relayer-v2-staging-149184580131.us-east1.run.app",
  name: "0xBow Relayer",
  chainId: 11155111,
  chainType: "evm" as const,
  status: "active" as const,
  address: "0x4Ba5fF376865b370790A56276C63e7984DCFf1f7" as Address,
  processorAddress: "0x762665Dc7aAeeA25DC1759AEBef1F61730497f6e" as Address,
};

/// Sepolia V9 verifies with SDK 1.0.0's dev keys, not 1.1.0's ceremony keys,
/// so pin the 1.0.0 manifest (docs/privacy-pools-spike.md). Its sha256 digests
/// need a 0x prefix to pass the builder's schema.
const MANIFEST = Object.fromEntries(
  Object.entries(circuits as Record<string, Record<string, string>>).map(([k, v]) => [
    k,
    Object.fromEntries(Object.entries(v).map(([f, x]) => [f, /Sha256$/.test(f) && !x.startsWith("0x") ? `0x${x}` : x])),
  ]),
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

/// The SDK's own types are wide; this is the part we use.
interface PpNote {
  status: string;
  value: string;
  tokenId: Address;
  commitment: Hex;
}
interface Session {
  discoverNotes(): Promise<unknown>;
  exportAccount(): Promise<{ notes: PpNote[] }>;
  isKeystoreRegistered(): Promise<boolean>;
  delegates: { withdraw: { core: { prepareTransact(p: Record<string, unknown>): Promise<{ transactTx: { data: Hex } }> } } };
}

/// 0xbow's "Standardized Secret Derivation" payload (their sample app). It is
/// part of the key, so it must stay byte-for-byte stable.
function derivationPayload(signer: Address, appIdentifier: string) {
  return {
    domain: {
      name: "Standardized Secret Derivation",
      version: "1",
      verifyingContract: zeroAddress,
      salt: keccak256(toHex(appIdentifier)),
    },
    message: {
      purpose:
        "This signature is used to deterministically derive application-specific secrets from your master seed. It is not a transaction and will not cost any gas.",
      addressHash: keccak256(toBytes(signer)),
    },
    primaryType: "SecretDerivation" as const,
    types: { SecretDerivation: [{ name: "purpose", type: "string" }, { name: "addressHash", type: "bytes32" }] },
  };
}

/// Asks the wallet for one signature, derives the Privacy Pools keys from it
/// (held in memory only) and opens a session. Separate from the QuietOdds key
/// signature: a different message, a different account.
async function openSession(wallet: Wallet): Promise<Session> {
  const sdk = await import("@0xbow/privacy-pools-v2-sdk");
  const owner = wallet.account.address;
  const payload = derivationPayload(owner, sdk.APP_IDENTIFIER);
  const signature = await wallet.signTypedData(payload);
  const keys = new sdk.CryptoService().deriveKeysFromSignature({
    signature,
    signerAddress: owner,
    addressHash: payload.message.addressHash,
    revocableKeyIndex: "0x0",
  });
  const session = await sdk.PoolSessionBuilder.create({
    chainId: CHAIN.id,
    rpcUrl: PP_RPC,
    ownerAddress: owner,
    deploymentBlock: DEPLOYMENT_BLOCK,
    protocolKeys: { ...keys, revocableKeyIndex: "0x0" },
    aspUrl: ASP_URL,
    relayers: [OXBOW_RELAYER],
    circuitGatewayUrls: [...GATEWAYS, ...sdk.DEFAULT_IPFS_GATEWAY_URLS],
    circuitManifest: MANIFEST as unknown as typeof sdk.DEFAULT_CIRCUIT_MANIFEST,
    walletInteractor: { type: "viem", walletClient: wallet as never },
    // Notes live in this tab only, like the QuietOdds keys.
    persistentStorage: { type: "memory" },
  } as never);
  return session as unknown as Session;
}

interface Prepared {
  input: PpNote;
  total: bigint;
  data: Hex;
  proof?: PpTransactProof;
  noteData?: PpNoteData[];
}

export interface PrivacyPoolsSource extends FundingSource<Prepared> {
  /** Every note, for the UI's PENDING / ACTIVE list. */
  notes(): Promise<PpNote[]>;
  registered(): Promise<boolean>;
}

/// The relayer's fee for /pp-fund, and its address. Older relayers don't offer it.
async function ppQuote() {
  const q = await relayer.quote();
  if (!q.fees.ppFund) throw new Error("The relayer doesn't support funding from Privacy Pools yet");
  return { fee: BigInt(q.fees.ppFund.usdc), relayer: q.relayer };
}

const isUsdc = (n: PpNote) => n.tokenId.toLowerCase() === DEPLOYMENT.usdc.toLowerCase();
const sum = (ns: PpNote[]) => ns.reduce((s, n) => s + BigInt(n.value), 0n);

export async function connectPrivacyPools(wallet: Wallet): Promise<PrivacyPoolsSource> {
  const session = await openSession(wallet);
  if (!DEPLOYMENT.privacyPools) throw new Error(`Privacy Pools funding isn't live on ${CHAIN.name}`);
  const depositor = DEPLOYMENT.privacyPools.depositor;
  let synced: PpNote[] | null = null;

  async function notes(fresh = false) {
    if (!synced || fresh) {
      await session.discoverNotes();
      synced = (await session.exportAccount()).notes.filter(isUsdc);
    }
    return synced;
  }

  return {
    id: "privacyPools",
    label: "Privacy Pools",
    asset: 1n,
    notes: () => notes(true),
    registered: () => session.isKeystoreRegistered(),

    async balance(): Promise<SourceBalance> {
      const all = await notes();
      return { available: sum(all.filter((n) => n.status === "ACTIVE")), pending: sum(all.filter((n) => n.status === "PENDING")) };
    },

    quoteFee: async () => (await ppQuote()).fee,

    async prepare(note: ShieldNote): Promise<Prepared> {
      const [{ fee, relayer: relayerAddress }, all] = await Promise.all([ppQuote(), notes()]);
      const total = note.amount + fee;
      // One input note per transact, like QuietOdds spends: pick the smallest that covers it.
      const input = all
        .filter((n) => n.status === "ACTIVE" && BigInt(n.value) >= total)
        .sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1))[0];
      if (!input) throw new Error("No single approved Privacy Pools note covers this amount plus the relayer fee");
      const data = encodeFundingData({ precommitment: note.precommitment, ciphertext: note.ciphertext, relayer: relayerAddress, fee });
      return { input, total, data };
    },

    async prove(p: Prepared): Promise<Prepared> {
      // The session's public withdraw always pays 0xbow's relay contract; the
      // orchestrator under it takes our processor and data. Skipping the SDK's
      // simulation is required: only the processor may send this transact.
      const res = await session.delegates.withdraw.core.prepareTransact({
        inputCommitments: [p.input.commitment],
        amount: toHex(p.total),
        tokenId: DEPLOYMENT.usdc,
        relayAddress: (await ppQuote()).relayer,
        feeAmount: "0x0",
        processorAddress: depositor,
        amountOut: toHex(p.total),
        recipientAddress: depositor,
        transactParams: { processor: depositor, data: p.data },
        pendingKeystoreRegistration: false,
      });
      const { args } = decodeFunctionData({ abi: TRANSACT_ABI, data: res.transactTx.data });
      const [proof, params, noteData] = args;
      if (params.processor.toLowerCase() !== depositor.toLowerCase() || params.data !== p.data) {
        throw new Error("The Privacy Pools proof isn't bound to QuietOdds' deposit: not sending it");
      }
      return { ...p, proof, noteData: [...noteData] };
    },

    async submit(p: Prepared): Promise<Hex> {
      if (!p.proof || !p.noteData) throw new Error("Prove first");
      const res = await relayer.ppFund(ppFundBody(p.proof, p.data, p.noteData));
      if (res.status !== "success") throw new Error(`Transaction reverted: ${res.txHash}`);
      synced = null;
      return res.txHash;
    },
  };
}
