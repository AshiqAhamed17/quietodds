// Ports and keys for the local test stack (stack.ts), shared with the specs.
// Keys are anvil's public dev accounts: worthless outside a local chain.
const anvilPort = 8645;
const relayerPort = 8789;
const appPort = 3100;

export const STACK = {
  anvilPort,
  relayerPort,
  appPort,
  rpc: `http://127.0.0.1:${anvilPort}`,
  relayerUrl: `http://127.0.0.1:${relayerPort}`,
  appUrl: `http://127.0.0.1:${appPort}`,
  /** anvil account 0: deploys, owns Markets, mints test USDC. */
  deployerKey: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  /** anvil account 8: the relayer. */
  relayerKey: "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
  /** anvil account 1: the user, behind the test wallet in the browser. */
  user: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
} as const;
