// Builds the app as plain static files and packs them for IPFS.
//
//   npm run build:ipfs -w app
//
// out/            the static site (open index.html through any IPFS gateway)
// quietodds.car   the same files as a CAR, ready to upload to a pinning service
// lib/ipfs.json   the root CID and the commit it was built from, shown on the
//                 Vercel build's /verified page
//
// The build is reproducible: the same commit gives the same files and so the
// same CID, which is how anyone can check that a CID is this code. ipfs.json
// itself never ends up in the export (/verified leaves it out there), so
// committing it doesn't change the CID it records.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
const run = (cmd, args, env = {}) =>
  execFileSync(cmd, args, { cwd: APP, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });

rmSync(`${APP}out`, { recursive: true, force: true });
rmSync(`${APP}.next`, { recursive: true, force: true });
run("npx", ["next", "build"], { NEXT_OUTPUT: "export", NEXT_TELEMETRY_DISABLED: "1" });

// --no-wrap: the root CID is out/ itself, so index.html sits at the root.
run("npx", ["ipfs-car", "pack", "out", "--no-wrap", "--output", "quietodds.car"]);
const cid = run("npx", ["ipfs-car", "roots", "quietodds.car"]).trim().split("\n")[0];
if (!/^bafy[a-z2-7]+$/.test(cid)) throw new Error(`unexpected root CID: ${cid}`);

const git = (args) => execFileSync("git", args, { cwd: APP, encoding: "utf8" }).trim();
const dirty = git(["status", "--porcelain", "--", ".", "../lib", "../deployments"]).length > 0;
const next = createRequire(import.meta.url)("next/package.json").version;
const record = {
  cid,
  commit: git(["rev-parse", "HEAD"]),
  // A build from uncommitted changes can't be reproduced from the commit.
  clean: !dirty,
  next,
  gateways: [`https://${cid}.ipfs.dweb.link/`, `https://${cid}.ipfs.w3s.link/`],
};
writeFileSync(`${APP}lib/ipfs.json`, JSON.stringify(record, null, 2) + "\n");
console.log(`\nIPFS root ${cid}${dirty ? "  (built from uncommitted changes)" : ""}`);
console.log("Pin it by uploading quietodds.car to a pinning service, then open:");
for (const g of record.gateways) console.log(`  ${g}`);
