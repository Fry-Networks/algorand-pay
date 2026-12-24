export type AlgorandAssetSymbol = "ALGO" | "USDC" | "FRY" | "FRY3" | "FVPN";

export interface AlgorandAssetDefinition {
  symbol: AlgorandAssetSymbol;
  name: string;
  assetId: number;
  decimals: number;
}

export const ALGORAND_ASSETS: Readonly<
  Record<AlgorandAssetSymbol, AlgorandAssetDefinition>
> = {
  ALGO: {
    symbol: "ALGO",
    name: "Algorand",
    assetId: 0,
    decimals: 6,
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    assetId: 31566704,
    decimals: 6,
  },
  FRY: {
    symbol: "FRY",
    name: "FRY 2.0",
    assetId: 2485314946,
    decimals: 6,
  },
  FRY3: {
    symbol: "FRY3",
    name: "FRY 3.0",
    assetId: 3612979527,
    decimals: 6,
  },
  FVPN: {
    symbol: "FVPN",
    name: "Fry dVPN Token",
    assetId: 2485198745,
    decimals: 6,
  },
};

export const ASSET_BY_ID: ReadonlyMap<number, AlgorandAssetDefinition> =
  new Map(Object.values(ALGORAND_ASSETS).map((a) => [a.assetId, a]));

export const DEFAULT_PRIMARY_INDEXER_URL = "http://ATLAS00:8190";
export const DEFAULT_PRIMARY_ALGOD_URL = "http://ATLAS00:8190";
export const DEFAULT_NODELY_INDEXER_URL = "https://mainnet-idx.algonode.cloud";
export const DEFAULT_NODELY_ALGOD_URL = "https://mainnet-api.algonode.cloud";

export const ALGOPAY_NOTE_PREFIX = "algopay:";

export function resolveAlgorandAsset(
  symbolOrId: string | number,
): AlgorandAssetDefinition | null {
  if (typeof symbolOrId === "number") {
    return ASSET_BY_ID.get(symbolOrId) ?? null;
  }
  const normalized = symbolOrId.trim().toUpperCase();
  if (normalized in ALGORAND_ASSETS) {
    return ALGORAND_ASSETS[normalized as AlgorandAssetSymbol];
  }
  if (/^\d+$/.test(normalized)) {
    return ASSET_BY_ID.get(Number(normalized)) ?? null;
  }
  return null;
}
