import { randomBytes } from "node:crypto";
import { isValidAlgorandAddress } from "./address.js";
import {
  formatBaseUnitsToDecimal,
  parseDecimalToBaseUnits,
} from "./amounts.js";
import { ALGOPAY_NOTE_PREFIX, ASSET_BY_ID } from "./constants.js";

export type AlgorandPayScheme = "algorand" | "algorandpay";

const REFERENCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export interface BuildTransferUriInput {
  scheme?: AlgorandPayScheme;
  recipient: string;
  amount?: bigint;
  assetId?: number;
  decimals?: number;
  reference?: string;
  note?: string;
  label?: string;
  message?: string;
  memo?: string;
  expires?: number;
  group?: "allowed" | "required";
  rekeyed?: "allowed" | "reject";
}

export interface ParsedTransferUri {
  kind: "transfer";
  scheme: AlgorandPayScheme;
  recipient: string;
  amount?: bigint;
  amountDecimal?: string;
  assetId: number;
  reference?: string;
  note?: string;
  label?: string;
  message?: string;
  memo?: string;
  expires?: number;
  group?: "allowed" | "required";
  rekeyed?: "allowed" | "reject";
}

export interface ParsedTransactionRequestUri {
  kind: "transaction-request";
  scheme: AlgorandPayScheme;
  link: string;
}

export type ParsedAlgorandPayUri =
  | ParsedTransferUri
  | ParsedTransactionRequestUri;

export function generatePaymentReference(): string {
  return `ap_${randomBytes(16).toString("base64url")}`;
}

export function formatReferenceNote(reference: string): string {
  if (!REFERENCE_RE.test(reference)) {
    throw new Error(
      "reference must match /^[A-Za-z0-9_-]{8,64}$/ with no control characters.",
    );
  }
  return `${ALGOPAY_NOTE_PREFIX}${reference}`;
}

export function parseReferenceNote(note: string): string | null {
  if (typeof note !== "string" || !note.startsWith(ALGOPAY_NOTE_PREFIX)) {
    return null;
  }
  const rest = note.slice(ALGOPAY_NOTE_PREFIX.length);
  const pipeIdx = rest.indexOf("|");
  const candidate = pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest;
  return REFERENCE_RE.test(candidate) ? candidate : null;
}

function assertNoControlChars(value: string, field: string, maxLen: number): void {
  if (CONTROL_CHAR_RE.test(value)) {
    throw new Error(`${field} must not contain control characters.`);
  }
  if (value.length > maxLen) {
    throw new Error(`${field} exceeds max length of ${maxLen}.`);
  }
}

