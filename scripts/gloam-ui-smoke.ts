// Browser smoke test for the deposit page's Gloam tabs: opens the Gloam account
// (wallet notes) in a real browser and lists its notes; FUND=1 moves the first note
// into QuietOdds, CASHOUT=0.5 sends that much back into the account's Gloam address.
//
//   npm run dev -w app            (in another terminal)
//   npx tsx gloam-ui-smoke.ts [url]  (default http://localhost:3000)
//   DIRECT=1 turns Anon-RPC off. Needs a relayer with the Gloam routes (NEXT_PUBLIC_RELAYER_URL).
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
  await page.getByRole("tab", { name: "From Gloam" }).click();
  await page.getByRole("button", { name: "Open my Gloam account" }).click();
  const t0 = Date.now();
  const fail = page.locator(".field-error").waitFor({ timeout: 300_000 }).then(async () => {
    throw new Error(await page.locator(".field-error").innerText());
  });
  await Promise.race([page.getByRole("button", { name: "Check again" }).waitFor({ timeout: 300_000 }), fail]);
  await page.getByText(/USDC note →|No USDC notes/).first().waitFor({ timeout: 120_000 });
  console.log(`Gloam account opened in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  for (const row of await page.locator(".kv").allInnerTexts()) console.log("  " + row.replace(/\s+/g, " "));

  const done = async (re: RegExp) => {
    const t = Date.now();
    const el = page.getByText(re);
    await Promise.race([el.waitFor({ timeout: 1_800_000 }), page.locator(".action-error, .err").waitFor({ timeout: 1_800_000 }).then(async () => { throw new Error("action failed"); })]);
    console.log(`  done in ${((Date.now() - t) / 1000).toFixed(0)}s: ${(await el.innerText()).replace(/\s+/g, " ")}`);
    for (const a of await page.locator("a[href*='/tx/']").all()) console.log(`  ${await a.getAttribute("href")}`);
  };
  if (process.env.FUND) {
    await page.getByRole("button", { name: "Move" }).first().click();
    await done(/Moved a .* Gloam note into your private balance/);
  }
  if (process.env.CASHOUT) {
    await page.getByRole("tab", { name: "To Gloam" }).click();
    await page.getByLabel("Amount to send").fill(process.env.CASHOUT);
    await page.getByRole("button", { name: /^Send .* to Gloam$/ }).click();
    await done(/Sent .* USDC into Gloam/);
  }
  await page.screenshot({ path: fileURLToPath(new URL("./.gloam-ui-smoke.png", import.meta.url)), fullPage: true });
} catch (e) {
  const err = await page.locator(".field-error, .action-status").allInnerTexts().catch(() => []);
  console.error("FAILED:", (e as Error).message.split("\n")[0], err.join(" | ").slice(0, 600));
  await page.screenshot({ path: fileURLToPath(new URL("./.gloam-ui-smoke.png", import.meta.url)), fullPage: true });
  process.exitCode = 1;
} finally {
  if (errors.length) console.log("page errors:\n  " + [...new Set(errors)].slice(0, 10).map((e) => e.slice(0, 300)).join("\n  "));
  await browser.close();
}
