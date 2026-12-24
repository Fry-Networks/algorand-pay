import { randomUUID } from "node:crypto";
import express, { type Express, type Response } from "express";
import {
  ALGORAND_ASSETS,
  buildAlgorandPayTransactionRequestUri,
  buildAlgorandPayUri,
  buildUnsignedAlgorandPaymentTx,
  fetchAlgorandSuggestedParams,
  findAlgorandPaymentsByReference,
  formatBaseUnitsToDecimal,
  generateAlgorandPayQr,
  generatePaymentReference,
  isValidAlgorandAddress,
  isValidAlgorandTxId,
  parseDecimalToBaseUnits,
  resolveAlgorandAsset,
  usdMicroToAssetBaseUnits,
  verifyAlgorandPayment,
  type FetchLike,
} from "@frynetworks/algorand-pay-core";
import type { GatewayConfig } from "./config.js";
import { SettlementLedger, type PaymentSessionRecord } from "./ledger.js";
import { dispatchSignedWebhook } from "./webhooks.js";

export interface GatewayAppDeps {
  config: GatewayConfig;
  ledger?: SettlementLedger;
  fetchFn?: FetchLike;
  now?: () => number;
}

export interface GatewayAppContext {
  app: Express;
  config: GatewayConfig;
  ledger: SettlementLedger;
}

function resolvePublicBase(config: GatewayConfig, req: express.Request): string {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const host = req.get("host") || `127.0.0.1:${config.port}`;
  const isLocal = host.startsWith("127.0.0.1") || host.startsWith("localhost");
  const proto = isLocal ? "http" : "https";
  return `${proto}://${host}`;
}