export function buildAlgorandPayUri(input: BuildTransferUriInput): string {
  const scheme: AlgorandPayScheme = input.scheme ?? "algorand";
  if (scheme !== "algorand" && scheme !== "algorandpay") {
    throw new Error(`Unsupported URI scheme: ${String(scheme)}`);
  }
  if (!isValidAlgorandAddress(input.recipient)) {
    throw new Error("recipient must be a valid 58-character Algorand address.");
  }

  const params = new URLSearchParams();
  const assetId = input.assetId ?? 0;
  if (!Number.isInteger(assetId) || assetId < 0) {
    throw new Error("assetId must be a non-negative integer.");
  }

  const knownAsset = ASSET_BY_ID.get(assetId);
  const decimals = input.decimals ?? knownAsset?.decimals ?? 6;

  if (input.amount !== undefined) {
    if (input.amount < 0n) {
      throw new Error("amount cannot be negative.");
    }
    params.set("amount", input.amount.toString());
    params.set("amountDecimal", formatBaseUnitsToDecimal(input.amount, decimals));
  }

  if (assetId > 0) {
    params.set("asset", String(assetId));
  }

  if (input.reference !== undefined) {
    const canonicalNote = formatReferenceNote(input.reference);
    if (input.note !== undefined) {
      assertNoControlChars(input.note, "note", 512);
      if (parseReferenceNote(input.note) !== input.reference) {
        throw new Error(
          "note must start with canonical algopay:<reference> matching reference.",
        );
      }
      params.set("note", input.note);
    } else {
      params.set("note", canonicalNote);
    }
    params.set("reference", input.reference);
  } else if (input.note !== undefined) {
    assertNoControlChars(input.note, "note", 512);
    params.set("note", input.note);
  }

  if (input.label !== undefined) {
    assertNoControlChars(input.label, "label", 128);
    params.set("label", input.label);
  }
  if (input.message !== undefined) {
    assertNoControlChars(input.message, "message", 256);
    params.set("message", input.message);
  }
  if (input.memo !== undefined) {
    assertNoControlChars(input.memo, "memo", 128);
    params.set("memo", input.memo);
  }
  if (input.expires !== undefined) {
    if (!Number.isInteger(input.expires) || input.expires <= 0) {
      throw new Error("expires must be a positive Unix epoch timestamp in seconds.");
    }
    params.set("expires", String(input.expires));
  }
  if (input.group !== undefined) {
    params.set("group", input.group);
  }
  if (input.rekeyed !== undefined) {
    params.set("rekeyed", input.rekeyed);
  }

  const qs = params.toString();
  return qs ? `${scheme}:${input.recipient}?${qs}` : `${scheme}:${input.recipient}`;
}

export function buildAlgorandPayTransactionRequestUri(
  httpsUrl: string,
  scheme: AlgorandPayScheme = "algorandpay",
): string {
  const validated = validateInteractiveUrl(httpsUrl);
  return `${scheme}:${encodeURIComponent(validated)}`;
}

function validateInteractiveUrl(rawUrl: string): string {
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    throw new Error("Interactive URL must not contain control characters.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Interactive transaction request URL is malformed.");
  }
  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
    throw new Error(
      "Interactive transaction request URL must use https:// (or http:// on localhost).",
    );
  }
  return parsed.toString();
}

