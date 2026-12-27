"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};
const cidFromHost = () => /^(bafy[a-z2-7]+)\.ipfs\./.exec(window.location.hostname)?.[1] ?? null;

/// On the IPFS build: the CID this copy was loaded from, read from a subdomain
/// gateway's host name (bafy….ipfs.dweb.link). The page can't contain its own CID.
export function IpfsHere() {
  // The host never changes; null while prerendering.
  const cid = useSyncExternalStore(noSubscribe, cidFromHost, () => null);
  return cid ? (
    <p>
      You&apos;re viewing it from <span className="mono">{cid}</span>. Compare that with the CID in the repo&apos;s{" "}
      <span className="mono">app/lib/ipfs.json</span>, or rebuild it yourself.
    </p>
  ) : (
    <p>
      You&apos;re viewing a static copy. Compare the CID in your address bar with the one in the repo&apos;s{" "}
      <span className="mono">app/lib/ipfs.json</span>, or rebuild it yourself.
    </p>
  );
}
