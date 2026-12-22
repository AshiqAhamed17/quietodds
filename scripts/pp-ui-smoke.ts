// Browser smoke test for the deposit page's "From Privacy Pools" tab: checks the
// Privacy Pools SDK loads and runs in a real browser, derives the same account as
// scripts/pp-spike, and lists its notes.
//
//   npm run dev -w app            (in another terminal)
//   npx tsx pp-ui-smoke.ts [url]  (default http://localhost:3000)
//   DIRECT=1 turns Anon-RPC off; FUND=0.9 also moves 0.9 USDC into QuietOdds.
//
// A stand-in EIP-1193 wallet signs in this Node process with USER2 from .env (the
// spike's Privacy Pools account); the key never enters the page and is never printed.
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
if (existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
const key = process.env.USER2_PRIVATE_KEY as Hex | undefined;
if (!key) throw new Error("USER2_PRIVATE_KEY is not set in .env");
const account = privateKeyToAccount(key);
const RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const url = process.argv[2] ?? "http://localhost:3000";

async function wallet(method: string, params: unknown[] = []): Promise<unknown> {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [account.address];
    case "eth_chainId":
      return "0xaa36a7";
    case "net_version":
      return "11155111";
    case "wallet_switchEthereumChain":
      return null;
    case "personal_sign":
      return account.signMessage({ message: { raw: params[0] as Hex } });
    case "eth_signTypedData_v4": {
      const { domain, types, primaryType, message } = JSON.parse(params[1] as string);
      delete types.EIP712Domain;
      return account.signTypedData({ domain, types, primaryType, message });
    }
    case "eth_sendTransaction":
      throw new Error("smoke test: refusing to send a transaction");
    default: {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const json = await res.json();
      if (json.error) throw new Error(json.error.message);
      return json.result;
    }
  }
}

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.exposeFunction("__wallet", (method: string, params: unknown[]) => wallet(method, params));
// DIRECT=1: Anon-RPC off, reads go straight to the RPC (to tell mixnet issues apart).
if (process.env.DIRECT) await page.addInitScript(`localStorage.setItem("quietodds:anon-rpc", "off")`);
// A string, not a function: tsx would inject helpers the page doesn't have.
await page.addInitScript(`
  window.ethereum = {
    isMetaMask: true,
    request: ({ method, params }) => window.__wallet(method, params ?? []),
    on: () => {},
    removeListener: () => {},
  };
`);

try {
  await page.goto(`${url}/deposit`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Unlock private account" }).click();
  await page.getByRole("tab", { name: "From Privacy Pools" }).click();
  await page.getByRole("button", { name: "Open my Privacy Pools account" }).click();
  const t0 = Date.now();
  await Promise.race([
    page.getByText(/Approved, ready to move/).waitFor({ timeout: 300_000 }),
    page.locator(".field-error").waitFor({ timeout: 300_000 }).then(async () => {
      throw new Error(await page.locator(".field-error").innerText());
    }),
  ]);
  console.log(`notes loaded in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  for (const row of await page.locator(".kv").allInnerTexts()) console.log("  " + row.replace(/\s+/g, " "));
  // FUND=0.9: also move that much into QuietOdds (proves in the browser, relays through /pp-fund).
  if (process.env.FUND) {
    await page.getByLabel("Amount to move").fill(process.env.FUND);
    await page.getByRole("button", { name: /^Move .* into QuietOdds$/ }).click();
    const t1 = Date.now();
    const done = page.getByText(/Moved .* from Privacy Pools into your private balance/);
    await done.waitFor({ timeout: 3_600_000 });
    console.log(`funded in ${((Date.now() - t1) / 1000).toFixed(0)}s: ${await done.innerText()}`);
    const tx = await page.locator("a[href*='/tx/']").first().getAttribute("href");
    console.log(`  ${tx}`);
  }
  await page.screenshot({ path: fileURLToPath(new URL("./.pp-ui-smoke.png", import.meta.url)), fullPage: true });
} catch (e) {
  const err = await page.locator(".field-error").allInnerTexts().catch(() => []);
  console.error("FAILED:", (e as Error).message.split("\n")[0], err.join(" | "));
  await page.screenshot({ path: fileURLToPath(new URL("./.pp-ui-smoke.png", import.meta.url)), fullPage: true });
  process.exitCode = 1;
} finally {
  if (errors.length) console.log("page errors:\n  " + [...new Set(errors)].slice(0, 10).map((e) => e.slice(0, 300)).join("\n  "));
  await browser.close();
}