export function parseAlgorandPayUri(rawUri: string): ParsedAlgorandPayUri {
  if (typeof rawUri !== "string" || rawUri.trim().length === 0) {
    throw new Error("Algorand Pay URI must be a non-empty string.");
  }
  if (CONTROL_CHAR_RE.test(rawUri)) {
    throw new Error("Algorand Pay URI contains forbidden control characters.");
  }

  const colonIdx = rawUri.indexOf(":");
  if (colonIdx <= 0) {
    throw new Error("Algorand Pay URI missing scheme.");
  }
  const schemeRaw = rawUri.slice(0, colonIdx).toLowerCase();
  if (schemeRaw !== "algorand" && schemeRaw !== "algorandpay") {
    throw new Error(`Unsupported Algorand Pay scheme "${schemeRaw}".`);
  }
  const scheme = schemeRaw as AlgorandPayScheme;

  let body = rawUri.slice(colonIdx + 1);
  if (body.startsWith("//")) {
    body = body.slice(2);
  }

  // Interactive transaction request check (percent-encoded or plain https/http)
  let maybeDecoded = body;
  try {
    maybeDecoded = decodeURIComponent(body);
  } catch {
    throw new Error("Malformed percent-encoding in Algorand Pay URI.");
  }
  if (/^https?:\/\//i.test(body) || /^https?:\/\//i.test(maybeDecoded)) {
    const link = validateInteractiveUrl(
      /^https?:\/\//i.test(body) ? body : maybeDecoded,
    );
    return {
      kind: "transaction-request",
      scheme,
      link,
    };
  }

  const qIdx = body.indexOf("?");
  const recipient = qIdx >= 0 ? body.slice(0, qIdx) : body;
  const queryStr = qIdx >= 0 ? body.slice(qIdx + 1) : "";

  if (!isValidAlgorandAddress(recipient)) {
    throw new Error("Invalid Algorand recipient address in URI.");
  }

  const params = new URLSearchParams(queryStr);

  let assetId = 0;
  const rawAsset = params.get("asset");
  if (rawAsset !== null && rawAsset !== "") {
    if (!/^\d+$/.test(rawAsset)) {
      throw new Error("asset parameter must be a non-negative integer.");
    }
    assetId = Number(rawAsset);
    if (!Number.isSafeInteger(assetId) || assetId < 0) {
      throw new Error("asset parameter out of safe integer range.");
    }
  }

  const decimals = ASSET_BY_ID.get(assetId)?.decimals ?? 6;
  let amount: bigint | undefined;
  let amountDecimal: string | undefined;

  const rawAmount = params.get("amount");
  const rawAmountDecimal = params.get("amountDecimal");
  if (rawAmount !== null && rawAmount !== "") {
    if (!/^\d+$/.test(rawAmount)) {
      throw new Error(
        "amount parameter must be a non-negative integer in base units.",
      );
    }
    amount = BigInt(rawAmount);
  }

  if (rawAmountDecimal !== null && rawAmountDecimal !== "") {
    const parsedFromDec = parseDecimalToBaseUnits(rawAmountDecimal, decimals);
    if (amount !== undefined && amount !== parsedFromDec) {
      throw new Error(
        `amount (${amount.toString()}) does not match amountDecimal (${rawAmountDecimal}).`,
      );
    }
    amount = amount ?? parsedFromDec;
    amountDecimal = formatBaseUnitsToDecimal(amount, decimals);
  } else if (amount !== undefined) {
    amountDecimal = formatBaseUnitsToDecimal(amount, decimals);
  }

  const reference = params.get("reference") ?? undefined;
  if (reference !== undefined && !REFERENCE_RE.test(reference)) {
    throw new Error("Invalid reference parameter.");
  }

  const note = params.get("note") ?? undefined;
  if (note !== undefined) {
    assertNoControlChars(note, "note", 512);
    if (reference !== undefined) {
      const parsedRef = parseReferenceNote(note);
      if (parsedRef !== reference) {
        throw new Error(
          "note parameter does not match canonical algopay:<reference> tag.",
        );
      }
    }
  }

  const label = params.get("label") ?? undefined;
  if (label !== undefined) assertNoControlChars(label, "label", 128);

  const message = params.get("message") ?? undefined;
  if (message !== undefined) assertNoControlChars(message, "message", 256);

  const memo = params.get("memo") ?? undefined;
  if (memo !== undefined) assertNoControlChars(memo, "memo", 128);

  let expires: number | undefined;
  const rawExpires = params.get("expires");
  if (rawExpires !== null && rawExpires !== "") {
    if (!/^\d+$/.test(rawExpires)) {
      throw new Error("expires must be a positive Unix epoch integer.");
    }
    expires = Number(rawExpires);
    if (!Number.isSafeInteger(expires) || expires <= 0) {
      throw new Error("expires out of range.");
    }
  }

  const rawGroup = params.get("group");
  let group: "allowed" | "required" | undefined;
  if (rawGroup !== null) {
    if (rawGroup !== "allowed" && rawGroup !== "required") {
      throw new Error('group must be "allowed" or "required".');
    }
    group = rawGroup;
  }

  const rawRekeyed = params.get("rekeyed");
  let rekeyed: "allowed" | "reject" | undefined;
  if (rawRekeyed !== null) {
    if (rawRekeyed !== "allowed" && rawRekeyed !== "reject") {
      throw new Error('rekeyed must be "allowed" or "reject".');
    }
    rekeyed = rawRekeyed;
  }

  return {
    kind: "transfer",
    scheme,
    recipient,
    ...(amount !== undefined ? { amount, amountDecimal } : {}),
    assetId,
    ...(reference !== undefined ? { reference } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(expires !== undefined ? { expires } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(rekeyed !== undefined ? { rekeyed } : {}),
  };
}
