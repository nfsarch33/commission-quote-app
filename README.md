# Commission Quote App (TypeScript · Express 5 · React 18)

[![CI](https://github.com/nfsarch33/commission-quote-app/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/ci.yml)
[![CodeQL](https://github.com/nfsarch33/commission-quote-app/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/codeql.yml)
[![Release](https://github.com/nfsarch33/commission-quote-app/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/release.yml)

Generates loan commission quotes from a React 18 UI through a Node 24 / Express 5 **Backend-for-Frontend (BFF)** to a simulated third-party vendor API, keeping the vendor API key strictly server-side.

## Start here (pick one)

1. **Run it in 60 seconds:** copy `.env.example`, run `npm ci && npm run dev`, open [http://localhost:5173](http://localhost:5173).
2. **Verify everything locally:** run `npm run ci && npm run test:mutation && npm run test:e2e`.
3. **See how it works visually:** open [`docs/architecture.html`](docs/architecture.html) in any browser (offline, interactive).
4. **Operate or triage it:** read [`docs/operations.md`](docs/operations.md).
5. **Check why choices were made:** read [`docs/decisions.md`](docs/decisions.md) (ADR-001 to ADR-009).

## Quick start (3 steps, ~1 minute)

```bash
cp .env.example .env
npm ci
npm run dev
```

1. Open [http://localhost:5173](http://localhost:5173).
2. Enter a loan amount (`1,000`–`10,000,000`), term (`1`–`360` months), and risk band (`LOW`, `MEDIUM`, `HIGH`).
3. Click **Generate Quote** — you get an AUD commission quote plus a request reference ID.

### Run the production container locally (Docker / Podman)

```bash
cp .env.example .env
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The BFF serves the built React app and talks to the mock vendor over an internal-only compose network.

### Verify all quality gates

```bash
npm run ci            # lint + typecheck + 117 tests (95.05% branches / 99.24% lines) + build + guardrails
npm run test:mutation # 4-mutant security/financial/idempotency/resilience smoke gate
npm run test:e2e      # 3 Playwright Chromium E2E tests against built BFF + mock vendor
npm run codegen       # regenerate src/generated/openapi.ts from contracts/openapi.yaml
```

## How it works (plain English)

**What it does:** Turns three loan inputs into an exact commission quote without ever sending the vendor's secret API key to the browser.

**The analogy:** Picture a **bank teller behind bulletproof glass**.

1. **You (the browser)** slide a loan slip under the glass (`POST /api/quotes`). You never see the vault key.
2. **The teller (the BFF)** checks the numbers against the shared rulebook (`contracts/openapi.yaml` + Zod 4) before walking away.
3. **The teller steps into the back room** with the vault key (`api-key`) and asks the **pricing desk (Vendor API)** for a quote.
4. **If the pricing desk hiccups or stalls**, the BFF's own retries (up to 2) reuse one `Idempotency-Key` so retries of the same server call do not double-quote (clicking **Try again** in the UI starts a new request with a fresh key). Five straight vendor failures trip a 10-second circuit breaker.
5. **The teller slides back the quote** (or a plain-English error with a reference ID) and logs structured telemetry.

**Why it matters:** A leaked browser bundle exposes zero secrets, BFF retries reuse one `Idempotency-Key`, and sustained vendor outages fail fast instead of hanging the UI.

```mermaid
flowchart LR
  Browser["Browser (React + Vite SPA)"] -->|"POST /api/quotes\n(no api-key)"| BFF["Node/Express BFF\nValidate · Retry · Breaker · EMF"]
  BFF -->|"POST /v1/commission-quotes\napi-key + Idempotency-Key + traceparent"| Vendor["Third-Party Vendor API\n(Mock locally)"]
```

Full Mermaid diagrams (topology, sequence, circuit breaker, AWS ECS Fargate): [`docs/architecture.md`](docs/architecture.md) · Interactive viewer: [`docs/architecture.html`](docs/architecture.html).

## Beyond the brief

The core take-home is the React quote form (`src/web/`), the Express BFF holding `api-key` (`src/bff/`), the mock vendor (`src/vendor/`), the shared contract (`src/shared/`), and the core tests.

To show how the same core extends toward production, the repository also includes optional extras that sit outside the 4-hour brief:

- **AWS Terraform (`infra/`, ~1,065 lines):** ECS Fargate, TLS 1.3 ALB, KMS-encrypted Secrets Manager/Logs, and CloudWatch alarms — validated offline only, never deployed.
- **Release & SAST workflows:** `.github/workflows/release.yml` (GHCR container publish) and `.github/workflows/codeql.yml`.
- **AI-coding CI checks:** `scripts/guardrails.mjs` (OpenAPI drift, anti-shortcut, built-bundle secret scan) and `scripts/mutation-gate.mjs` (4 targeted mutants).
- **Operational hardening:** in-memory circuit breaker (`src/bff/circuitBreaker.ts`) and CloudWatch EMF metrics (`src/bff/telemetry.ts`).

## Repository history and structure

The work was built iteratively with AI assistance, then reorganised into reviewable stages (design, contract, stubs, tests, implementation, CI, and follow-up fixes). The stage commits show the structure of the codebase, not the chronological order the work was originally done in. The original iteration is preserved in closed PR #1.

1. **Designs & architecture** — diagrams, interactive HTML viewer, ADRs, and operations runbook.
2. **Contract (API)** — OpenAPI 3.1.0 spec (`contracts/openapi.yaml`), generated TS types, and shared Zod 4 schemas.
3. **Stubs & server shells** — compilable BFF, mock vendor, and React shell interfaces.
4. **Test suites** — contract, vendor, BFF, circuit breaker, and UI tests.
5. **Implementation** — hardened mock vendor, BFF resilience layer, and React UI.
6. **Validation & CI/CD** — Playwright E2E, Docker, AWS Terraform, guardrails, mutation gate, CodeQL, and SHA-pinned Actions.
7. **Fixes & plain-English docs** — runtime container CVE/UID hardening, CI/CodeQL/diagram fixes, client-abort breaker fix, local-only `/readyz`, dead config cleanup, ADR-009, and plain-English documentation.

## Architecture layers & verified checks

| Layer | Verified result | Where |
|---|---|---|
| **Contract-first core** | OpenAPI 3.1.0 spec, `openapi-typescript` codegen, shared Zod 4 schema & error contract, integer basis-points half-up pricing | `contracts/`, `src/generated/`, `src/shared/` |
| **Hardening & resilience** | Circuit breaker (client disconnects excluded), 8 s whole-call budget, `redirect: 'error'`, stalled-body timeout, `409`/`422` bounded LRU idempotency, security + `no-store` headers, local-only `/readyz`, graceful shutdown | `src/bff/`, `src/vendor/` |
| **Observability** | `x-request-id` + W3C `traceparent`, structured JSON logs, CloudWatch EMF (`LOG_FORMAT=emf`), `/healthz` & `/readyz` | `src/bff/correlation.ts`, `src/bff/telemetry.ts`, `docs/operations.md` |
| **Quality & CI gates** | **117 tests** (**97.99 %** stmts / **95.05 %** branches / **96.12 %** funcs / **99.24 %** lines; 95 % gate), `scripts/guardrails.mjs`, `scripts/mutation-gate.mjs` (**4/4 killed**), **3/3** Chromium E2E, SHA-pinned CI + CodeQL + Trivy + Gitleaks | `scripts/`, `.github/workflows/`, `e2e/`, `vitest.config.ts` |
| **Cloud infra (AWS)** | Multi-stage non-root Alpine image (`1000:1000`), `docker-compose.yml`, offline-validated ECS Fargate + TLS 1.3 ALB + KMS Secrets/Logs + EMF alarms Terraform | `Dockerfile`, `docker-compose.yml`, `infra/` |

## API error contract

Every non-2xx response returns `{ "error": { "code", "message", "requestId", "details"? } }` with `Cache-Control: no-store`, `x-request-id`, and `traceparent`:

| HTTP | Code | Cause | Retried by BFF? |
|---:|---|---|---|
| `400` | `VALIDATION_ERROR` / `BAD_JSON` | Payload fails shared Zod 4 schema (`details` per field) or malformed JSON | No |
| `404` / `405` | `NOT_FOUND` / `METHOD_NOT_ALLOWED` | Unknown API route or wrong HTTP verb (`Allow` header set) | No |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds `10kb` | No |
| `502` | `UPSTREAM_ERROR` / `UPSTREAM_BAD_RESPONSE` | Non-transient vendor 4xx (e.g. bad key) or invalid 200 payload | No |
| `503` | `UPSTREAM_UNAVAILABLE` / `UPSTREAM_CIRCUIT_OPEN` | Transient vendor failure or open circuit breaker (`Retry-After` set) | Yes / Fast-fail |
| `504` | `UPSTREAM_TIMEOUT` | Vendor exceeded 2 s per-attempt timeout or stalled mid-body | Yes |
| `500` | `INTERNAL_ERROR` | Unexpected BFF error (no stack trace sent to browser) | No |

## Project layout

```text
contracts/    openapi.yaml                    Canonical OpenAPI 3.1.0 API & error contract
scripts/      guardrails.mjs,                 Codegen drift, anti-shortcut, secret-boundary scan,
              mutation-gate.mjs               and automated 4-mutant CI smoke gate
src/
  generated/  openapi.ts                      Generated from contracts/openapi.yaml (never hand-edited)
  shared/     quote.ts, errors.ts             Shared Zod 4 contract, error types & parity tests
  bff/        app.ts, vendorClient.ts,        BFF server, circuit breaker, W3C traceparent,
              circuitBreaker.ts, config.ts,   CloudWatch EMF telemetry, graceful shutdown
              correlation.ts, telemetry.ts,
              errors.ts, server.ts
  vendor/     app.ts, auth.ts, pricing.ts,    Mock vendor: constant-time HMAC-SHA256 auth,
              config.ts, server.ts            integer basis-points pricing, bounded 409/422 idempotency
  web/        App.tsx, QuoteForm.tsx,         React 18 + Vite 6 UI: blur/submit validation,
              ErrorBoundary.tsx, api.ts,      15s client timeout, error boundary, AUD formatting
              main.tsx, styles.css
e2e/          quote.spec.ts                   Playwright Chromium E2E against built BFF + vendor
infra/        *.tf, example.tfvars, README.md AWS ECS Fargate + ALB + Secrets Manager + CloudWatch
docs/         architecture.md, architecture.html, operations.md, decisions.md
```

## With more time

- Browser-originated `Idempotency-Key` passed through the BFF so manual **Try again** clicks also share the same key.
- Staff authentication (SSO / OIDC) and per-user rate limiting on `/api/quotes`.
- Shared Redis/DynamoDB idempotency store and distributed circuit breaker across BFF replicas.
- Consumer-driven Pact contract tests against the real third-party vendor, plus quote persistence.

<!-- FOUNDER: confirm or edit before sending -->
## How I used AI

AI coding agents wrote most of the application code, tests, CI workflows, Terraform configuration, and documentation under my direction. I set the architecture boundaries (BFF credential isolation, shared OpenAPI 3.1 contract, retry/timeout/idempotency rules, and 95 % test coverage), prompted independent security and code reviews, and reviewed the resulting trade-offs and diffs. Everything listed under **Beyond the brief** (AWS Terraform, GHCR release workflow, CodeQL, guardrail/mutation scripts, circuit breaker, and CloudWatch EMF) was added with AI assistance to illustrate production patterns beyond the core 4-hour ask.

---

*Companion implementation: a Python FastAPI + Next.js version sharing the same OpenAPI 3.1 contract lives at [`nfsarch33/commission-quote-app-python-next`](https://github.com/nfsarch33/commission-quote-app-python-next).*
