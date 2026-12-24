import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ALGORAND_ASSETS,
  DEFAULT_PRIMARY_INDEXER_URL,
  DEFAULT_NODELY_INDEXER_URL,
  assignAtomicGroupId,
  buildAlgorandPayTransactionRequestUri,
  buildAlgorandPayUri,
  buildUnsignedAlgorandPaymentTx,
  encodeAlgorandAddress,
  decodeAlgorandAddress,
  formatBaseUnitsToDecimal,
  formatReferenceNote,
  generateAlgorandPayQr,
  generatePaymentReference,
  isValidAlgorandAddress,
  parseAlgorandPayUri,
  parseDecimalToBaseUnits,
  parseReferenceNote,
  usdMicroToAssetBaseUnits,
  verifyAlgorandPayment,
  findAlgorandPaymentsByReference,
  type FetchLike,
} from "../packages/core/src/index.js";

function makeValidAddress(seedByte: number): string {
  const pk = new Uint8Array(32).fill(seedByte);
  return encodeAlgorandAddress(pk);
}

const MERCHANT_ADDR = makeValidAddress(0x11);
const BUYER_ADDR = makeValidAddress(0x22);
const REKEY_AUTH_ADDR = makeValidAddress(0x33);
const ATTACKER_ADDR = makeValidAddress(0x44);

