export interface WalletDeepLinks {
  pera: string;
  defly: string;
  lute: string;
  kibisis: string;
  universal: string;
}

const VALID_ALGORAND_URI_RE = /^(?:algorand|algorandpay):/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validates that the URI begins strictly with `algorand:` or `algorandpay:`
 * and contains no control characters, then strips the leading scheme (and optional `//`)
 * so wallet-specific schemes wrap the canonical ARC-26 / Algorand Pay payload safely.
 */
function assertValidAlgorandUri(uri: string): string {
  if (
    typeof uri !== "string" ||
    CONTROL_CHAR_RE.test(uri) ||
    !VALID_ALGORAND_URI_RE.test(uri.trim())
  ) {
    throw new Error(
      'Algorand Pay URI must start with "algorand:" or "algorandpay:" and contain no control characters.',
    );
  }
  return uri.trim();
}

function stripScheme(uri: string): string {
  const valid = assertValidAlgorandUri(uri);
  const idx = valid.indexOf(":");
  const body = valid.slice(idx + 1);
  return body.startsWith("//") ? body.slice(2) : body;
}

export function buildPeraDeepLink(algorandPayUri: string): string {
  return `perawallet://${stripScheme(algorandPayUri)}`;
}

export function buildDeflyDeepLink(algorandPayUri: string): string {
  return `defly://${stripScheme(algorandPayUri)}`;
}

export function buildLuteDeepLink(algorandPayUri: string): string {
  const valid = assertValidAlgorandUri(algorandPayUri);
  return `https://lute.app/pay?uri=${encodeURIComponent(valid)}`;
}

export function buildKibisisDeepLink(algorandPayUri: string): string {
  const valid = assertValidAlgorandUri(algorandPayUri);
  return `kibisis://pay?uri=${encodeURIComponent(valid)}`;
}

export function buildWalletDeepLinks(algorandPayUri: string): WalletDeepLinks {
  const valid = assertValidAlgorandUri(algorandPayUri);
  return {
    pera: buildPeraDeepLink(valid),
    defly: buildDeflyDeepLink(valid),
    lute: buildLuteDeepLink(valid),
    kibisis: buildKibisisDeepLink(valid),
    universal: valid,
  };
}
