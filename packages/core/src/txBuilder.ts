import { createHash } from "node:crypto";
import {
  base32EncodeNoPad,
  decodeAlgorandAddress,
  isValidAlgorandAddress,
} from "./address.js";
import { encodeCanonicalMsgpack, type MsgPackValue } from "./msgpack.js";
import { formatReferenceNote } from "./uri.js";

export interface AlgorandSuggestedParams {
  fee: bigint;
  firstValid: bigint;
  lastValid: bigint;
  genesisId?: string;
  genesisHashBase64: string;
}

export interface BuildUnsignedPaymentTxInput {
  sender: string;
  recipient: string;
  amount: bigint;
  assetId?: number;
  reference?: string;
  note?: string | Uint8Array;
  suggestedParams: AlgorandSuggestedParams;
  /** Optional rekeyed authorized signer address (validated and carried as metadata for wallets). */
  authAddr?: string;
  /** Optional 32-byte atomic group ID. */
  groupId?: Uint8Array;
}

export interface BuiltUnsignedAlgorandTx {
  txId: string;
  rawTxIdBytes: Uint8Array;
  txnObject: Record<string, MsgPackValue>;
  txnBytes: Uint8Array;
  txnBase64: string;
  assetId: number;
  amount: bigint;
  sender: string;
  recipient: string;
  authAddr?: string;
  groupIdBase64?: string;
}

function computeRawTxId(txnBytes: Uint8Array): Uint8Array {
  const prefix = Buffer.from("TX", "ascii");
  const digest = createHash("sha512-256")
    .update(prefix)
    .update(txnBytes)
    .digest();
  return new Uint8Array(digest);
}

export function buildUnsignedAlgorandPaymentTx(
  input: BuildUnsignedPaymentTxInput,
): BuiltUnsignedAlgorandTx {
  const senderPk = decodeAlgorandAddress(input.sender);
  const recipientPk = decodeAlgorandAddress(input.recipient);

  if (input.authAddr !== undefined && !isValidAlgorandAddress(input.authAddr)) {
    throw new Error("authAddr must be a valid 58-character Algorand address.");
  }
  if (input.amount < 0n) {
    throw new Error("Transaction amount cannot be negative.");
  }

  const assetId = input.assetId ?? 0;
  if (!Number.isInteger(assetId) || assetId < 0) {
    throw new Error("assetId must be a non-negative integer.");
  }

  const genesisHash = new Uint8Array(
    Buffer.from(input.suggestedParams.genesisHashBase64, "base64"),
  );
  if (genesisHash.length !== 32) {
    throw new Error("genesisHashBase64 must decode to exactly 32 bytes.");
  }

  const fee = input.suggestedParams.fee > 0n ? input.suggestedParams.fee : 1000n;
  const firstValid = input.suggestedParams.firstValid;
  const lastValid = input.suggestedParams.lastValid;
  if (firstValid <= 0n || lastValid < firstValid) {
    throw new Error("Invalid firstValid/lastValid round bounds.");
  }

  let noteBytes: Uint8Array | undefined;
  if (input.note instanceof Uint8Array) {
    noteBytes = input.note;
  } else if (typeof input.note === "string") {
    noteBytes = new Uint8Array(Buffer.from(input.note, "utf8"));
  } else if (input.reference !== undefined) {
    noteBytes = new Uint8Array(
      Buffer.from(formatReferenceNote(input.reference), "utf8"),
    );
  }
  if (noteBytes && noteBytes.length > 1024) {
    throw new Error("Algorand transaction note exceeds 1024-byte limit.");
  }

  const txnObject: Record<string, MsgPackValue> = {
    fee,
    fv: firstValid,
    gh: genesisHash,
    lv: lastValid,
    snd: senderPk,
  };

  if (input.suggestedParams.genesisId) {
    txnObject.gen = input.suggestedParams.genesisId;
  }
  if (noteBytes && noteBytes.length > 0) {
    txnObject.note = noteBytes;
  }
  if (input.groupId) {
    if (input.groupId.length !== 32) {
      throw new Error("groupId must be exactly 32 bytes.");
    }
    txnObject.grp = input.groupId;
  }

  if (assetId === 0) {
    txnObject.type = "pay";
    txnObject.rcv = recipientPk;
    if (input.amount > 0n) {
      txnObject.amt = input.amount;
    }
  } else {
    txnObject.type = "axfer";
    txnObject.xaid = BigInt(assetId);
    txnObject.arcv = recipientPk;
    if (input.amount > 0n) {
      txnObject.aamt = input.amount;
    }
  }

  const txnBytes = encodeCanonicalMsgpack(txnObject);
  const rawTxIdBytes = computeRawTxId(txnBytes);
  const txId = base32EncodeNoPad(rawTxIdBytes);

  return {
    txId,
    rawTxIdBytes,
    txnObject,
    txnBytes,
    txnBase64: Buffer.from(txnBytes).toString("base64"),
    assetId,
    amount: input.amount,
    sender: input.sender,
    recipient: input.recipient,
    ...(input.authAddr ? { authAddr: input.authAddr } : {}),
    ...(input.groupId
      ? { groupIdBase64: Buffer.from(input.groupId).toString("base64") }
      : {}),
  };
}

export interface AtomicGroupResult {
  groupId: Uint8Array;
  groupIdBase64: string;
  transactions: BuiltUnsignedAlgorandTx[];
}

/**
 * Assigns a deterministic Algorand atomic group ID (`SHA-512/256("TG" || msgpack({ txlist }))`)
 * across 2..16 unsigned transactions and recomputes each grouped transaction's canonical bytes & txId.
 */
export function assignAtomicGroupId(
  transactions: BuiltUnsignedAlgorandTx[],
): AtomicGroupResult {
  if (transactions.length < 2 || transactions.length > 16) {
    throw new Error("Algorand atomic group must contain between 2 and 16 transactions.");
  }

  const txlist = transactions.map((t) => {
    const clean = { ...t.txnObject };
    delete clean.grp;
    const rawBytes = encodeCanonicalMsgpack(clean);
    return computeRawTxId(rawBytes);
  });

  const groupMsgpack = encodeCanonicalMsgpack({ txlist });
  const groupId = new Uint8Array(
    createHash("sha512-256")
      .update(Buffer.from("TG", "ascii"))
      .update(groupMsgpack)
      .digest(),
  );
  const groupIdBase64 = Buffer.from(groupId).toString("base64");

  const groupedTxs = transactions.map((t) => {
    const updatedObj: Record<string, MsgPackValue> = {
      ...t.txnObject,
      grp: groupId,
    };
    const txnBytes = encodeCanonicalMsgpack(updatedObj);
    const rawTxIdBytes = computeRawTxId(txnBytes);
    const txId = base32EncodeNoPad(rawTxIdBytes);
    return {
      ...t,
      txnObject: updatedObj,
      txnBytes,
      txnBase64: Buffer.from(txnBytes).toString("base64"),
      rawTxIdBytes,
      txId,
      groupIdBase64,
    };
  });

  return {
    groupId,
    groupIdBase64,
    transactions: groupedTxs,
  };
}
