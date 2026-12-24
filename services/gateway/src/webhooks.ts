import { createHmac, timingSafeEqual } from "node:crypto";
import type { FetchLike } from "@frynetworks/algorand-pay-core";

export function signWebhookPayload(
  rawBody: string,
  timestampSeconds: string,
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
}

export interface VerifyWebhookSignatureOptions {
  nowSeconds?: number;
  maxSkewSeconds?: number;
}

export function verifyWebhookSignature(
  rawBody: string,
  timestampSeconds: string,
  signatureHex: string,
  secret: string,
  options?: VerifyWebhookSignatureOptions,
): boolean {
  if (
    typeof rawBody !== "string" ||
    typeof timestampSeconds !== "string" ||
    typeof signatureHex !== "string" ||
    typeof secret !== "string" ||
    !secret ||
    !/^\d+$/.test(timestampSeconds) ||
    !/^[0-9a-f]{64}$/i.test(signatureHex)
  ) {
    return false;
  }
  const parsedTs = Number(timestampSeconds);
  if (!Number.isSafeInteger(parsedTs) || parsedTs <= 0) {
    return false;
  }
  const maxSkewSeconds = options?.maxSkewSeconds ?? 300;
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - parsedTs) > maxSkewSeconds) {
    return false;
  }
  const expected = signWebhookPayload(rawBody, timestampSeconds, secret);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signatureHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface WebhookDispatchResult {
  delivered: boolean;
  httpStatus: number | null;
  error: string | null;
}

export async function dispatchSignedWebhook(
  params: {
    url: string;
    secret: string;
    payload: Record<string, unknown>;
    timestampSeconds: string;
    timeoutMs?: number;
  },
  fetchFn: FetchLike = fetch,
): Promise<WebhookDispatchResult> {
  const rawBody = JSON.stringify(params.payload);
  const signature = signWebhookPayload(
    rawBody,
    params.timestampSeconds,
    params.secret,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 8_000);
  try {
    const res = await fetchFn(params.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Algorand-Pay-Timestamp": params.timestampSeconds,
        "X-Algorand-Pay-Signature": signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      return { delivered: true, httpStatus: res.status, error: null };
    }
    return {
      delivered: false,
      httpStatus: res.status,
      error: `Webhook endpoint returned HTTP ${res.status}`,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      delivered: false,
      httpStatus: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
