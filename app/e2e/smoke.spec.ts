// Smoke tests on a local anvil (stack.ts): every page renders, then one user
// goes through the private flow in a real browser with real proofs:
// deposit -> relayed bet -> portfolio -> deposit again -> one withdraw of
// everything, which needs both notes (spend2).
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { STACK } from "./stack-config";
import { installWallet } from "./wallet";

const local = () =>
  JSON.parse(readFileSync(`${__dirname}/../../deployments/quietodds-local.json`, "utf8")) as { USDC: Address };
const token = parseAbi(["function mint(address,uint256)", "function balanceOf(address) view returns (uint256)"]);
const pub = createPublicClient({ chain: foundry, transport: http(STACK.rpc) });
const deployer = createWalletClient({ chain: foundry, transport: http(STACK.rpc), account: privateKeyToAccount(STACK.deployerKey as Hex) });
const usdcOf = (a: Address) => pub.readContract({ address: local().USDC, abi: token, functionName: "balanceOf", args: [a] });

/** Page crashes only: a failed read of a contract this chain doesn't have is not one. */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** Connects the test wallet and unlocks the private account (keys live in the tab, so after every load). */
async function unlock(page: Page) {
  const connect = page.getByRole("button", { name: "Connect wallet" }).first();
  if (await connect.isVisible().catch(() => false)) await connect.click();
  // "Unlock private account" in a form's gate, "Sign to unlock" on the portfolio.
  const button = page.getByRole("button", { name: /^(Unlock private account|Sign to unlock)$/ });
  await button.first().click();
  await expect(button).toHaveCount(0);
}

/** Waits for an action's result line; fails fast with the app's own error. */
async function done(page: Page, summary: RegExp) {
  const status = page.locator(".action-status").filter({ hasText: summary }).or(page.locator(".action-status.err"));
  await expect(status.first()).toBeVisible({ timeout: 180_000 });
  const err = page.locator(".action-status.err");
  if (await err.count()) throw new Error(`action failed: ${await err.first().innerText()}`);
}

const formWith = (page: Page, button: RegExp) => page.locator(".form").filter({ has: page.getByRole("button", { name: button }) });

async function deposit(page: Page, amount: string) {
  await page.goto("/deposit/");
  await unlock(page);
  const form = formWith(page, /^Deposit \d/);
  await form.locator("input").first().fill(amount);
  await form.getByRole("button", { name: `Deposit ${amount} USDC` }).click();
  await done(page, new RegExp(`Deposited ${amount} USDC`));
}

test("every page renders without crashing", async ({ page }) => {
  const errors = watchErrors(page);
  for (const [path, heading] of [
    ["/", /QuietOdds/],
    ["/markets/", /Markets/],
    ["/market/?id=1", /Local test market/],
    ["/portfolio/", /Portfolio/],
    ["/deposit/", /Deposit/],
    ["/batch/", /Batch/],
    ["/swap/", /Swap/],
    ["/verified/", /Check the math/],
  ] as const) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toHaveText(heading);
  }
  expect(errors).toEqual([]);
});

test("old /markets/N links redirect to /market?id=N", async ({ page }) => {
  await page.goto("/markets/1");
  await expect(page).toHaveURL(/\/market\?id=1/);
});

test("deposit, private bet, portfolio, then a two-note withdraw", async ({ page }) => {
  const errors = watchErrors(page);
  await installWallet(page);
  const hash = await deployer.writeContract({ address: local().USDC, abi: token, functionName: "mint", args: [STACK.user, 50_000_000n] });
  await pub.waitForTransactionReceipt({ hash });

  // 1. A public deposit from the wallet (approve + deposit).
  await deposit(page, "20");

  // 2. A private bet, proved in this browser and sent by the relayer.
  await page.goto("/market/?id=1");
  await unlock(page);
  const bet = page.locator("#bet");
  await bet.getByRole("button", { name: "Yes", exact: true }).click();
  await bet.locator("input").fill("5");
  await bet.getByRole("button", { name: "Bet 5 USDC on Yes" }).click();
  await done(page, /Bet \$5\.00 on Yes/);

  // 3. The position shows in the portfolio.
  await page.goto("/portfolio/");
  await unlock(page);
  await expect(page.getByText("Local test market").first()).toBeVisible();

  // 4. A second deposit: now 14.95 (bet change) + 10 USDC in two notes.
  await deposit(page, "10");

  // 5. Withdraw everything in one action: neither note covers it, so it's a spend2.
  const fresh = privateKeyToAccount(`0x${"77".repeat(32)}`).address;
  await page.goto("/deposit/");
  await unlock(page);
  const withdraw = formWith(page, /^Withdraw USDC/);
  await withdraw.getByPlaceholder("0x…").fill(fresh);
  await withdraw.getByRole("button", { name: "Withdraw USDC" }).click();
  await done(page, /Sent 24\.9/);
  expect(await usdcOf(fresh)).toBe(24_900_000n);

  expect(errors).toEqual([]);
});