describe("@frynetworks/algorand-pay-core — BigInt Math, Addresses, URIs, QR, TxBuilder, Watcher", () => {
  it("validates well-known Fry & ecosystem ASA constants and default ATLAS00 + Nodely URLs", () => {
    expect(ALGORAND_ASSETS.ALGO.assetId).toBe(0);
    expect(ALGORAND_ASSETS.FRY.assetId).toBe(2485314946);
    expect(ALGORAND_ASSETS.FRY3.assetId).toBe(3612979527);
    expect(ALGORAND_ASSETS.FVPN.assetId).toBe(2485198745);
    expect(ALGORAND_ASSETS.USDC.assetId).toBe(31566704);
    expect(DEFAULT_PRIMARY_INDEXER_URL).toContain("ATLAS00:8190");
    expect(DEFAULT_NODELY_INDEXER_URL).toMatch(/^https:\/\//);
  });

  it("performs exact BigInt decimal <-> base-unit arithmetic with zero float rounding errors", () => {
    expect(parseDecimalToBaseUnits("0.1", 6)).toBe(100_000n);
    expect(parseDecimalToBaseUnits("0.2", 6)).toBe(200_000n);
    expect(
      parseDecimalToBaseUnits("0.1", 6) + parseDecimalToBaseUnits("0.2", 6),
    ).toBe(300_000n);
    expect(formatBaseUnitsToDecimal(300_000n, 6)).toBe("0.300000");

    // Beyond Number.MAX_SAFE_INTEGER (9_007_199_254_740_991)
    const huge = "99999999999999.123456";
    const hugeBase = parseDecimalToBaseUnits(huge, 6);
    expect(hugeBase).toBe(99999999999999123456n);
    expect(formatBaseUnitsToDecimal(hugeBase, 6)).toBe(huge);

    // USD micro conversion (e.g. $250.00 = 250_000_000 microUSD at $0.25/ALGO = 250_000 microUSD/ALGO => 1000 ALGO)
    const algoUnits = usdMicroToAssetBaseUnits({
      usdMicro: 250_000_000n,
      assetPriceUsdMicro: 250_000n,
      assetDecimals: 6,
    });
    expect(algoUnits).toBe(1_000_000_000n);

    // Reject malformed/negative/precision-overflow inputs
    expect(() => parseDecimalToBaseUnits("-1.00", 6)).toThrow();
    expect(() => parseDecimalToBaseUnits("1.1234567", 6)).toThrow();
    expect(() => parseDecimalToBaseUnits("1e6", 6)).toThrow();
    expect(() => parseDecimalToBaseUnits("NaN", 6)).toThrow();
  });

  it("validates 58-char Algorand addresses and rejects tampered checksums, zero address, and lowercase", () => {
    expect(isValidAlgorandAddress(MERCHANT_ADDR)).toBe(true);
    expect(decodeAlgorandAddress(MERCHANT_ADDR).length).toBe(32);

    // Tamper last char
    const tampered =
      MERCHANT_ADDR.slice(0, 57) + (MERCHANT_ADDR[57] === "A" ? "B" : "A");
    expect(isValidAlgorandAddress(tampered)).toBe(false);

    // Lowercase rejected
    expect(isValidAlgorandAddress(MERCHANT_ADDR.toLowerCase())).toBe(false);

    // All-zero public key rejected
    const zeroAddr = encodeAlgorandAddress(new Uint8Array(32));
    expect(isValidAlgorandAddress(zeroAddr)).toBe(false);
  });

  it("encodes, parses, validates, and fuzz-rejects algorand: and algorandpay: URIs", () => {
    const ref = generatePaymentReference();
    const note = formatReferenceNote(ref);
    expect(note).toBe(`algopay:${ref}`);
    expect(parseReferenceNote(note)).toBe(ref);

    const uri = buildAlgorandPayUri({
      scheme: "algorandpay",
      recipient: MERCHANT_ADDR,
      amount: 250_000_000n,
      assetId: ALGORAND_ASSETS.USDC.assetId,
      decimals: 6,
      reference: ref,
      label: "Fry Networks Store",
      message: "BYOD-LICENSE x1",
      memo: "ord-123",
      expires: 1893456000,
    });

    expect(uri.startsWith(`algorandpay:${MERCHANT_ADDR}?`)).toBe(true);
    const parsed = parseAlgorandPayUri(uri);
    expect(parsed.kind).toBe("transfer");
    if (parsed.kind !== "transfer") throw new Error("expected transfer");
    expect(parsed.recipient).toBe(MERCHANT_ADDR);
    expect(parsed.amount).toBe(250_000_000n);
    expect(parsed.amountDecimal).toBe("250.000000");
    expect(parsed.assetId).toBe(31566704);
    expect(parsed.reference).toBe(ref);
    expect(parsed.note).toBe(`algopay:${ref}`);
    expect(parsed.label).toBe("Fry Networks Store");
    expect(parsed.message).toBe("BYOD-LICENSE x1");
    expect(parsed.memo).toBe("ord-123");
    expect(parsed.expires).toBe(1893456000);

    // Interactive transaction request URI
    const txReqUri = buildAlgorandPayTransactionRequestUri(
      "https://pay.frynetworks.com/v1/tx/session-1",
    );
    const parsedTxReq = parseAlgorandPayUri(txReqUri);
    expect(parsedTxReq.kind).toBe("transaction-request");
    if (parsedTxReq.kind !== "transaction-request") {
      throw new Error("expected tx-request");
    }
    expect(parsedTxReq.link).toBe("https://pay.frynetworks.com/v1/tx/session-1");

    // Fuzz invalid URIs
    const invalidUris = [
      "",
      "solana:abc",
      `algorand:${MERCHANT_ADDR}?amount=-5`,
      `algorand:${MERCHANT_ADDR}?amount=1.25`,
      `algorand:${MERCHANT_ADDR}?amount=1000000&amountDecimal=2.00`,
      `algorand:${MERCHANT_ADDR}?asset=-1`,
      `algorand:INVALID_ADDRESS?amount=100`,
      `algorand:${MERCHANT_ADDR}?reference=bad\r\nheader`,
      "algorandpay:javascript:alert(1)",
      "algorandpay:http://evil.example.com/tx",
    ];
    for (const bad of invalidUris) {
      expect(() => parseAlgorandPayUri(bad), `should reject: ${bad}`).toThrow();
    }
  });

  it("generates QR SVG and PNG data URL", async () => {
    const uri = buildAlgorandPayUri({
      recipient: MERCHANT_ADDR,
      amount: 1_000_000n,
      assetId: ALGORAND_ASSETS.FRY.assetId,
      reference: "ref_qr_test_1234",
    });
    const qr = await generateAlgorandPayQr(uri);
    expect(qr.qrSvg).toContain("<svg");
    expect(qr.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("builds unsigned ALGO pay, ASA axfer, atomic group, and rekeyed transactions in canonical msgpack", () => {
    const params = {
      fee: 1000n,
      firstValid: 45_000_000n,
      lastValid: 45_001_000n,
      genesisId: "mainnet-v1.0",
      genesisHashBase64: Buffer.alloc(32, 0xaa).toString("base64"),
    };

    const payTx = buildUnsignedAlgorandPaymentTx({
      sender: BUYER_ADDR,
      recipient: MERCHANT_ADDR,
      amount: 5_000_000n,
      assetId: 0,
      reference: "ref_pay_0001",
      suggestedParams: params,
      authAddr: REKEY_AUTH_ADDR,
    });
    expect(payTx.txnBytes.length).toBeGreaterThan(50);
    expect(payTx.txnBase64.length).toBeGreaterThan(50);
    expect(payTx.txId).toMatch(/^[A-Z2-7]{52}$/);
    expect(payTx.authAddr).toBe(REKEY_AUTH_ADDR);

    const asaTx = buildUnsignedAlgorandPaymentTx({
      sender: BUYER_ADDR,
      recipient: MERCHANT_ADDR,
      amount: 250_000_000n,
      assetId: ALGORAND_ASSETS.USDC.assetId,
      reference: "ref_asa_0002",
      suggestedParams: params,
    });
    expect(asaTx.assetId).toBe(31566704);

    // Atomic group assignment computes deterministic SHA-512/256("TG" + txids)
    const grouped = assignAtomicGroupId([payTx, asaTx]);
    expect(grouped.groupId.length).toBe(32);
    expect(grouped.transactions).toHaveLength(2);
    expect(grouped.transactions[0]!.groupIdBase64).toBe(grouped.groupIdBase64);
    expect(grouped.transactions[1]!.groupIdBase64).toBe(grouped.groupIdBase64);
    expect(grouped.transactions[0]!.txId).not.toBe(payTx.txId);
  });

  it("verifies confirmed ASA/ALGO/group/rekeyed txs, rejects forged/short/wrong-asset/expired/replayed txs, and fails over to Nodely", async () => {
    const ref = "ref_verify_abc12345";
    const noteB64 = Buffer.from(formatReferenceNote(ref), "utf8").toString("base64");
    const validTxId = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    const makeIndexerResponse = (tx: Record<string, unknown>) =>
      new Response(JSON.stringify({ transaction: tx }), { status: 200 });

    // 1. Valid confirmed USDC ASA payment from a rekeyed wallet
    const validUsdcTx = {
      id: validTxId,
      "tx-type": "axfer",
      sender: BUYER_ADDR,
      "auth-addr": REKEY_AUTH_ADDR,
      "confirmed-round": 45_123_456,
      "round-time": 1_800_000_000,
      note: noteB64,
      "asset-transfer-transaction": {
        "asset-id": ALGORAND_ASSETS.USDC.assetId,
        receiver: MERCHANT_ADDR,
        amount: 250_000_000,
      },
    };

    // Primary fails with 503 -> automatic failover to Nodely succeeds!
    const calledUrls: string[] = [];
    const failoverFetch: FetchLike = async (url) => {
      calledUrls.push(String(url));
      if (String(url).includes("ATLAS00:8190")) {
        return new Response("upstream down", { status: 503 });
      }
      return makeIndexerResponse(validUsdcTx);
    };

    const claimed = new Set<string>();
    const okRes = await verifyAlgorandPayment(
      {
        txId: validTxId,
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
        expiresAtUnix: 1_800_000_600,
        claimedTxIds: claimed,
      },
      failoverFetch,
    );
    expect(okRes.ok).toBe(true);
    if (!okRes.ok) throw new Error("expected ok");
    expect(okRes.receivedBaseUnits).toBe(250_000_000n);
    expect(okRes.confirmedRound).toBe(45_123_456);
    expect(okRes.authAddr).toBe(REKEY_AUTH_ADDR);
    expect(calledUrls.length).toBe(2);
    expect(calledUrls[0]).toContain("ATLAS00:8190");
    expect(calledUrls[1]).toContain("algonode.cloud");

    // 2. Replay protection: same txId rejected when already claimed
    claimed.add(validTxId);
    const replayRes = await verifyAlgorandPayment(
      {
        txId: validTxId,
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
        claimedTxIds: claimed,
      },
      failoverFetch,
    );
    expect(replayRes.ok).toBe(false);
    if (!replayRes.ok) expect(replayRes.code).toBe("TXID_ALREADY_USED");

    // 3. Forged / wrong note rejected
    const forgedNoteRes = await verifyAlgorandPayment(
      {
        txId: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
          note: Buffer.from("algopay:forged_other_ref", "utf8").toString("base64"),
        }),
    );
    expect(forgedNoteRes.ok).toBe(false);
    if (!forgedNoteRes.ok) expect(forgedNoteRes.code).toBe("REFERENCE_MISMATCH");

    // 4. Short payment rejected (249_999_999 < 250_000_000)
    const shortRes = await verifyAlgorandPayment(
      {
        txId: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
          "asset-transfer-transaction": {
            "asset-id": ALGORAND_ASSETS.USDC.assetId,
            receiver: MERCHANT_ADDR,
            amount: 249_999_999,
          },
        }),
    );
    expect(shortRes.ok).toBe(false);
    if (!shortRes.ok) expect(shortRes.code).toBe("INSUFFICIENT_PAYMENT");

    // 5. Wrong asset rejected (FRY 2.0 sent instead of USDC)
    const wrongAssetRes = await verifyAlgorandPayment(
      {
        txId: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
          "asset-transfer-transaction": {
            "asset-id": ALGORAND_ASSETS.FRY.assetId,
            receiver: MERCHANT_ADDR,
            amount: 250_000_000,
          },
        }),
    );
    expect(wrongAssetRes.ok).toBe(false);
    if (!wrongAssetRes.ok) expect(wrongAssetRes.code).toBe("WRONG_ASSET");

    // 6. Wrong receiver rejected
    const wrongReceiverRes = await verifyAlgorandPayment(
      {
        txId: "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
          "asset-transfer-transaction": {
            "asset-id": ALGORAND_ASSETS.USDC.assetId,
            receiver: ATTACKER_ADDR,
            amount: 250_000_000,
          },
        }),
    );
    expect(wrongReceiverRes.ok).toBe(false);
    if (!wrongReceiverRes.ok) expect(wrongReceiverRes.code).toBe("WRONG_RECIPIENT");

    // 7. Unconfirmed transaction rejected
    const unconfirmedRes = await verifyAlgorandPayment(
      {
        txId: "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
          "confirmed-round": 0,
        }),
    );
    expect(unconfirmedRes.ok).toBe(false);
    if (!unconfirmedRes.ok) expect(unconfirmedRes.code).toBe("TX_NOT_CONFIRMED");

    // 8. Expired transaction rejected
    const expiredRes = await verifyAlgorandPayment(
      {
        txId: "GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
        expiresAtUnix: 1_799_999_000,
      },
      async () =>
        makeIndexerResponse({
          ...validUsdcTx,
          id: "GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG",
          "round-time": 1_800_000_000,
        }),
    );
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) expect(expiredRes.code).toBe("TX_EXPIRED");

    // 9. Reference discovery query passes currency-greater-than for dust-spam mitigation
    let discoveryUrl = "";
    const found = await findAlgorandPaymentsByReference(
      {
        recipient: MERCHANT_ADDR,
        reference: ref,
        assetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
      },
      async (url) => {
        discoveryUrl = String(url);
        return new Response(JSON.stringify({ transactions: [validUsdcTx] }), { status: 200 });
      },
    );
    expect(found.ok).toBe(true);
    expect(discoveryUrl).toContain("currency-greater-than=249999999");
    if (found.ok) {
      expect(found.transactions).toHaveLength(1);
      expect(found.transactions[0]!.id).toBe(validTxId);
    }

    // 10. Primary 404 MUST fail over to Nodely Indexer (H1)
    const urls404: string[] = [];
    const failover404Res = await verifyAlgorandPayment(
      {
        txId: validTxId,
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
        expiresAtUnix: 1_800_000_600,
      },
      async (url) => {
        urls404.push(String(url));
        if (String(url).includes("ATLAS00:8190")) {
          return new Response("404 page not found", { status: 404 });
        }
        return makeIndexerResponse(validUsdcTx);
      },
    );
    expect(failover404Res.ok).toBe(true);
    expect(urls404).toHaveLength(2);
    expect(urls404[0]).toContain("ATLAS00:8190");
    expect(urls404[1]).toContain("algonode.cloud");

    // 11. Missing round-time fails closed when expiresAtUnix is set (M4)
    const missingRoundTimeRes = await verifyAlgorandPayment(
      {
        txId: "IIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII",
        expectedRecipient: MERCHANT_ADDR,
        expectedAssetId: ALGORAND_ASSETS.USDC.assetId,
        expectedBaseUnits: 250_000_000n,
        expectedReference: ref,
        expiresAtUnix: 1_800_000_600,
      },
      async () => {
        const txNoTime = { ...validUsdcTx, id: "IIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII" };
        delete (txNoTime as Record<string, unknown>)["round-time"];
        return makeIndexerResponse(txNoTime);
      },
    );
    expect(missingRoundTimeRes.ok).toBe(false);
    if (!missingRoundTimeRes.ok) expect(missingRoundTimeRes.code).toBe("TX_EXPIRED");

    // 12. L1: buildAlgorandPayUri validates note control chars and reference matching
    expect(() =>
      buildAlgorandPayUri({
        recipient: MERCHANT_ADDR,
        reference: ref,
        note: "algopay:wrong_ref_999",
      }),
    ).toThrow();
    expect(() =>
      buildAlgorandPayUri({
        recipient: MERCHANT_ADDR,
        reference: ref,
        note: `algopay:${ref}\r\nInjected`,
      }),
    ).toThrow();
  });
});
