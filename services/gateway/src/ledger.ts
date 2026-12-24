import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AlgorandAssetSymbol } from "@frynetworks/algorand-pay-core";

export type GatewaySessionStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMED"
  | "EXPIRED";

export interface PaymentSessionRecord {
  sessionId: string;
  merchantOrderId: string | null;
  recipient: string;
  assetSymbol: AlgorandAssetSymbol;
  assetId: number;
  amountUsd: string;
  quoteRateMicroUsd: string;
  expectedBaseUnits: string;
  receivedBaseUnits: string | null;
  reference: string;
  label: string | null;
  message: string | null;
  memo: string | null;
  algorandUri: string;
  algorandPayUrl: string;
  txRequestUrl: string;
  status: GatewaySessionStatus;
  txId: string | null;
  sender: string | null;
  authAddr: string | null;
  confirmedRound: number | null;
  expiresAt: string;
  expiresAtUnix: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSessionInput {
  sessionId: string;
  merchantOrderId?: string | null;
  recipient: string;
  assetSymbol: AlgorandAssetSymbol;
  assetId: number;
  amountUsd: string;
  quoteRateMicroUsd: string;
  expectedBaseUnits: string;
  reference: string;
  label?: string | null;
  message?: string | null;
  memo?: string | null;
  algorandUri: string;
  algorandPayUrl: string;
  txRequestUrl: string;
  expiresAt: string;
  expiresAtUnix: number;
  createdAt: string;
}

export type SettleSessionResult =
  | { ok: true; alreadySettled: boolean; session: PaymentSessionRecord }
  | {
      ok: false;
      code: "SESSION_NOT_FOUND" | "SESSION_EXPIRED" | "TXID_ALREADY_USED" | "INVALID_STATE";
      message: string;
      session?: PaymentSessionRecord;
    };

interface RawSessionRow {
  session_id: string;
  merchant_order_id: string | null;
  recipient: string;
  asset_symbol: AlgorandAssetSymbol;
  asset_id: number;
  amount_usd: string;
  quote_rate_micro_usd: string;
  expected_base_units: string;
  received_base_units: string | null;
  reference: string;
  label: string | null;
  message: string | null;
  memo: string | null;
  algorand_uri: string;
  algorand_pay_url: string;
  tx_request_url: string;
  status: GatewaySessionStatus;
  tx_id: string | null;
  sender: string | null;
  auth_addr: string | null;
  confirmed_round: number | null;
  expires_at: string;
  expires_at_unix: number;
  created_at: string;
  updated_at: string;
}

export class SettlementLedger {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ":memory:") {
      mkdirSync(dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        merchant_order_id TEXT,
        recipient TEXT NOT NULL,
        asset_symbol TEXT NOT NULL,
        asset_id INTEGER NOT NULL,
        amount_usd TEXT NOT NULL,
        quote_rate_micro_usd TEXT NOT NULL,
        expected_base_units TEXT NOT NULL,
        received_base_units TEXT,
        reference TEXT NOT NULL UNIQUE,
        label TEXT,
        message TEXT,
        memo TEXT,
        algorand_uri TEXT NOT NULL,
        algorand_pay_url TEXT NOT NULL,
        tx_request_url TEXT NOT NULL,
        status TEXT NOT NULL,
        tx_id TEXT UNIQUE,
        sender TEXT,
        auth_addr TEXT,
        confirmed_round INTEGER,
        expires_at TEXT NOT NULL,
        expires_at_unix INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        event TEXT NOT NULL,
        url TEXT NOT NULL,
        http_status INTEGER,
        delivered INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        attempted_at TEXT NOT NULL
      );
    `);
  }

  private mapRow(row: RawSessionRow): PaymentSessionRecord {
    return {
      sessionId: row.session_id,
      merchantOrderId: row.merchant_order_id,
      recipient: row.recipient,
      assetSymbol: row.asset_symbol,
      assetId: row.asset_id,
      amountUsd: row.amount_usd,
      quoteRateMicroUsd: row.quote_rate_micro_usd,
      expectedBaseUnits: row.expected_base_units,
      receivedBaseUnits: row.received_base_units,
      reference: row.reference,
      label: row.label,
      message: row.message,
      memo: row.memo,
      algorandUri: row.algorand_uri,
      algorandPayUrl: row.algorand_pay_url,
      txRequestUrl: row.tx_request_url,
      status: row.status,
      txId: row.tx_id,
      sender: row.sender,
      authAddr: row.auth_addr,
      confirmedRound: row.confirmed_round,
      expiresAt: row.expires_at,
      expiresAtUnix: row.expires_at_unix,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createSession(input: CreateSessionInput): PaymentSessionRecord {
    this.db
      .prepare(`
        INSERT INTO sessions (
          session_id, merchant_order_id, recipient, asset_symbol, asset_id,
          amount_usd, quote_rate_micro_usd, expected_base_units, received_base_units,
          reference, label, message, memo, algorand_uri, algorand_pay_url, tx_request_url,
          status, tx_id, sender, auth_addr, confirmed_round,
          expires_at, expires_at_unix, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, NULL,
          ?, ?, ?, ?, ?, ?, ?,
          'PENDING_PAYMENT', NULL, NULL, NULL, NULL,
          ?, ?, ?, ?
        )
      `)
      .run(
        input.sessionId,
        input.merchantOrderId ?? null,
        input.recipient,
        input.assetSymbol,
        input.assetId,
        input.amountUsd,
        input.quoteRateMicroUsd,
        input.expectedBaseUnits,
        input.reference,
        input.label ?? null,
        input.message ?? null,
        input.memo ?? null,
        input.algorandUri,
        input.algorandPayUrl,
        input.txRequestUrl,
        input.expiresAt,
        input.expiresAtUnix,
        input.createdAt,
        input.createdAt,
      );

    return this.getSession(input.sessionId)!;
  }

  getSession(sessionId: string): PaymentSessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE session_id = ?")
      .get(sessionId) as unknown as RawSessionRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  isTxIdClaimed(txId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM sessions WHERE tx_id = ? LIMIT 1")
      .get(txId) as { found?: number } | undefined;
    return row?.found === 1;
  }

  expireSessionIfPastDue(
    sessionId: string,
    nowMs: number,
  ): { expired: boolean; session: PaymentSessionRecord | null } {
    const nowIso = new Date(nowMs).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT * FROM sessions WHERE session_id = ?")
        .get(sessionId) as unknown as RawSessionRow | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return { expired: false, session: null };
      }
      if (row.status === "PENDING_PAYMENT" && nowMs > Date.parse(row.expires_at)) {
        this.db
          .prepare(
            "UPDATE sessions SET status = 'EXPIRED', updated_at = ? WHERE session_id = ? AND status = 'PENDING_PAYMENT'",
          )
          .run(nowIso, sessionId);
        const updated = this.db
          .prepare("SELECT * FROM sessions WHERE session_id = ?")
          .get(sessionId) as unknown as RawSessionRow;
        this.db.exec("COMMIT");
        return { expired: true, session: this.mapRow(updated) };
      }
      this.db.exec("COMMIT");
      return { expired: row.status === "EXPIRED", session: this.mapRow(row) };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  settleSession(params: {
    sessionId: string;
    txId: string;
    sender: string;
    authAddr?: string;
    confirmedRound: number;
    receivedBaseUnits: bigint;
    nowMs: number;
  }): SettleSessionResult {
    const nowIso = new Date(params.nowMs).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT * FROM sessions WHERE session_id = ?")
        .get(params.sessionId) as unknown as RawSessionRow | undefined;
      if (!row) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          code: "SESSION_NOT_FOUND",
          message: "Payment session not found.",
        };
      }
      if (row.status === "CONFIRMED") {
        this.db.exec("COMMIT");
        const existing = this.mapRow(row);
        if (existing.txId === params.txId) {
          return { ok: true, alreadySettled: true, session: existing };
        }
        return {
          ok: false,
          code: "INVALID_STATE",
          message: "Session is already settled with a different transaction ID.",
          session: existing,
        };
      }
      if (row.status === "EXPIRED" || params.nowMs > Date.parse(row.expires_at)) {
        this.db
          .prepare(
            "UPDATE sessions SET status = 'EXPIRED', updated_at = ? WHERE session_id = ? AND status = 'PENDING_PAYMENT'",
          )
          .run(nowIso, params.sessionId);
        const expRow = this.db
          .prepare("SELECT * FROM sessions WHERE session_id = ?")
          .get(params.sessionId) as unknown as RawSessionRow;
        this.db.exec("COMMIT");
        return {
          ok: false,
          code: "SESSION_EXPIRED",
          message: "Payment session quote has expired.",
          session: this.mapRow(expRow),
        };
      }

      this.db
        .prepare(`
          UPDATE sessions
          SET status = 'CONFIRMED',
              tx_id = ?,
              sender = ?,
              auth_addr = ?,
              confirmed_round = ?,
              received_base_units = ?,
              updated_at = ?
          WHERE session_id = ? AND status = 'PENDING_PAYMENT'
        `)
        .run(
          params.txId,
          params.sender,
          params.authAddr ?? null,
          params.confirmedRound,
          params.receivedBaseUnits.toString(),
          nowIso,
          params.sessionId,
        );

      const settledRow = this.db
        .prepare("SELECT * FROM sessions WHERE session_id = ?")
        .get(params.sessionId) as unknown as RawSessionRow;
      this.db.exec("COMMIT");
      return {
        ok: true,
        alreadySettled: false,
        session: this.mapRow(settledRow),
      };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed.*tx_id/i.test(msg)) {
        return {
          ok: false,
          code: "TXID_ALREADY_USED",
          message: "This Algorand transaction ID has already settled another session.",
        };
      }
      throw err;
    }
  }

  recordWebhookDelivery(entry: {
    sessionId: string;
    event: string;
    url: string;
    httpStatus: number | null;
    delivered: boolean;
    error?: string | null;
    attemptedAt: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO webhook_deliveries (session_id, event, url, http_status, delivered, error, attempted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.sessionId,
        entry.event,
        entry.url,
        entry.httpStatus,
        entry.delivered ? 1 : 0,
        entry.error ?? null,
        entry.attemptedAt,
      );
  }

  close(): void {
    this.db.close();
  }
}
