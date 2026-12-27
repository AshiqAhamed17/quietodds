import type { NextConfig } from "next";

/// `npm run build:ipfs` sets NEXT_OUTPUT=export: plain files in out/, no server.
/// The relayer serves the few things a server did (snapshots, the Uniswap proxy).
const ipfs = process.env.NEXT_OUTPUT === "export";

const nextConfig: NextConfig = {
  // @quietodds/lib ships TypeScript source (shared with the relayer and scripts).
  transpilePackages: ["@quietodds/lib"],
  // The Playwright stack builds into its own folder (e2e/stack.ts).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // A fixed build id, so the same commit exports byte-identical files (and the same CID).
  generateBuildId: async () => "quietodds",
  ...(ipfs
    ? {
        output: "export",
        // market/index.html etc., which IPFS gateways serve for /market/.
        trailingSlash: true,
        images: { unoptimized: true },
      }
    : {
        // Cross-origin isolation lets bb.js prove on every core (SharedArrayBuffer).
        // `credentialless` keeps cross-origin fetches (RPC, relayer) working without CORP headers.
        // IPFS gateways can't send these; the prover then uses one thread.
        async headers() {
          return [
            {
              source: "/:path*",
              headers: [
                { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
                { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
                { key: "Referrer-Policy", value: "no-referrer" },
              ],
            },
          ];
        },
        // Market pages moved from /markets/N to /market?id=N (the export can't know ids).
        async redirects() {
          return [{ source: "/markets/:id(\\d+)", destination: "/market?id=:id", permanent: true }];
        },
      }),
};

export default nextConfig;
