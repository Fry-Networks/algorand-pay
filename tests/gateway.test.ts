import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALGORAND_ASSETS,
  encodeAlgorandAddress,
  formatReferenceNote,
} from "../packages/core/src/index.js";
import {
  createGatewayApp,
  loadGatewayConfig,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../services/gateway/src/index.js";

const MERCHANT_ADDR = encodeAlgorandAddress(new Uint8Array(32).fill(0x77));
const BUYER_ADDR = encodeAlgorandAddress(new Uint8Array(32).fill(0x88));

describe("@frynetworks/algorand-pay-gateway — Quote Lock, SSE, Interactive Tx, HMAC Webhooks, Replay Guard", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it("signs and verifies HMAC-SHA256 webhooks with constant-time check and rejects tampered payloads", () => {
    const secret = "whsec_algorand_pay_test_secret_123";
    const payload = JSON.stringify({ event: "session.confirmed", sessionId: "s-1" });
    const ts = "1800000000";
    const sig = signWebhookPayload(payload, ts, secret);

    expect(
      verifyWebhookSignature(payload, ts, sig, secret, { nowSeconds: 1800000000 }),
    ).toBe(true);
    expect(
      verifyWebhookSignature(payload, ts, sig, secret, { nowSeconds: 1800000300 }),
    ).toBe(true);
    // Reject stale / future timestamp outside +-300s window
    expect(
      verifyWebhookSignature(payload, ts, sig, secret, { nowSeconds: 1800000301 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload, ts, sig, secret, { nowSeconds: 1799999699 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload + " ", ts, sig, secret, { nowSeconds: 1800000000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload, "1800000001", sig, secret, { nowSeconds: 1800000000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload, ts, sig, "wrong_secret", { nowSeconds: 1800000000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(payload, ts, "not-hex", secret, { nowSeconds: 1800000000 }),
    ).toBe(false);
  });

  it("runs full gateway lifecycle: auth, exact amountUsd, quote lock, interactive tx, SSE confirmation & caps, HMAC webhook, and replay rejection", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "algopay-gw-"));
    const dbPath = join(tempDir, "gateway.db");
    let nowMs = 1_800_000_000_000;
    const apiKey = "gw_live_merchant_api_key_secret_001";

    const webhookDeliveries: Array<{
      body: string;
      signature: string;
      timestamp: string;
    }> = [];

    const validTxId = "H".repeat(52);
    let sessionRef = "";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://merchant.example.com/webhooks/algopay") {
        const headers = new Headers(init?.headers);
        webhookDeliveries.push({
          body: String(init?.body ?? ""),
          signature: headers.get("x-algorand-pay-signature") ?? "",
          timestamp: headers.get("x-algorand-pay-timestamp") ?? "",
        });
        return new Response("ok", { status: 200 });
      }
      if (url.includes("/v2/transactions/params")) {
        return new Response(
          JSON.stringify({
            "min-fee": 1000,
            fee: 1000,
            "last-round": 45_000_000,
            "genesis-id": "mainnet-v1.0",
            "genesis-hash": Buffer.alloc(32, 0xbb).toString("base64"),
          }),
          { status: 200 },
        );
      }
      if (url.includes(`/v2/transactions/${validTxId}`)) {
        return new Response(
          JSON.stringify({
            transaction: {
              id: validTxId,
              "tx-type": "axfer",
              sender: BUYER_ADDR,
              "confirmed-round": 45_000_010,
              "round-time": Math.floor(nowMs / 1000),
              note: Buffer.from(formatReferenceNote(sessionRef), "utf8").toString("base64"),
              "asset-transfer-transaction": {
                "asset-id": ALGORAND_ASSETS.USDC.assetId,
                receiver: MERCHANT_ADDR,
                amount: 250_000_000,
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const config = loadGatewayConfig({
      PORT: "0",
      MERCHANT_WALLET: MERCHANT_ADDR,
      GATEWAY_API_KEY: apiKey,
      SQLITE_PATH: dbPath,
      WEBHOOK_URL: "https://merchant.example.com/webhooks/algopay",
      WEBHOOK_SECRET: "whsec_live_test_999",
      QUOTE_TTL_SECONDS: "600",
      RATE_ALGO_USD_MICRO: "250000",
      MAX_SSE_CONNECTIONS_PER_IP: "2",
    });

    const ctx = createGatewayApp({
      config,
      fetchFn: mockFetch,
      now: () => nowMs,
    });

    const server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      ctx.ledger.close();
      rmSync(tempDir, { recursive: true, force: true });
    });

    // 1. Health hides internal indexer URLs; assets list only enabled assets (USDC + explicitly opted-in ALGO)
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain("primaryIndexerUrl");
    expect(healthText).not.toContain("ATLAS00");

    const assetsRes = await fetch(`${baseUrl}/v1/assets`);
    expect(assetsRes.status).toBe(200);
    const assetsJson = (await assetsRes.json()) as { assets: Array<{ symbol: string }> };
    expect(assetsJson.assets.map((a) => a.symbol)).toEqual(["USDC", "ALGO"]);

    // 1b. Unauthenticated / invalid API key POST /v1/sessions rejected with 401
    const unauthRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountUsd: "250.00", asset: "USDC" }),
    });
    expect(unauthRes.status).toBe(401);

    const wrongKeyRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong_key_xyz",
      },
      body: JSON.stringify({ amountUsd: "250.00", asset: "USDC" }),
    });
    expect(wrongKeyRes.status).toBe(401);

    // 1c. Malformed JSON returns JSON-only 400 (never HTML)
    const badJsonRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: "{bad json",
    });
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.headers.get("content-type")).toContain("application/json");

    // 1d. Volatile asset without explicit rate (FRY) is rejected with 400
    const disabledAssetRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ amountUsd: "250.00", asset: "FRY" }),
    });
    expect(disabledAssetRes.status).toBe(400);

    // 2. Create session with quote lock (USDC $250.00) -> exact amountUsd === "250.00" (C1 fix)
    const createRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        Host: "localhost.attacker.com",
      },
      body: JSON.stringify({
        amountUsd: "250.00",
        asset: "USDC",
        merchantOrderId: "order-gw-1",
        label: "Fry Store",
        message: "BYOD-LICENSE x1",
      }),
    });
    expect(createRes.status).toBe(201);
    const s1 = (await createRes.json()) as {
      sessionId: string;
      amountUsd: string;
      reference: string;
      expectedBaseUnits: string;
      assetId: number;
      algorandPayUrl: string;
      txRequestUrl: string;
      qrSvg: string;
      qrDataUrl: string;
    };
    sessionRef = s1.reference;
    expect(s1.amountUsd).toBe("250.00");
    expect(decodeURIComponent(s1.txRequestUrl)).not.toContain("localhost.attacker.com");
    expect(s1.assetId).toBe(31566704);
    expect(s1.expectedBaseUnits).toBe("250000000");
    expect(s1.algorandPayUrl).toContain(MERCHANT_ADDR);
    expect(s1.qrSvg).toContain("<svg");

    // 3. Interactive tx-request GET & POST
    const txMetaRes = await fetch(`${baseUrl}/v1/tx/${s1.sessionId}`);
    expect(txMetaRes.status).toBe(200);
    const txPostRes = await fetch(`${baseUrl}/v1/tx/${s1.sessionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: BUYER_ADDR }),
    });
    expect(txPostRes.status).toBe(200);
    const txPostJson = (await txPostRes.json()) as { transaction: string };
    expect(txPostJson.transaction.length).toBeGreaterThan(40);

    // 4. Open SSE stream and enforce per-IP cap (max 2)
    const sseController = new AbortController();
    const sseController2 = new AbortController();
    const sseRes = await fetch(`${baseUrl}/v1/sessions/${s1.sessionId}/events`, {
      signal: sseController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseRes2 = await fetch(`${baseUrl}/v1/sessions/${s1.sessionId}/events`, {
      signal: sseController2.signal,
    });
    expect(sseRes2.status).toBe(200);
    const sseRes3 = await fetch(`${baseUrl}/v1/sessions/${s1.sessionId}/events`);
    expect(sseRes3.status).toBe(429);
    sseController2.abort();

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    expect(decoder.decode(firstChunk.value)).toContain("PENDING_PAYMENT");

    // 5. Verify payment on-chain -> settles atomically + emits SSE + dispatches signed webhook
    const verifyRes = await fetch(`${baseUrl}/v1/sessions/${s1.sessionId}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txId: validTxId }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as { ok: boolean; status: string; txId: string };
    expect(verifyJson.ok).toBe(true);
    expect(verifyJson.status).toBe("CONFIRMED");
    expect(verifyJson.txId).toBe(validTxId);

    const confirmedChunk = await reader.read();
    expect(decoder.decode(confirmedChunk.value)).toContain("CONFIRMED");
    sseController.abort();

    // Verify signed webhook delivery
    expect(webhookDeliveries).toHaveLength(1);
    const wh = webhookDeliveries[0]!;
    expect(
      verifyWebhookSignature(wh.body, wh.timestamp, wh.signature, "whsec_live_test_999", {
        nowSeconds: Math.floor(nowMs / 1000),
      }),
    ).toBe(true);
    expect(JSON.parse(wh.body).event).toBe("session.confirmed");

    // 6. Idempotent re-verify on same session returns 200 without duplicate webhook
    const reverifyRes = await fetch(`${baseUrl}/v1/sessions/${s1.sessionId}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txId: validTxId }),
    });
    expect(reverifyRes.status).toBe(200);
    expect(webhookDeliveries).toHaveLength(1);

    // 7. Replay protection: create a 2nd session and attempt to reuse validTxId -> 409 TXID_ALREADY_USED
    const s2Res = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify({
        amountUsd: "250.00",
        asset: "USDC",
        merchantOrderId: "order-gw-2",
      }),
    });
    const s2 = (await s2Res.json()) as { sessionId: string; reference: string };
    sessionRef = s2.reference;
    const replayRes = await fetch(`${baseUrl}/v1/sessions/${s2.sessionId}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txId: validTxId }),
    });
    expect(replayRes.status).toBe(409);
    const replayJson = (await replayRes.json()) as { code: string };
    expect(replayJson.code).toBe("TXID_ALREADY_USED");

    // 8. Expiry guard: advance clock past TTL -> 410 SESSION_EXPIRED
    const s3Res = await fetch(`${baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        amountUsd: "10.00",
        asset: "ALGO",
      }),
    });
    expect(s3Res.status).toBe(201);
    const s3 = (await s3Res.json()) as { sessionId: string; amountUsd: string };
    expect(s3.amountUsd).toBe("10.00");
    nowMs += 601_000;
    const expRes = await fetch(`${baseUrl}/v1/sessions/${s3.sessionId}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txId: "Z".repeat(52) }),
    });
    expect(expRes.status).toBe(410);
  });
});
