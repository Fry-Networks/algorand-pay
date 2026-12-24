import { isValidAlgorandAddress } from "./address.js";
import {
  DEFAULT_NODELY_ALGOD_URL,
  DEFAULT_NODELY_INDEXER_URL,
  DEFAULT_PRIMARY_ALGOD_URL,
  DEFAULT_PRIMARY_INDEXER_URL,
} from "./constants.js";
import type { AlgorandSuggestedParams } from "./txBuilder.js";
import { formatReferenceNote, parseReferenceNote } from "./uri.js";

export type FetchLike = typeof fetch;

const ALGORAND_TXID_RE = /^[A-Z2-7]{52}$/;

export interface IndexerTransaction {
  id: string;
  "tx-type": string;
  sender?: string;
  "auth-addr"?: string;
  group?: string;
  "confirmed-round"?: number;
  "round-time"?: number;
  note?: string;
  "payment-transaction"?: {
    receiver?: string;
    amount?: number | string;
    "close-remainder-to"?: string;
  };
  "asset-transfer-transaction"?: {
    "asset-id"?: number;
    receiver?: string;
    amount?: number | string;
    "close-to"?: string;
  };
  "inner-txns"?: IndexerTransaction[];
}

export interface VerifyAlgorandPaymentInput {
  txId: string;
  expectedRecipient: string;
  expectedAssetId: number;
  expectedBaseUnits: bigint;
  expectedReference: string;
  minRoundTimeUnix?: number;
  expiresAtUnix?: number;
  allowRekeyed?: boolean;
  primaryIndexerUrl?: string;
  fallbackIndexerUrl?: string;
  claimedTxIds?: ReadonlySet<string>;
  timeoutMs?: number;
}

export type VerifyAlgorandPaymentErrorCode =
  | "INVALID_TXID"
  | "TXID_ALREADY_USED"
  | "TX_NOT_FOUND"
  | "TX_NOT_CONFIRMED"
  | "TX_EXPIRED"
  | "REKEYED_REJECTED"
  | "WRONG_ASSET"
  | "WRONG_RECIPIENT"
  | "REFERENCE_MISMATCH"
  | "INSUFFICIENT_PAYMENT"
  | "RPC_ERROR";

export type VerifyAlgorandPaymentResult =
  | {
      ok: true;
      txId: string;
      sender: string;
      authAddr?: string;
      groupId?: string;
      confirmedRound: number;
      roundTime?: number;
      receivedBaseUnits: bigint;
      assetId: number;
      reference: string;
      endpointUsed: string;
    }
  | {
      ok: false;
      code: VerifyAlgorandPaymentErrorCode;
      message: string;
    };

export interface FindPaymentsByReferenceInput {
  recipient: string;
  reference: string;
  assetId?: number;
  expectedBaseUnits?: bigint;
  minRound?: number;
  limit?: number;
  primaryIndexerUrl?: string;
  fallbackIndexerUrl?: string;
  timeoutMs?: number;
}

export type FindPaymentsByReferenceResult =
  | { ok: true; transactions: IndexerTransaction[]; endpointUsed: string }
  | { ok: false; code: "RPC_ERROR"; message: string };

export function isValidAlgorandTxId(txId: unknown): txId is string {
  return typeof txId === "string" && ALGORAND_TXID_RE.test(txId.trim());
}

function parseExactBaseUnits(raw: unknown): bigint | null {
  if (typeof raw === "bigint") {
    return raw >= 0n ? raw : null;
  }
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < 0 || !Number.isSafeInteger(raw)) {
      return null;
    }
    return BigInt(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    return BigInt(raw.trim());
  }
  return null;
}

