export interface WalletDeepLinks {
  pera: string;
  defly: string;
  lute: string;
  kibisis: string;
  universal: string;
}

/**
 * Strips the leading `algorand:` or `algorandpay:` scheme (and optional `//`)
 * so wallet-specific schemes wrap the canonical ARC-26 / Algorand Pay payload cleanly.
 */
function stripScheme(uri: string): string {
  const idx = uri.indexOf(":");
  if (idx < 0) return uri;
  const body = uri.slice(idx + 1);
  return body.startsWith("//") ? body.slice(2) : body;
}

export function buildPeraDeepLink(algorandPayUri: string): string {
  return `perawallet://${stripScheme(algorandPayUri)}`;
}

export function buildDeflyDeepLink(algorandPayUri: string): string {
  return `defly://${stripScheme(algorandPayUri)}`;
}

export function buildLuteDeepLink(algorandPayUri: string): string {
  return `https://lute.app/pay?uri=${encodeURIComponent(algorandPayUri)}`;
}

export function buildKibisisDeepLink(algorandPayUri: string): string {
  return `kibisis://pay?uri=${encodeURIComponent(algorandPayUri)}`;
}

export function buildWalletDeepLinks(algorandPayUri: string): WalletDeepLinks {
  return {
    pera: buildPeraDeepLink(algorandPayUri),
    defly: buildDeflyDeepLink(algorandPayUri),
    lute: buildLuteDeepLink(algorandPayUri),
    kibisis: buildKibisisDeepLink(algorandPayUri),
    universal: algorandPayUri,
  };
}
