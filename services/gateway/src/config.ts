import {
  DEFAULT_NODELY_ALGOD_URL,
  DEFAULT_NODELY_INDEXER_URL,
  DEFAULT_PRIMARY_ALGOD_URL,
  DEFAULT_PRIMARY_INDEXER_URL,
  isValidAlgorandAddress,
  type AlgorandAssetSymbol,
} from "@frynetworks/algorand-pay-core";

export interface GatewayConfig {
  host: string;
  port: number;
  merchantWallet: string;
  apiKey: string;
  /** Explicit test-only escape hatch; loadGatewayConfig always keeps this false (fail-closed). */
  allowUnauthenticatedSessions?: boolean;
  publicBaseUrl: string;
  primaryIndexerUrl: string;
  fallbackIndexerUrl: string;
  primaryAlgodUrl: string;
  fallbackAlgodUrl: string;
  quoteTtlSeconds: number;
  maxSseConnections: number;
  maxSseConnectionsPerIp: number;
  sqlitePath: string;
  webhookUrl: string;
  webhookSecret: string;
  /** Enabled Algorand assets (defaults to ["USDC"]; volatile assets require explicit rate opt-in). */
  enabledAssets: AlgorandAssetSymbol[];
  /** Asset spot rates in micro-USD per 1 whole unit (1 USD = 1_000_000n). */
  assetUsdRatesMicro: Partial<Record<AlgorandAssetSymbol, bigint>>;
}

function parseOptionalPositiveBigIntEnv(
  raw: string | undefined,
  name: string,
): bigint | undefined {
  if (!raw || raw.trim() === "") return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} must be a positive integer string.`);
  }
  const val = BigInt(raw.trim());
  if (val <= 0n) {
    throw new Error(`${name} must be greater than zero.`);
  }
  return val;
}

function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (!raw || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function loadGatewayConfig(
  env: Record<string, string | undefined> = process.env,
): GatewayConfig {
  const host = env.HOST?.trim() || "0.0.0.0";
  const portRaw = env.PORT?.trim() || "3097";
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }

  const merchantWallet = env.MERCHANT_WALLET?.trim() || "";
  if (!isValidAlgorandAddress(merchantWallet)) {
    throw new Error(
      "MERCHANT_WALLET must be a valid 58-character checksummed Algorand address.",
    );
  }

  const apiKey = env.GATEWAY_API_KEY?.trim() || "";
  const publicBaseUrl = (env.PUBLIC_BASE_URL?.trim() || "").replace(/\/+$/, "");
  const primaryIndexerUrl = (
    env.ALGORAND_INDEXER_URL?.trim() ||
    env.ALGORAND_NODE_URL?.trim() ||
    DEFAULT_PRIMARY_INDEXER_URL
  ).replace(/\/+$/, "");
  const fallbackIndexerUrl = (
    env.ALGORAND_FALLBACK_INDEXER_URL?.trim() ||
    env.ALGORAND_FALLBACK_URL?.trim() ||
    DEFAULT_NODELY_INDEXER_URL
  ).replace(/\/+$/, "");
  const primaryAlgodUrl = (
    env.ALGORAND_ALGOD_URL?.trim() ||
    env.ALGORAND_NODE_URL?.trim() ||
    DEFAULT_PRIMARY_ALGOD_URL
  ).replace(/\/+$/, "");
  const fallbackAlgodUrl = (
    env.ALGORAND_FALLBACK_ALGOD_URL?.trim() ||
    DEFAULT_NODELY_ALGOD_URL
  ).replace(/\/+$/, "");

  const quoteTtlSeconds = parsePositiveIntEnv(
    env.QUOTE_TTL_SECONDS,
    900,
    60,
    86_400,
    "QUOTE_TTL_SECONDS",
  );
  const maxSseConnections = parsePositiveIntEnv(
    env.MAX_SSE_CONNECTIONS,
    200,
    1,
    10_000,
    "MAX_SSE_CONNECTIONS",
  );
  const maxSseConnectionsPerIp = parsePositiveIntEnv(
    env.MAX_SSE_CONNECTIONS_PER_IP,
    10,
    1,
    1_000,
    "MAX_SSE_CONNECTIONS_PER_IP",
  );

  const sqlitePath = env.SQLITE_PATH?.trim() || "/var/lib/algorand-pay/gateway.db";
  const webhookUrl = env.WEBHOOK_URL?.trim() || "";
  const webhookSecret = env.WEBHOOK_SECRET?.trim() || "";

  // C2: Fail closed to USDC-only unless volatile assets are explicitly opted-in with positive rates.
  const assetUsdRatesMicro: Partial<Record<AlgorandAssetSymbol, bigint>> = {
    USDC: 1_000_000n,
  };
  const algoRate = parseOptionalPositiveBigIntEnv(env.RATE_ALGO_USD_MICRO, "RATE_ALGO_USD_MICRO");
  if (algoRate !== undefined) assetUsdRatesMicro.ALGO = algoRate;
  const fryRate = parseOptionalPositiveBigIntEnv(env.RATE_FRY_USD_MICRO, "RATE_FRY_USD_MICRO");
  if (fryRate !== undefined) assetUsdRatesMicro.FRY = fryRate;
  const fry3Rate = parseOptionalPositiveBigIntEnv(env.RATE_FRY3_USD_MICRO, "RATE_FRY3_USD_MICRO");
  if (fry3Rate !== undefined) assetUsdRatesMicro.FRY3 = fry3Rate;
  const fvpnRate = parseOptionalPositiveBigIntEnv(env.RATE_FVPN_USD_MICRO, "RATE_FVPN_USD_MICRO");
  if (fvpnRate !== undefined) assetUsdRatesMicro.FVPN = fvpnRate;

  const allConfiguredSymbols = (["USDC", "ALGO", "FRY", "FRY3", "FVPN"] as const).filter(
    (sym) => assetUsdRatesMicro[sym] !== undefined,
  );
  const rawAllowlist = env.ENABLED_ASSETS?.trim();
  const enabledAssets: AlgorandAssetSymbol[] = rawAllowlist
    ? allConfiguredSymbols.filter((sym) =>
        rawAllowlist
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .includes(sym),
      )
    : [...allConfiguredSymbols];

  return {
    host,
    port,
    merchantWallet,
    apiKey,
    allowUnauthenticatedSessions: false,
    publicBaseUrl,
    primaryIndexerUrl,
    fallbackIndexerUrl,
    primaryAlgodUrl,
    fallbackAlgodUrl,
    quoteTtlSeconds,
    maxSseConnections,
    maxSseConnectionsPerIp,
    sqlitePath,
    webhookUrl,
    webhookSecret,
    enabledAssets: enabledAssets.length > 0 ? enabledAssets : ["USDC"],
    assetUsdRatesMicro,
  };
}
