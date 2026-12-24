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
  publicBaseUrl: string;
  primaryIndexerUrl: string;
  fallbackIndexerUrl: string;
  primaryAlgodUrl: string;
  fallbackAlgodUrl: string;
  quoteTtlSeconds: number;
  sqlitePath: string;
  webhookUrl: string;
  webhookSecret: string;
  /** Asset spot rates in micro-USD per 1 whole unit (1 USD = 1_000_000n). */
  assetUsdRatesMicro: Record<AlgorandAssetSymbol, bigint>;
}

function parsePositiveBigIntEnv(
  raw: string | undefined,
  fallback: bigint,
  name: string,
): bigint {
  if (!raw || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} must be a positive integer string.`);
  }
  const val = BigInt(raw.trim());
  if (val <= 0n) {
    throw new Error(`${name} must be greater than zero.`);
  }
  return val;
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

  const ttlRaw = env.QUOTE_TTL_SECONDS?.trim() || "900";
  const quoteTtlSeconds = Number(ttlRaw);
  if (
    !/^\d+$/.test(ttlRaw) ||
    !Number.isInteger(quoteTtlSeconds) ||
    quoteTtlSeconds < 60 ||
    quoteTtlSeconds > 86_400
  ) {
    throw new Error("QUOTE_TTL_SECONDS must be an integer between 60 and 86400.");
  }

  const sqlitePath = env.SQLITE_PATH?.trim() || "/var/lib/algorand-pay/gateway.db";
  const webhookUrl = env.WEBHOOK_URL?.trim() || "";
  const webhookSecret = env.WEBHOOK_SECRET?.trim() || "";

  const assetUsdRatesMicro: Record<AlgorandAssetSymbol, bigint> = {
    USDC: 1_000_000n,
    ALGO: parsePositiveBigIntEnv(env.RATE_ALGO_USD_MICRO, 250_000n, "RATE_ALGO_USD_MICRO"),
    FRY: parsePositiveBigIntEnv(env.RATE_FRY_USD_MICRO, 1_000n, "RATE_FRY_USD_MICRO"),
    FRY3: parsePositiveBigIntEnv(env.RATE_FRY3_USD_MICRO, 1_000n, "RATE_FRY3_USD_MICRO"),
    FVPN: parsePositiveBigIntEnv(env.RATE_FVPN_USD_MICRO, 1_000n, "RATE_FVPN_USD_MICRO"),
  };

  return {
    host,
    port,
    merchantWallet,
    publicBaseUrl,
    primaryIndexerUrl,
    fallbackIndexerUrl,
    primaryAlgodUrl,
    fallbackAlgodUrl,
    quoteTtlSeconds,
    sqlitePath,
    webhookUrl,
    webhookSecret,
    assetUsdRatesMicro,
  };
}
