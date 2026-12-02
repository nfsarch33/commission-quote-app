# Commission Quote App

Generates loan commission quotes from a React UI through a hardened Node/Express **Backend-for-Frontend (BFF)** to a simulated third-party vendor API, keeping the vendor API key strictly server-side.

## Quick start (3 steps)

```bash
cp .env.example .env
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Enter a loan amount (`1,000`–`10,000,000`), loan term (`1`–`360` months), and risk band (`LOW`, `MEDIUM`, `HIGH`), then click **Generate Quote**.

### Run the production build locally (Docker / Podman)

```bash
cp .env.example .env
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The BFF serves the compiled React SPA and talks to the mock vendor on an internal-only compose network.

### Verify everything

```bash
npm run ci            # lint + typecheck + 117 tests (>=95% coverage) + build + OpenAPI/AI guardrails
npm run test:mutation # automated 4-mutant security/financial/idempotency/resilience smoke gate
npm run test:e2e      # Playwright Chromium E2E against the built BFF + mock vendor
npm run codegen       # regenerate src/generated/openapi.ts from contracts/openapi.yaml
```

## How it works (plain language)

Think of the BFF as a bank teller behind glass. The browser asks the teller for a quote (`POST /api/quotes`). The teller validates the numbers, walks into the back room with the vault key (`api-key`), retries safely if the vendor hiccups using one `Idempotency-Key`, and hands back either the quote or a plain error with a reference ID. The browser never sees the vendor URL or the key.

```mermaid
flowchart LR
  Browser["Browser (React + Vite SPA)"] -->|"POST /api/quotes\n(no api-key)"| BFF["Node/Express BFF\nValidate · Retry · Breaker · EMF"]
  BFF -->|"POST /v1/commission-quotes\napi-key + Idempotency-Key + traceparent"| Vendor["Third-Party Vendor API\n(Mock locally)"]
```

Interactive offline diagram: open [`docs/architecture.html`](docs/architecture.html) in any browser. Full Mermaid topology, sequence, circuit-breaker, and AWS deployment diagrams live in [`docs/architecture.md`](docs/architecture.md).

## Core brief vs. production foundation

To keep the 4-hour core easy to read and extend during pair programming while still demonstrating production readiness, the repository is layered cleanly:

| Layer | What is included | Where |
|---|---|---|
| **Core solution** | Shared Zod 4 contract, React quote form with AUD formatting & retry, Express BFF holding `api-key`, retry/timeout/idempotency, mock vendor with integer half-up pricing and chaos simulation | `src/shared/`, `src/web/`, `src/bff/`, `src/vendor/` |
| **Hardening & resilience** | Circuit breaker (injected clock), whole-call deadline, `redirect: 'error'` anti-exfiltration, stalled-body timeout classification, failed-body cancellation, single-flight `409`/`422` bounded idempotency, client-disconnect abort, security & `no-store` headers, graceful shutdown | `src/bff/circuitBreaker.ts`, `src/bff/vendorClient.ts`, `src/vendor/app.ts` |
| **Observability & operability** | `x-request-id` + W3C `traceparent` propagation, structured JSON access logs, CloudWatch Embedded Metric Format (`LOG_FORMAT=emf`), `/healthz` (liveness) & `/readyz` (readiness), runbook & ADRs | `src/bff/correlation.ts`, `src/bff/telemetry.ts`, `docs/operations.md`, `docs/decisions.md` |
| **Quality & CI/CD** | Canonical OpenAPI 3.1 contract (`contracts/openapi.yaml`) with `openapi-typescript` codegen + Zod 4 JSON-Schema drift tests, 117 unit/integration tests enforcing **95 %** lines/statements/functions/branches, automated CI mutation gate (4/4 killed), anti-shortcut & bundle-leak guardrails, 3 Playwright Chromium E2E tests, SHA-pinned GitHub Actions (`ci.yml`, `codeql.yml`, `release.yml`), Trivy/Gitleaks/Hadolint/actionlint, Dependabot | `contracts/`, `scripts/`, `.github/workflows/`, `e2e/`, `vitest.config.ts` |
| **Cloud infrastructure (AWS)** | Multi-stage non-root Alpine image, `docker-compose.yml`, Terraform stack (ECS Fargate, TLS 1.3 ALB, KMS-encrypted Secrets Manager/Logs/SNS, EMF alarms & dashboard, EKS mapping) — validated only, never auto-applied | `Dockerfile`, `docker-compose.yml`, `infra/` |

