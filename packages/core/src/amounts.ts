const DECIMAL_RE = /^\d+(?:\.\d+)?$/;

function pow10BigInt(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 19) {
    throw new Error("decimals must be an integer between 0 and 19.");
  }
  return 10n ** BigInt(decimals);
}

/**
 * Parses a non-negative decimal string into exact integer base units (BigInt).
 * Zero IEEE-754 floating point arithmetic is ever used.
 */
export function parseDecimalToBaseUnits(
  decimalStr: string,
  decimals = 6,
): bigint {
  if (typeof decimalStr !== "string") {
    throw new Error("Amount must be a decimal string.");
  }
  const trimmed = decimalStr.trim();
  if (!DECIMAL_RE.test(trimmed)) {
    throw new Error(`Invalid non-negative decimal amount: "${decimalStr}".`);
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > decimals) {
    throw new Error(
      `Amount "${decimalStr}" exceeds maximum precision of ${decimals} decimal places.`,
    );
  }
  const scale = pow10BigInt(decimals);
  const paddedFrac = fracPart.padEnd(decimals, "0");
  const wholeBig = BigInt(wholePart!);
  const fracBig = paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n;
  return wholeBig * scale + fracBig;
}

/**
 * Formats exact BigInt base units into a fixed-precision decimal string.
 */
export function formatBaseUnitsToDecimal(
  baseUnits: bigint,
  decimals = 6,
): string {
  if (baseUnits < 0n) {
    throw new Error("Base units cannot be negative.");
  }
  if (decimals === 0) {
    return baseUnits.toString();
  }
  const scale = pow10BigInt(decimals);
  const whole = baseUnits / scale;
  const frac = (baseUnits % scale).toString().padStart(decimals, "0");
  return `${whole.toString()}.${frac}`;
}

export interface UsdToAssetQuoteInput {
  /** Total invoice value in micro-USD (1 USD = 1_000_000n). */
  usdMicro: bigint;
  /** Asset price in micro-USD per 1 whole token (e.g. $0.25 = 250_000n; $1.00 = 1_000_000n). */
  assetPriceUsdMicro: bigint;
  /** Token decimals (6 for ALGO, USDC, FRY, FRY3, FVPN). */
  assetDecimals: number;
}

/**
 * Computes exact asset base units required to cover `usdMicro`, rounding UP (ceiling)
 * so the merchant is never short-paid by sub-unit truncation.
 */
export function usdMicroToAssetBaseUnits(input: UsdToAssetQuoteInput): bigint {
  const { usdMicro, assetPriceUsdMicro, assetDecimals } = input;
  if (usdMicro <= 0n) {
    throw new Error("usdMicro must be greater than zero.");
  }
  if (assetPriceUsdMicro <= 0n) {
    throw new Error("assetPriceUsdMicro must be greater than zero.");
  }
  const scale = pow10BigInt(assetDecimals);
  const numerator = usdMicro * scale;
  // Ceiling integer division: (numerator + denom - 1n) / denom
  return (numerator + assetPriceUsdMicro - 1n) / assetPriceUsdMicro;
}
