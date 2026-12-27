// A minimal injected wallet (window.ethereum) for the tests: every request goes
// to anvil, which signs for its own unlocked dev accounts. No keys in the page.
import type { Page } from "@playwright/test";
import { STACK } from "./stack-config";

export async function installWallet(page: Page) {
  await page.addInitScript(
    ({ rpc, account }) => {
      let id = 0;
      const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
      const call = async (method: string, params: unknown[] = []) => {
        const res = await fetch(rpc, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
        });
        const body = await res.json();
        if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code });
        return body.result;
      };
      const ethereum = {
        isMetaMask: true,
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          switch (method) {
            case "eth_requestAccounts":
            case "eth_accounts":
              return [account];
            case "wallet_switchEthereumChain":
            case "wallet_addEthereumChain":
            case "wallet_watchAsset":
              return null;
            case "wallet_requestPermissions":
            case "wallet_getPermissions":
              return [{ parentCapability: "eth_accounts" }];
            default:
              return call(method, params);
          }
        },
        on: (e: string, f: (...a: unknown[]) => void) => void (listeners[e] ??= []).push(f),
        removeListener: (e: string, f: (...a: unknown[]) => void) => {
          listeners[e] = (listeners[e] ?? []).filter((g) => g !== f);
        },
      };
      Object.defineProperty(window, "ethereum", { value: ethereum, configurable: true });
    },
    { rpc: STACK.rpc, account: STACK.user },
  );
}
