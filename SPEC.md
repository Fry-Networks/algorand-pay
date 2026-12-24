# Algorand Pay Protocol Specification (v1.0)

**Status:** Open Standard — Stable Draft v1.0  
**Maintainer:** Fry Networks (`Fry-Networks/algorand-pay`)  
**Schemes:** `algorand:` (ARC-26 compatible) and `algorandpay:` (Algorand Pay native)

---

## 1. Overview

Algorand Pay is an open, non-custodial URI, QR, and interactive transaction-request payment protocol for Algorand Mainnet and TestNet. It rivals Solana Pay by providing:

1. **Transfer Request URIs** (`algorand:<recipient>?...` and `algorandpay:<recipient>?...`) for direct ALGO and Algorand Standard Asset (ASA) payments.
2. **Interactive Transaction Request URIs** (`algorandpay:<https-url>` / `algorand:<https-url>`) for dynamic server-constructed unsigned transactions, atomic transaction groups, and rekeyed-wallet checkout flows.
3. **Deterministic On-Chain Verification** using exact integer base-unit arithmetic (`BigInt`), mandatory unique note tagging (`algopay:<ref>`), confirmed-round finality, atomic-group inspection, rekeyed-account awareness, and replay protection.

---

## 2. Supported Assets & Exact Base-Unit Arithmetic

All monetary quantities MUST be represented and verified in exact integer base units (`BigInt`). IEEE-754 floating-point arithmetic MUST NEVER be used for payment calculation, serialization, or settlement verification.

| Symbol | Asset Name | Mainnet ASA ID | Decimals | Base Unit |
| :--- | :--- | ---: | ---: | :--- |
| `ALGO` | Algorand Native | `0` (omitted) | `6` | microAlgos (`1 ALGO = 1_000_000`) |
| `USDC` | Circle USD Coin | `31566704` | `6` | microUSDC (`1 USDC = 1_000_000`) |
| `FRY` | FRY 2.0 | `2485314946` | `6` | microFRY (`1 FRY = 1_000_000`) |
| `FRY3` | FRY 3.0 | `3612979527` | `6` | microFRY3 (`1 FRY3 = 1_000_000`) |
| `FVPN` | Fry dVPN Token | `2485198745` | `6` | microFVPN (`1 fVPN = 1_000_000`) |

---

## 3. Transfer Request Specification

### 3.1 URI Syntax

```text
transfer-uri = scheme ":" recipient [ "?" query-params ]
scheme       = "algorand" / "algorandpay"
recipient    = 58-char uppercase RFC 4648 base32 Algorand address with valid SHA-512/256 checksum
```

### 3.2 Query Parameters

| Parameter | Required | Type | Description |
| :--- | :--- | :--- | :--- |
| `amount` | Optional (Recommended) | Non-negative base-10 integer string | Exact integer transfer amount in asset base units (microAlgos for ALGO, base units for ASA). MUST match `/^\d+$/` (no decimals, no signs, no scientific notation). |
| `amountDecimal` | Optional | Decimal string | Human-readable decimal display value (e.g. `250.00`). If both `amount` and `amountDecimal` are present, parsers MUST verify they agree exactly for the asset's decimal precision. |
| `asset` | Optional | Positive integer string | Mainnet/TestNet ASA ID. Omit or set `0` for native ALGO. |
| `reference` | Recommended | URL-safe token (`[A-Za-z0-9_-]{8,64}`) | Unique per-invoice reference identifier. Wallets MUST embed the canonical note `algopay:<reference>` (UTF-8 bytes) in the on-chain transaction `note` field. |
| `note` | Optional | UTF-8 string | Explicit on-chain transaction note. When `reference` is present, canonical note MUST equal `algopay:<reference>` (or begin with `algopay:<reference>` followed by optional `|` metadata when `memo` is appended). |
| `label` | Optional | UTF-8 string (max 128 chars) | Merchant or storefront display name (e.g. `Fry Networks Store`). |
| `message` | Optional | UTF-8 string (max 256 chars) | Human-readable item or order description (e.g. `BYOD-LICENSE x1`). |
| `memo` | Optional | UTF-8 string (max 128 chars) | Merchant correlation identifier (e.g. Order UUID). |
| `expires` | Optional | Positive integer Unix epoch seconds | Hard payment expiry deadline. Wallets SHOULD refuse signing past `expires`; verifiers MUST enforce expiry against ledger `round-time`. |
| `group` | Optional | `"required"` / `"allowed"` | Indicates whether the payment may/must be embedded inside an Algorand atomic transaction group. |
| `rekeyed` | Optional | `"allowed"` / `"reject"` | Policy for rekeyed sender accounts (`auth-addr`). Default is `"allowed"` because rekeyed accounts validly settle payments when `sender` transfers funds and the authorized signer signs the transaction. |

### 3.3 Canonical Reference Note Format

To guarantee deterministic, collision-free on-chain discovery and prevent cross-invoice substitution:

```text
note = "algopay:" + reference
```

- `reference` MUST be generated from at least 128 bits of cryptographic randomness (e.g., 16+ random bytes encoded as URL-safe base64url or hex).
- On Algorand, the transaction `note` field is stored as raw bytes (base64-encoded in Algod/Indexer JSON responses).
- Verifiers MUST decode the base64 `note` field to UTF-8 and perform exact match against `algopay:<reference>` (or exact prefix `algopay:<reference>|` if merchant memo suffixing is enabled). Substring or case-insensitive matching is FORBIDDEN.

