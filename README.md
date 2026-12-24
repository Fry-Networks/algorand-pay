# Algorand Pay (`Fry-Networks/algorand-pay`)

Open-standard TypeScript monorepo implementing the **Algorand Pay** URI, QR, transaction-request, React checkout, and merchant payment gateway protocol for ALGO and Algorand Standard Assets (ASAs) including **FRY 2.0 (`2485314946`)**, **FRY 3.0 (`3612979527`)**, **fVPN (`2485198745`)**, and **USDC (`31566704`)**.

## Packages & Services

- [`SPEC.md`](./SPEC.md) — Canonical `algorand:` / `algorandpay:` transfer-request & interactive transaction-request specification.
- [`packages/core`](./packages/core) (`@frynetworks/algorand-pay-core`) — URI encode/parse/validate, QR SVG/data-URL generator, canonical msgpack ALGO/ASA/atomic-group/rekeyed transaction builder, deterministic BigInt confirmation watcher (`ATLAS00:8190` primary + Nodely fallback).
- [`packages/react`](./packages/react) (`@frynetworks/algorand-pay-react`) — Drop-in React/Web checkout button, QR modal, deep-link builders for Pera, Defly, Lute, and Kibisis, live SSE/polling status hook.
- [`services/gateway`](./services/gateway) (`@frynetworks/algorand-pay-gateway`) — Containerized Express/TS merchant payment gateway (`:3097`), quote lock & expiry guard, SSE confirmation stream, HMAC-SHA256 signed merchant webhooks, SQLite idempotent settlement ledger.

## Development

```bash
npm install
npm run build
npm test
```

## Gateway Docker Deployment (Port `3097`)

```bash
cd services/gateway
docker compose up -d --build
```