async function fetchJsonWithFailover(
  urls: string[],
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<
  | { ok: true; status: number; data: unknown; url: string }
  | { ok: false; message: string }
> {
  const errors: string[] = [];
  let last404: { data: unknown; url: string } | null = null;
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 404) {
        // Do NOT short-circuit on primary 404 (e.g. algod node missing indexer route);
        // continue to fallback endpoints and return 404 only if all endpoints report 404.
        let data: unknown = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        last404 = { data, url };
        continue;
      }
      if (!res.ok) {
        errors.push(`HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      return { ok: true, status: res.status, data, url };
    } catch {
      clearTimeout(timer);
      errors.push("network_error");
    }
  }
  if (last404 !== null && errors.length === 0) {
    return { ok: true, status: 404, data: last404.data, url: last404.url };
  }
  return {
    ok: false,
    message: `Algorand endpoints unavailable (${errors.join(", ") || "no healthy endpoint"}).`,
  };
}

function collectCandidateTxns(root: IndexerTransaction): IndexerTransaction[] {
  const list: IndexerTransaction[] = [root];
  if (Array.isArray(root["inner-txns"])) {
    for (const inner of root["inner-txns"]) {
      list.push(...collectCandidateTxns(inner));
    }
  }
  return list;
}

function evaluateSingleTxn(
  tx: IndexerTransaction,
  rootTx: IndexerTransaction,
  input: VerifyAlgorandPaymentInput,
  endpointUsed: string,
): VerifyAlgorandPaymentResult {
  const confirmedRound = rootTx["confirmed-round"] ?? tx["confirmed-round"] ?? 0;
  if (!Number.isInteger(confirmedRound) || confirmedRound <= 0) {
    return {
      ok: false,
      code: "TX_NOT_CONFIRMED",
      message: "Algorand transaction is not yet confirmed in a finalized round.",
    };
  }

  const roundTime = rootTx["round-time"] ?? tx["round-time"];
  if (
    input.expiresAtUnix !== undefined &&
    (typeof roundTime !== "number" ||
      !Number.isInteger(roundTime) ||
      roundTime <= 0 ||
      roundTime > input.expiresAtUnix)
  ) {
    return {
      ok: false,
      code: "TX_EXPIRED",
      message:
        typeof roundTime === "number"
          ? `Transaction round-time (${roundTime}) exceeds payment expiry (${input.expiresAtUnix}).`
          : "Transaction is missing valid round-time required for expiry verification.",
    };
  }
  if (
    input.minRoundTimeUnix !== undefined &&
    (typeof roundTime !== "number" ||
      !Number.isInteger(roundTime) ||
      roundTime < input.minRoundTimeUnix)
  ) {
    return {
      ok: false,
      code: "TX_EXPIRED",
      message: "Transaction round-time precedes payment window start.",
    };
  }

  const authAddr = rootTx["auth-addr"] ?? tx["auth-addr"];
  if (authAddr && input.allowRekeyed === false) {
    return {
      ok: false,
      code: "REKEYED_REJECTED",
      message: "Rekeyed wallet transactions are rejected by merchant policy.",
    };
  }

  // Decode and strictly match reference note
  const noteB64 = tx.note ?? rootTx.note;
  if (typeof noteB64 !== "string" || noteB64.length === 0) {
    return {
      ok: false,
      code: "REFERENCE_MISMATCH",
      message: "Transaction is missing required algopay:<reference> note.",
    };
  }
  const decodedNote = Buffer.from(noteB64, "base64").toString("utf8");
  const parsedRef = parseReferenceNote(decodedNote);
  if (parsedRef !== input.expectedReference) {
    return {
      ok: false,
      code: "REFERENCE_MISMATCH",
      message: "Transaction note does not match expected Algorand Pay reference.",
    };
  }

  // Asset & type verification
  if (input.expectedAssetId === 0) {
    if (tx["tx-type"] !== "pay" || !tx["payment-transaction"]) {
      return {
        ok: false,
        code: "WRONG_ASSET",
        message: "Expected native ALGO payment (tx-type=pay).",
      };
    }
    const pay = tx["payment-transaction"];
    if (pay.receiver !== input.expectedRecipient) {
      return {
        ok: false,
        code: "WRONG_RECIPIENT",
        message: "Payment receiver does not match merchant Algorand address.",
      };
    }
    const received = parseExactBaseUnits(pay.amount);
    if (received === null || received < input.expectedBaseUnits) {
      return {
        ok: false,
        code: "INSUFFICIENT_PAYMENT",
        message: `Received ${received?.toString() ?? "invalid"} microAlgos; expected at least ${input.expectedBaseUnits.toString()}.`,
      };
    }
    return {
      ok: true,
      txId: rootTx.id || input.txId,
      sender: tx.sender || rootTx.sender || "",
      ...(authAddr ? { authAddr } : {}),
      ...(rootTx.group ? { groupId: rootTx.group } : {}),
      confirmedRound,
      ...(typeof roundTime === "number" ? { roundTime } : {}),
      receivedBaseUnits: received,
      assetId: 0,
      reference: input.expectedReference,
      endpointUsed,
    };
  }

  // ASA transfer verification
  if (tx["tx-type"] !== "axfer" || !tx["asset-transfer-transaction"]) {
    return {
      ok: false,
      code: "WRONG_ASSET",
      message: `Expected ASA ${input.expectedAssetId} transfer (tx-type=axfer).`,
    };
  }
  const axfer = tx["asset-transfer-transaction"];
  if (axfer["asset-id"] !== input.expectedAssetId) {
    return {
      ok: false,
      code: "WRONG_ASSET",
      message: `Transaction transferred ASA ${String(axfer["asset-id"])}, expected ASA ${input.expectedAssetId}.`,
    };
  }
  if (axfer.receiver !== input.expectedRecipient) {
    return {
      ok: false,
      code: "WRONG_RECIPIENT",
      message: "ASA transfer receiver does not match merchant Algorand address.",
    };
  }
  const received = parseExactBaseUnits(axfer.amount);
  if (received === null || received < input.expectedBaseUnits) {
    return {
      ok: false,
      code: "INSUFFICIENT_PAYMENT",
      message: `Received ${received?.toString() ?? "invalid"} base units; expected at least ${input.expectedBaseUnits.toString()}.`,
    };
  }

  return {
    ok: true,
    txId: rootTx.id || input.txId,
    sender: tx.sender || rootTx.sender || "",
    ...(authAddr ? { authAddr } : {}),
    ...(rootTx.group ? { groupId: rootTx.group } : {}),
    confirmedRound,
    ...(typeof roundTime === "number" ? { roundTime } : {}),
    receivedBaseUnits: received,
    assetId: input.expectedAssetId,
    reference: input.expectedReference,
    endpointUsed,
  };
}

export async function verifyAlgorandPayment(
  input: VerifyAlgorandPaymentInput,
  fetchFn: FetchLike = fetch,
): Promise<VerifyAlgorandPaymentResult> {
  const txId = input.txId.trim();
  if (!isValidAlgorandTxId(txId)) {
    return {
      ok: false,
      code: "INVALID_TXID",
      message: "Algorand transaction ID must be a 52-character base32 string.",
    };
  }
  if (!isValidAlgorandAddress(input.expectedRecipient)) {
    return {
      ok: false,
      code: "WRONG_RECIPIENT",
      message: "Configured merchant Algorand address is invalid.",
    };
  }
  if (input.claimedTxIds?.has(txId)) {
    return {
      ok: false,
      code: "TXID_ALREADY_USED",
      message: "This Algorand transaction ID has already been claimed.",
    };
  }

  const primaryBase = (
    input.primaryIndexerUrl || DEFAULT_PRIMARY_INDEXER_URL
  ).replace(/\/+$/, "");
  const fallbackBase = (
    input.fallbackIndexerUrl || DEFAULT_NODELY_INDEXER_URL
  ).replace(/\/+$/, "");
  const urls =
    primaryBase === fallbackBase
      ? [`${primaryBase}/v2/transactions/${encodeURIComponent(txId)}`]
      : [
          `${primaryBase}/v2/transactions/${encodeURIComponent(txId)}`,
          `${fallbackBase}/v2/transactions/${encodeURIComponent(txId)}`,
        ];

  const fetched = await fetchJsonWithFailover(
    urls,
    fetchFn,
    input.timeoutMs ?? 8_000,
  );
  if (!fetched.ok) {
    return {
      ok: false,
      code: "RPC_ERROR",
      message: fetched.message,
    };
  }
  if (fetched.status === 404) {
    return {
      ok: false,
      code: "TX_NOT_FOUND",
      message: "Algorand transaction not found on chain.",
    };
  }

  const rootTx = (fetched.data as { transaction?: IndexerTransaction })
    ?.transaction;
  if (!rootTx || typeof rootTx !== "object") {
    return {
      ok: false,
      code: "TX_NOT_FOUND",
      message: "Indexer response did not contain a valid transaction object.",
    };
  }

  const candidates = collectCandidateTxns(rootTx);
  let lastFailure: VerifyAlgorandPaymentResult | null = null;
  for (const candidate of candidates) {
    const evaluated = evaluateSingleTxn(candidate, rootTx, input, fetched.url);
    if (evaluated.ok) {
      return evaluated;
    }
    if (!lastFailure) {
      lastFailure = evaluated;
    }
  }

  return (
    lastFailure ?? {
      ok: false,
      code: "TX_NOT_FOUND",
      message: "No matching Algorand payment transaction found.",
    }
  );
}

export async function findAlgorandPaymentsByReference(
  input: FindPaymentsByReferenceInput,
  fetchFn: FetchLike = fetch,
): Promise<FindPaymentsByReferenceResult> {
  if (!isValidAlgorandAddress(input.recipient)) {
    return { ok: false, code: "RPC_ERROR", message: "Invalid recipient address." };
  }
  const notePrefixB64 = Buffer.from(
    formatReferenceNote(input.reference),
    "utf8",
  ).toString("base64");

  const params = new URLSearchParams({
    address: input.recipient,
    "address-role": "receiver",
    "note-prefix": notePrefixB64,
    limit: String(Math.min(Math.max(input.limit ?? 10, 1), 50)),
  });
  if (input.assetId !== undefined && input.assetId > 0) {
    params.set("asset-id", String(input.assetId));
    params.set("tx-type", "axfer");
  } else if (input.assetId === 0) {
    params.set("tx-type", "pay");
  }
  if (input.expectedBaseUnits !== undefined && input.expectedBaseUnits > 0n) {
    params.set(
      "currency-greater-than",
      (input.expectedBaseUnits - 1n).toString(),
    );
  }
  if (input.minRound !== undefined && input.minRound > 0) {
    params.set("min-round", String(input.minRound));
  }

  const primaryBase = (
    input.primaryIndexerUrl || DEFAULT_PRIMARY_INDEXER_URL
  ).replace(/\/+$/, "");
  const fallbackBase = (
    input.fallbackIndexerUrl || DEFAULT_NODELY_INDEXER_URL
  ).replace(/\/+$/, "");
  const queryPath = `/v2/transactions?${params.toString()}`;
  const urls =
    primaryBase === fallbackBase
      ? [`${primaryBase}${queryPath}`]
      : [`${primaryBase}${queryPath}`, `${fallbackBase}${queryPath}`];

  const fetched = await fetchJsonWithFailover(
    urls,
    fetchFn,
    input.timeoutMs ?? 8_000,
  );
  if (!fetched.ok) {
    return { ok: false, code: "RPC_ERROR", message: fetched.message };
  }
  const txs = (fetched.data as { transactions?: IndexerTransaction[] })
    ?.transactions;
  return {
    ok: true,
    transactions: Array.isArray(txs) ? txs : [],
    endpointUsed: fetched.url,
  };
}

export async function fetchAlgorandSuggestedParams(
  options: {
    primaryAlgodUrl?: string;
    fallbackAlgodUrl?: string;
    timeoutMs?: number;
  } = {},
  fetchFn: FetchLike = fetch,
): Promise<
  | { ok: true; params: AlgorandSuggestedParams; endpointUsed: string }
  | { ok: false; code: "RPC_ERROR"; message: string }
> {
  const primaryBase = (
    options.primaryAlgodUrl || DEFAULT_PRIMARY_ALGOD_URL
  ).replace(/\/+$/, "");
  const fallbackBase = (
    options.fallbackAlgodUrl || DEFAULT_NODELY_ALGOD_URL
  ).replace(/\/+$/, "");
  const urls =
    primaryBase === fallbackBase
      ? [`${primaryBase}/v2/transactions/params`]
      : [
          `${primaryBase}/v2/transactions/params`,
          `${fallbackBase}/v2/transactions/params`,
        ];

  const fetched = await fetchJsonWithFailover(
    urls,
    fetchFn,
    options.timeoutMs ?? 8_000,
  );
  if (!fetched.ok || fetched.status !== 200) {
    return {
      ok: false,
      code: "RPC_ERROR",
      message: fetched.ok
        ? `Algod params returned HTTP ${fetched.status}`
        : fetched.message,
    };
  }

  const raw = fetched.data as Record<string, unknown>;
  const lastRound = parseExactBaseUnits(raw["last-round"]);
  const minFee = parseExactBaseUnits(raw["min-fee"] ?? raw.fee ?? 1000);
  const genesisHash =
    typeof raw["genesis-hash"] === "string" ? raw["genesis-hash"] : "";
  const genesisId =
    typeof raw["genesis-id"] === "string" ? raw["genesis-id"] : undefined;

  if (lastRound === null || minFee === null || !genesisHash) {
    return {
      ok: false,
      code: "RPC_ERROR",
      message: "Algod /v2/transactions/params returned incomplete parameters.",
    };
  }

  return {
    ok: true,
    params: {
      fee: minFee > 1000n ? minFee : 1000n,
      firstValid: lastRound,
      lastValid: lastRound + 1000n,
      ...(genesisId ? { genesisId } : {}),
      genesisHashBase64: genesisHash,
    },
    endpointUsed: fetched.url,
  };
}
