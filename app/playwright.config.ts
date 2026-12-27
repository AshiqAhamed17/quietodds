import { defineConfig, devices } from "@playwright/test";
import { STACK } from "./e2e/stack-config";

/// Smoke tests against the whole stack on one machine: anvil, a fresh
/// deployment, the relayer and a production build of the app (e2e/stack.ts).
export default defineConfig({
  testDir: "./e2e",
  timeout: 300_000, // the private flow proves twice in a headless browser
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1, // one chain, one user: tests run in order
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: STACK.appUrl,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: "npx tsx e2e/stack.ts",
    url: STACK.appUrl,
    timeout: 300_000,
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