---

## 4. Interactive Transaction Request Specification

For dynamic pricing, ASA opt-in + payment atomic groups, or server-assembled transactions:

### 4.1 URI Syntax

```text
tx-request-uri = ( "algorandpay:" / "algorand:" ) percent-encoded-https-url
```

Example:
```text
algorandpay:https%3A%2F%2Fpay.frynetworks.com%2Fv1%2Ftx%2F8f94c9d0-1b2a-4d3e-9a77-112233445566
```

Unencoded `https://` URLs MAY be accepted by lenient parsers when strictly validated as HTTPS (or HTTP only on `localhost` / `127.0.0.1` for local development).

### 4.2 Step 1 — Metadata Discovery (`GET`)

Wallet sends `GET <url>` with `Accept: application/json`.

Response (`200 OK`, CORS `Access-Control-Allow-Origin: *`):
```json
{
  "label": "Fry Networks Store",
  "icon": "https://frynetworks.com/favicon/fry-logo.svg",
  "sessionId": "8f94c9d0-1b2a-4d3e-9a77-112233445566",
  "assetId": 31566704,
  "amount": "250000000",
  "expires": 1798140000
}
```

### 4.3 Step 2 — Transaction Construction (`POST`)

Wallet sends `POST <url>` with JSON body:
```json
{
  "account": "<58-char-checksummed-algorand-sender-address>",
  "authAddr": "<optional-58-char-rekeyed-authorized-signer-address>"
}
```

Server validates `account` (and optional `authAddr`), checks session expiry and pending state, fetches live Algorand suggested params, constructs one or more unsigned canonical msgpack Algorand transactions (assigning a deterministic SHA-512/256 `"TG"` `grp` ID when `transactions.length > 1`), and responds (`200 OK`):

```json
{
  "transaction": "<base64-canonical-msgpack-unsigned-txn>",
  "transactions": ["<base64-txn-0>", "..."],
  "groupId": "<optional-base64-32-byte-group-id>",
  "message": "Fry BYOD License x1 — 250.00 USDC",
  "reference": "ap_9a8b7c6d5e4f3a2b1c0d9e8f"
}
```

Wallet MUST display the decoded recipient, asset ID, exact base-unit/decimal amount, and note to the user prior to signing and broadcasting to the Algorand network.

---

## 5. Atomic Group & Rekeyed-Wallet Rules

### 5.1 Atomic Transaction Groups (`grp`)

- Merchants MAY accept payments submitted as part of an atomic group (e.g., ASA opt-in + ASA transfer, or multi-leg swap + payment).
- When inspecting a group, the verifier MUST identify the exact payment (`pay`) or asset-transfer (`axfer`) leg whose:
  1. Receiver matches `merchantWallet`
  2. Asset matches `expectedAssetId` (`0` for `pay`, `assetId` for `axfer`)
  3. Note matches `algopay:<reference>`
  4. Amount is `>= expectedBaseUnits` (using exact `BigInt` comparison)
- Close-remainder-to (`close-remainder-to` / `close-to`) transfers MUST NOT be credited unless explicitly opted in; only primary `amount` to `receiver` counts toward settlement.

### 5.2 Rekeyed Wallets (`auth-addr`)

- Algorand natively supports rekeyed accounts where `txn.sender` holds the funds while a distinct `auth-addr` signs the transaction (`sgnr` in SignedTxn / `auth-addr` in indexer response).
- Interactive `POST` endpoints MAY accept an optional `authAddr` hint and verify it is a valid checksummed 58-character Algorand address.
- Confirmation verifiers MUST accept valid confirmed transactions from rekeyed senders (where `auth-addr` is populated on the confirmed transaction), verifying `receiver`, `assetId`, `note`, and `amount` identically to standard accounts, unless the merchant explicitly sets `allowRekeyed: false`.

---

## 6. Deterministic Confirmation & Security Invariants

A payment is considered **SETTLED** if and only if ALL of the following hold on-chain:

1. **Finality:** `confirmed-round` is a positive integer (`>= 1`). Algorand offers instant block finality with zero forks once confirmed in a round.
2. **Transaction Type & Asset:**
   - If `expectedAssetId === 0`: `tx-type === "pay"` and `payment-transaction.receiver === merchantWallet`.
   - If `expectedAssetId > 0`: `tx-type === "axfer"` and `asset-transfer-transaction.asset-id === expectedAssetId` and `asset-transfer-transaction.receiver === merchantWallet`.
3. **Exact BigInt Amount:** `BigInt(receivedAmount) >= expectedBaseUnits` (rejects short payments, negative values, and non-integer strings).
4. **Exact Reference Note:** Base64-decoded `note` strictly matches `algopay:<reference>` (or `algopay:<reference>|...`).
5. **Expiry Guard:** If `expires` is set, transaction `round-time` MUST satisfy `roundTime <= expires` (configurable grace window defaults to `0`).
6. **Replay Protection:** Every `txid` MUST be persisted with a unique constraint (`UNIQUE(txid)`) inside an atomic transaction (`BEGIN IMMEDIATE ... COMMIT`). Re-submitting an already-claimed `txid` for a different session MUST fail with `TXID_ALREADY_USED`.
7. **Node Failover:** Verifiers SHOULD query the primary self-hosted node (`ATLAS00:8190`) first and automatically fail over to a secondary public indexer/algod (e.g. Nodely `https://mainnet-idx.algonode.cloud`) on transport or `5xx` failure.
