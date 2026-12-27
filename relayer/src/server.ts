import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { getAddress } from "viem";
import { z } from "zod";
import { RelayError, type Relayer } from "./relayer.ts";
import { SNAPSHOT_CACHE, UNISWAP_ACTIONS, scrub, type PublicReads } from "./public.ts";

const hex = z.string().regex(/^0x([0-9a-fA-F]{2})*$/, "hex bytes") as z.ZodType<`0x${string}`>;
const uint = z
  .union([z.string().regex(/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/), z.number().int().nonnegative()])
  .transform((v) => BigInt(v))
  .refine((v) => v < 2n ** 256n, "out of range");
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((a) => getAddress(a));

const spendSchema = z.object({
  args: z.object({
    root: uint, nullifierHash: uint, asset: uint, changeCommitment: uint, publicAmount: uint, actionType: uint,
    actionParam1: uint, actionParam2: uint, outPrecommitment: uint, relayer: address, fee: uint, recipient: address,
  }),
  /** Present for a two-note spend: sent to ShieldedPool.spend2. */
  nullifierHash2: uint.optional(),
  proof: hex,
  changeCiphertext: hex,
  outCiphertext: hex,
});

const redeemSchema = z.object({
  args: z.object({
    root: uint, nullifierHash: uint, kind: uint, id: uint, outCommitment: uint, relayer: address, fee: uint,
  }),
  proof: hex,
  outCiphertext: hex,
});

const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/) as z.ZodType<`0x${string}`>;
const pair = z.tuple([uint, uint]);

// Sizes are capped well above what a PoolVault transact uses, so a body can't
// make the simulation expensive.
const ppFundSchema = z.object({
  proof: z.object({
    pA: pair,
    pB: z.tuple([pair, pair]),
    pC: pair,
    pubSignals: z.array(z.array(uint).max(64)).max(8),
  }),
  data: hex,
  noteData: z.array(z.object({ hint: bytes32, data: hex })).max(8),
});

const gloamFundSchema = z.object({
  unshield: z.object({ proof: hex, root: bytes32, nullifier: bytes32, amount: uint }),
  into: z.object({ amount: uint, precommitment: uint, ciphertext: hex, relayer: address, fee: uint }),
});

const gloamCashOutSchema = z.object({
  into: z.object({ amount: uint, commitment: bytes32, relayer: address, fee: uint }),
  shieldProof: hex,
  ticket: z.string().max(16_384),
});

const issueText = (i?: z.core.$ZodIssue) => (i ? `${i.path.join(".") || "body"}: ${i.message}` : "invalid");

/**
 * Fixed-window limiter in memory. Keys are only compared, never logged or
 * stored past the window, so the relayer keeps no record of who called.
 */
function rateLimit(limit: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return async (c: Context, next: () => Promise<void>) => {
    const key = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > limit) return c.json({ error: "rate limited, try again in a minute" }, 429);
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    await next();
  };
}

export function createApp(
  relayer: Relayer,
  opts: { corsOrigin?: string; submitLimitPerMinute?: number; reads?: PublicReads } = {},
) {
  const app = new Hono();
  app.use("*", cors({ origin: opts.corsOrigin ?? "*" }));
  app.use("*", bodyLimit({ maxSize: 64 * 1024 }));
  app.use("*", rateLimit(120, 60_000));

  const submitLimit = rateLimit(opts.submitLimitPerMinute ?? 20, 60_000);

  app.get("/", (c) =>
    c.json({
      service: "QuietOdds relayer",
      relayer: relayer.address,
      routes: [
        "GET /health", "GET /fee-quote", "POST /spend", "POST /redeem", "POST /pp-fund", "POST /gloam-fund", "POST /gloam-cashout",
        "GET /pool-snapshot", "GET /gloam-snapshot", "POST /uniswap/:action",
      ],
      source: "https://github.com/AshiqAhamed17/quietodds/tree/main/relayer",
    }),
  );
  app.get("/health", async (c) => c.json(await relayer.health()));
  app.get("/fee-quote", async (c) => c.json(await relayer.quote()));

  app.post("/spend", submitLimit, async (c) => {
    const parsed = spendSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad request: ${issueText(parsed.error.issues[0])}` }, 400);
    return c.json(await relayer.spend(parsed.data));
  });

  app.post("/redeem", submitLimit, async (c) => {
    const parsed = redeemSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad request: ${issueText(parsed.error.issues[0])}` }, 400);
    return c.json(await relayer.redeem(parsed.data));
  });

  app.post("/pp-fund", submitLimit, async (c) => {
    const parsed = ppFundSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad request: ${issueText(parsed.error.issues[0])}` }, 400);
    return c.json(await relayer.ppFund(parsed.data));
  });

  app.post("/gloam-fund", submitLimit, async (c) => {
    const parsed = gloamFundSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad request: ${issueText(parsed.error.issues[0])}` }, 400);
    return c.json(await relayer.gloamFund(parsed.data));
  });

  app.post("/gloam-cashout", submitLimit, async (c) => {
    const parsed = gloamCashOutSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad request: ${issueText(parsed.error.issues[0])}` }, 400);
    return c.json(await relayer.gloamCashOut(parsed.data));
  });

  // --- public reads for the static app (see public.ts) ---
  const reads = opts.reads;
  const snapshot = (name: string, get: () => Promise<string>) => async (c: Context) => {
    if (!reads) return c.json({ error: "not enabled on this relayer" }, 503);
    try {
      return c.body(await get(), 200, { "content-type": "application/json", "cache-control": SNAPSHOT_CACHE });
    } catch (e) {
      console.error(`${name}:`, scrub(e));
      return c.json({ error: "snapshot unavailable" }, 503, { "cache-control": "no-store" });
    }
  };
  app.get("/pool-snapshot", snapshot("pool-snapshot", () => reads!.poolSnapshot()));
  app.get("/gloam-snapshot", async (c) => {
    if (reads && !reads.hasGloam) return c.json({ error: "no Gloam on this chain" }, 404);
    return snapshot("gloam-snapshot", () => reads!.gloamSnapshot())(c);
  });
  app.post("/uniswap/:action", submitLimit, async (c) => {
    const action = c.req.param("action") ?? "";
    if (!UNISWAP_ACTIONS.has(action)) return c.json({ error: "unknown action" }, 404);
    if (!reads) return c.json({ error: "not enabled on this relayer" }, 503);
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid JSON" }, 400);
    const res = await reads.uniswap(action, body as Record<string, unknown>);
    return c.body(res.text, res.status as 200, { "content-type": "application/json", "cache-control": "no-store" });
  });

  app.onError((e, c) => {
    if (e instanceof RelayError) return c.json({ error: e.message }, e.status);
    console.error("unhandled", e instanceof Error ? e.message : e);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