export function createGatewayApp(deps: GatewayAppDeps): GatewayAppContext {
  const { config } = deps;
  const ledger = deps.ledger ?? new SettlementLedger(config.sqlitePath);
  const fetchFn = deps.fetchFn ?? fetch;
  const nowFn = deps.now ?? (() => Date.now());

  const sseSubscribers = new Map<string, Set<Response>>();

  const broadcastSession = (session: PaymentSessionRecord) => {
    const subs = sseSubscribers.get(session.sessionId);
    if (!subs || subs.size === 0) return;
    const frame = `data: ${JSON.stringify({
      sessionId: session.sessionId,
      status: session.status,
      txId: session.txId,
      confirmedRound: session.confirmedRound,
      receivedBaseUnits: session.receivedBaseUnits,
      updatedAt: session.updatedAt,
    })}\n\n`;
    for (const res of subs) {
      res.write(frame);
    }
  };

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb", strict: true }));

  app.get("/health", (_req, res) => {
    res.status(200).json({
      ok: true,
      service: "algorand-pay-gateway",
      primaryIndexerUrl: config.primaryIndexerUrl,
      fallbackIndexerUrl: config.fallbackIndexerUrl,
    });
  });

  app.get("/v1/assets", (_req, res) => {
    res.status(200).json({
      ok: true,
      assets: Object.values(ALGORAND_ASSETS).map((a) => ({
        ...a,
        quoteRateMicroUsd: config.assetUsdRatesMicro[a.symbol].toString(),
      })),
    });
  });

  app.post("/v1/sessions", async (req, res, next) => {
    try {
      const body = req.body as Record<string, unknown>;
      const rawAmountUsd =
        typeof body?.amountUsd === "string" ? body.amountUsd.trim() : "";
      const rawAsset = body?.asset ?? "USDC";

      const asset =
        typeof rawAsset === "string" || typeof rawAsset === "number"
          ? resolveAlgorandAsset(rawAsset)
          : null;
      if (!asset) {
        res.status(400).json({
          ok: false,
          code: "UNSUPPORTED_ASSET",
          message: "Unsupported Algorand asset. Use ALGO, USDC, FRY, FRY3, or FVPN.",
        });
        return;
      }

      let usdMicro: bigint;
      try {
        usdMicro = parseDecimalToBaseUnits(rawAmountUsd, 6);
        if (usdMicro <= 0n) throw new Error("must be > 0");
      } catch {
        res.status(400).json({
          ok: false,
          code: "INVALID_AMOUNT",
          message: "amountUsd must be a positive decimal string (up to 6 decimals).",
        });
        return;
      }

      const quoteRateMicroUsd = config.assetUsdRatesMicro[asset.symbol];
      const expectedBaseUnits = usdMicroToAssetBaseUnits({
        usdMicro,
        assetPriceUsdMicro: quoteRateMicroUsd,
        assetDecimals: asset.decimals,
      });

      const nowMs = nowFn();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAtMs = nowMs + config.quoteTtlSeconds * 1000;
      const expiresAt = new Date(expiresAtMs).toISOString();
      const expiresAtUnix = Math.floor(expiresAtMs / 1000);

      const sessionId = randomUUID();
      const reference = generatePaymentReference();
      const label =
        typeof body?.label === "string" ? body.label.trim().slice(0, 128) : undefined;
      const message =
        typeof body?.message === "string"
          ? body.message.trim().slice(0, 256)
          : undefined;
      const merchantOrderId =
        typeof body?.merchantOrderId === "string"
          ? body.merchantOrderId.trim().slice(0, 128)
          : undefined;

      const algorandUri = buildAlgorandPayUri({
        scheme: "algorand",
        recipient: config.merchantWallet,
        amount: expectedBaseUnits,
        assetId: asset.assetId,
        decimals: asset.decimals,
        reference,
        label,
        message,
        memo: merchantOrderId ?? sessionId,
        expires: expiresAtUnix,
      });

      const algorandPayUrl = buildAlgorandPayUri({
        scheme: "algorandpay",
        recipient: config.merchantWallet,
        amount: expectedBaseUnits,
        assetId: asset.assetId,
        decimals: asset.decimals,
        reference,
        label,
        message,
        memo: merchantOrderId ?? sessionId,
        expires: expiresAtUnix,
      });

      const base = resolvePublicBase(config, req);
      const txRequestUrl = buildAlgorandPayTransactionRequestUri(
        `${base}/v1/tx/${sessionId}`,
      );

      const { qrSvg, qrDataUrl } = await generateAlgorandPayQr(algorandUri);

      const session = ledger.createSession({
        sessionId,
        merchantOrderId: merchantOrderId ?? null,
        recipient: config.merchantWallet,
        assetSymbol: asset.symbol,
        assetId: asset.assetId,
        amountUsd: formatBaseUnitsToDecimal(usdMicro, 2),
        quoteRateMicroUsd: quoteRateMicroUsd.toString(),
        expectedBaseUnits: expectedBaseUnits.toString(),
        reference,
        label: label ?? null,
        message: message ?? null,
        memo: merchantOrderId ?? sessionId,
        algorandUri,
        algorandPayUrl,
        txRequestUrl,
        expiresAt,
        expiresAtUnix,
        createdAt,
      });

      res.status(201).json({
        ok: true,
        ...session,
        amountDisplay: formatBaseUnitsToDecimal(expectedBaseUnits, asset.decimals),
        qrSvg,
        qrDataUrl,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get("/v1/sessions/:sessionId", (req, res) => {
    const sessionId = String(req.params.sessionId ?? "").trim();
    const checked = ledger.expireSessionIfPastDue(sessionId, nowFn());
    if (!checked.session) {
      res.status(404).json({
        ok: false,
        code: "SESSION_NOT_FOUND",
        message: "Payment session not found.",
      });
      return;
    }
    res.status(200).json({ ok: true, ...checked.session });
  });

  // Live SSE confirmation stream
  app.get("/v1/sessions/:sessionId/events", (req, res) => {
    const sessionId = String(req.params.sessionId ?? "").trim();
    const session = ledger.getSession(sessionId);
    if (!session) {
      res.status(404).json({
        ok: false,
        code: "SESSION_NOT_FOUND",
        message: "Payment session not found.",
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    let subs = sseSubscribers.get(sessionId);
    if (!subs) {
      subs = new Set<Response>();
      sseSubscribers.set(sessionId, subs);
    }
    subs.add(res);

    res.write(
      `data: ${JSON.stringify({
        sessionId: session.sessionId,
        status: session.status,
        txId: session.txId,
        confirmedRound: session.confirmedRound,
        receivedBaseUnits: session.receivedBaseUnits,
        updatedAt: session.updatedAt,
      })}\n\n`,
    );

    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 15_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      subs?.delete(res);
      if (subs && subs.size === 0) {
        sseSubscribers.delete(sessionId);
      }
    });
  });

  // Deterministic on-chain confirmation verification + atomic settlement + HMAC webhook
  app.post("/v1/sessions/:sessionId/verify", async (req, res, next) => {
    try {
      const sessionId = String(req.params.sessionId ?? "").trim();
      const nowMs = nowFn();
      const session = ledger.getSession(sessionId);
      if (!session) {
        res.status(404).json({
          ok: false,
          code: "SESSION_NOT_FOUND",
          message: "Payment session not found.",
        });
        return;
      }

      if (session.status === "CONFIRMED") {
        res.status(200).json({
          ok: true,
          alreadySettled: true,
          status: session.status,
          txId: session.txId,
          confirmedRound: session.confirmedRound,
          session,
        });
        return;
      }

      if (session.status === "EXPIRED" || nowMs > Date.parse(session.expiresAt)) {
        const exp = ledger.expireSessionIfPastDue(sessionId, nowMs);
        if (exp.session) broadcastSession(exp.session);
        res.status(410).json({
          ok: false,
          code: "SESSION_EXPIRED",
          message: "Payment session quote has expired.",
        });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      let candidateTxIds: string[] = [];
      if (typeof body.txId === "string" && body.txId.trim().length > 0) {
        const txId = body.txId.trim();
        if (!isValidAlgorandTxId(txId)) {
          res.status(400).json({
            ok: false,
            code: "INVALID_TXID",
            message: "txId must be a valid 52-character Algorand transaction ID.",
          });
          return;
        }
        candidateTxIds = [txId];
      } else {
        const discovered = await findAlgorandPaymentsByReference(
          {
            recipient: session.recipient,
            reference: session.reference,
            assetId: session.assetId,
            primaryIndexerUrl: config.primaryIndexerUrl,
            fallbackIndexerUrl: config.fallbackIndexerUrl,
          },
          fetchFn,
        );
        if (!discovered.ok) {
          res.status(502).json({
            ok: false,
            code: "RPC_ERROR",
            message: discovered.message,
          });
          return;
        }
        candidateTxIds = discovered.transactions
          .map((t) => t.id)
          .filter((id) => isValidAlgorandTxId(id));
      }

      if (candidateTxIds.length === 0) {
        res.status(202).json({
          ok: true,
          found: false,
          status: "PENDING_PAYMENT",
          message: "Awaiting confirmed Algorand transaction...",
        });
        return;
      }

      for (const txId of candidateTxIds) {
        if (ledger.isTxIdClaimed(txId)) {
          if (typeof body.txId === "string" && body.txId.trim().length > 0) {
            res.status(409).json({
              ok: false,
              code: "TXID_ALREADY_USED",
              message: "This Algorand transaction ID has already been claimed.",
            });
            return;
          }
          continue;
        }

        const verified = await verifyAlgorandPayment(
          {
            txId,
            expectedRecipient: session.recipient,
            expectedAssetId: session.assetId,
            expectedBaseUnits: BigInt(session.expectedBaseUnits),
            expectedReference: session.reference,
            expiresAtUnix: session.expiresAtUnix,
            primaryIndexerUrl: config.primaryIndexerUrl,
            fallbackIndexerUrl: config.fallbackIndexerUrl,
          },
          fetchFn,
        );

        if (!verified.ok) {
          if (typeof body.txId === "string" && body.txId.trim().length > 0) {
            const statusMap: Record<typeof verified.code, number> = {
              INVALID_TXID: 400,
              TXID_ALREADY_USED: 409,
              TX_NOT_FOUND: 404,
              TX_NOT_CONFIRMED: 422,
              TX_EXPIRED: 410,
              REKEYED_REJECTED: 422,
              WRONG_ASSET: 422,
              WRONG_RECIPIENT: 422,
              REFERENCE_MISMATCH: 422,
              INSUFFICIENT_PAYMENT: 422,
              RPC_ERROR: 502,
            };
            res.status(statusMap[verified.code]).json({
              ok: false,
              code: verified.code,
              message: verified.message,
            });
            return;
          }
          continue;
        }

        const settled = ledger.settleSession({
          sessionId,
          txId: verified.txId,
          sender: verified.sender,
          authAddr: verified.authAddr,
          confirmedRound: verified.confirmedRound,
          receivedBaseUnits: verified.receivedBaseUnits,
          nowMs: nowFn(),
        });

        if (!settled.ok) {
          const codeStatus: Record<typeof settled.code, number> = {
            SESSION_NOT_FOUND: 404,
            SESSION_EXPIRED: 410,
            TXID_ALREADY_USED: 409,
            INVALID_STATE: 409,
          };
          res.status(codeStatus[settled.code]).json({
            ok: false,
            code: settled.code,
            message: settled.message,
          });
          return;
        }

        broadcastSession(settled.session);

        // Dispatch HMAC-SHA256 signed webhook ONLY on first settlement (idempotent)
        if (!settled.alreadySettled && config.webhookUrl && config.webhookSecret) {
          const tsSec = String(Math.floor(nowFn() / 1000));
          const whResult = await dispatchSignedWebhook(
            {
              url: config.webhookUrl,
              secret: config.webhookSecret,
              timestampSeconds: tsSec,
              payload: {
                event: "session.confirmed",
                sessionId: settled.session.sessionId,
                merchantOrderId: settled.session.merchantOrderId,
                assetSymbol: settled.session.assetSymbol,
                assetId: settled.session.assetId,
                expectedBaseUnits: settled.session.expectedBaseUnits,
                receivedBaseUnits: settled.session.receivedBaseUnits,
                txId: settled.session.txId,
                confirmedRound: settled.session.confirmedRound,
                sender: settled.session.sender,
                authAddr: settled.session.authAddr,
                settledAt: settled.session.updatedAt,
              },
            },
            fetchFn,
          );
          ledger.recordWebhookDelivery({
            sessionId: settled.session.sessionId,
            event: "session.confirmed",
            url: config.webhookUrl,
            httpStatus: whResult.httpStatus,
            delivered: whResult.delivered,
            error: whResult.error,
            attemptedAt: new Date(nowFn()).toISOString(),
          });
        }

        res.status(200).json({
          ok: true,
          alreadySettled: settled.alreadySettled,
          status: settled.session.status,
          txId: settled.session.txId,
          confirmedRound: settled.session.confirmedRound,
          session: settled.session,
        });
        return;
      }

      res.status(202).json({
        ok: true,
        found: false,
        status: "PENDING_PAYMENT",
        message: "Awaiting confirmed Algorand transaction...",
      });
    } catch (err) {
      next(err);
    }
  });

  // Interactive Algorand Pay Transaction Request endpoints (CORS-enabled)
  const txCors: express.RequestHandler = (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
    next();
  };

  app.options("/v1/tx/:sessionId", txCors, (_req, res) => {
    res.status(204).end();
  });

  app.get("/v1/tx/:sessionId", txCors, (req, res) => {
    const session = ledger.getSession(String(req.params.sessionId ?? "").trim());
    if (!session) {
      res.status(404).json({ ok: false, code: "SESSION_NOT_FOUND" });
      return;
    }
    res.status(200).json({
      label: session.label || "Algorand Pay Merchant",
      icon: "https://frynetworks.com/favicon/fry-logo.svg",
      sessionId: session.sessionId,
      assetId: session.assetId,
      amount: session.expectedBaseUnits,
      expires: session.expiresAtUnix,
    });
  });

  app.post("/v1/tx/:sessionId", txCors, async (req, res, next) => {
    try {
      const sessionId = String(req.params.sessionId ?? "").trim();
      const session = ledger.getSession(sessionId);
      if (!session) {
        res.status(404).json({ ok: false, code: "SESSION_NOT_FOUND" });
        return;
      }
      if (session.status !== "PENDING_PAYMENT") {
        res.status(409).json({
          ok: false,
          code: "INVALID_STATE",
          message: `Session is in status ${session.status}.`,
        });
        return;
      }
      if (nowFn() > Date.parse(session.expiresAt)) {
        ledger.expireSessionIfPastDue(sessionId, nowFn());
        res.status(410).json({ ok: false, code: "SESSION_EXPIRED" });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const account = typeof body.account === "string" ? body.account.trim() : "";
      const authAddr =
        typeof body.authAddr === "string" && body.authAddr.trim().length > 0
          ? body.authAddr.trim()
          : undefined;
      if (!isValidAlgorandAddress(account)) {
        res.status(400).json({
          ok: false,
          code: "INVALID_ACCOUNT",
          message: "account must be a valid 58-character Algorand address.",
        });
        return;
      }
      if (authAddr && !isValidAlgorandAddress(authAddr)) {
        res.status(400).json({
          ok: false,
          code: "INVALID_AUTH_ADDR",
          message: "authAddr must be a valid 58-character Algorand address.",
        });
        return;
      }

      const spRes = await fetchAlgorandSuggestedParams(
        {
          primaryAlgodUrl: config.primaryAlgodUrl,
          fallbackAlgodUrl: config.fallbackAlgodUrl,
        },
        fetchFn,
      );
      if (!spRes.ok) {
        res.status(502).json({ ok: false, code: "RPC_ERROR", message: spRes.message });
        return;
      }

      const built = buildUnsignedAlgorandPaymentTx({
        sender: account,
        recipient: session.recipient,
        amount: BigInt(session.expectedBaseUnits),
        assetId: session.assetId,
        reference: session.reference,
        suggestedParams: spRes.params,
        authAddr,
      });

      res.status(200).json({
        transaction: built.txnBase64,
        transactions: [built.txnBase64],
        txId: built.txId,
        reference: session.reference,
        message:
          session.message ||
          `Pay ${formatBaseUnitsToDecimal(BigInt(session.expectedBaseUnits), 6)} ${session.assetSymbol}`,
      });
    } catch (err) {
      next(err);
    }
  });

  return { app, config, ledger };
}