## API error contract

Every non-2xx response from the BFF returns `{ "error": { "code", "message", "requestId", "details"? } }` with `Cache-Control: no-store` and `x-request-id` / `traceparent` headers:

| HTTP | Code | Cause | Retried by BFF? |
|---:|---|---|---|
| `400` | `VALIDATION_ERROR` | Payload fails shared Zod schema (`details` lists fields) | No |
| `400` | `BAD_JSON` | Malformed JSON request body | No |
| `404` | `NOT_FOUND` | Unknown API route (JSON, never HTML) | No |
| `405` | `METHOD_NOT_ALLOWED` | Wrong HTTP verb (`Allow` header included) | No |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds `10kb` | No |
| `502` | `UPSTREAM_ERROR` | Vendor rejected with non-transient 4xx (e.g. bad key; cause logged server-side only) | No |
| `502` | `UPSTREAM_BAD_RESPONSE` | Vendor returned 200 violating the contract | No |
| `503` | `UPSTREAM_UNAVAILABLE` | Vendor 5xx / 408 / 409 / 429 / network failure after all attempts (`Retry-After` set) | Yes |
| `503` | `UPSTREAM_CIRCUIT_OPEN` | Circuit breaker open after consecutive vendor failures (`Retry-After` set) | Fast-fail |
| `504` | `UPSTREAM_TIMEOUT` | Vendor exceeded per-attempt timeout or stalled mid-body on all attempts | Yes |
| `500` | `INTERNAL_ERROR` | Unexpected BFF error (no stack trace sent to browser) | No |

## Project layout

```text
src/
  shared/     quote.ts, errors.ts             Shared Zod 4 contract and error types
  bff/        app.ts, vendorClient.ts,        BFF server, circuit breaker, W3C traceparent,
              circuitBreaker.ts, config.ts,   CloudWatch EMF telemetry, graceful shutdown
              correlation.ts, telemetry.ts,
              errors.ts, server.ts
  vendor/     app.ts, auth.ts, pricing.ts,    Mock vendor: constant-time SHA-256 auth,
              config.ts, server.ts            integer basis-points pricing, bounded 409/422 idempotency
  web/        App.tsx, QuoteForm.tsx,         React 18 + Vite 6 UI: blur/submit validation,
              ErrorBoundary.tsx, api.ts,      15s client timeout, error boundary, AUD formatting
              main.tsx, styles.css
e2e/          quote.spec.ts                   Playwright Chromium E2E against built BFF + vendor
infra/        *.tf, example.tfvars, README.md AWS ECS Fargate + ALB + Secrets Manager + CloudWatch
docs/         architecture.md, architecture.html, operations.md, decisions.md
```

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — system topology, sequence diagram, circuit breaker states, AWS deployment map.
- [`docs/architecture.html`](docs/architecture.html) — interactive offline diagram viewer (light/dark, path highlighting).
- [`docs/operations.md`](docs/operations.md) — configuration, probes, CloudWatch EMF queries, alarm runbook, secret rotation.
- [`docs/decisions.md`](docs/decisions.md) — concise ADRs explaining every trade-off.
- [`infra/README.md`](infra/README.md) — Terraform assumptions, offline validation commands, and ECS-to-EKS mapping.

## With more time

- Staff authentication (SSO / OIDC) and per-user rate limiting on `/api/quotes`.
- Shared Redis/DynamoDB idempotency store and distributed circuit breaker state across BFF replicas.
- Contract tests (Pact / OpenAPI) against the real vendor once available, plus quote persistence and history.
- Dual-key secret rotation window in the vendor and OTLP collector integration alongside EMF.

## How I used AI

I used AI coding assistants as a design, review, and implementation partner across two passes:

1. **Initial vertical slice:** drafted the shared contract, mock vendor, Express BFF, React UI, and initial test suite.
2. **Independent security/resilience review and production hardening:** ran a red-team pass (which caught stalled-body timeout misclassification, overlapping `Idempotency-Key` race conditions, unbounded replay memory, redirect `api-key` forwarding, and vulnerable transitive packages), enforced a 95 % coverage gate with mutation testing, added Playwright E2E, containerisation, SHA-pinned CI/CD, and offline-validated AWS Terraform.

I directed the architecture and boundaries, reviewed every file, verified all tests, builds, container checks, and security scans locally, and can walk through and extend any module live.
