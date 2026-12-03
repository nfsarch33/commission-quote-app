# Commission Quote App (TypeScript · Express 5 · React 18)

[![CI](https://github.com/nfsarch33/commission-quote-app/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/ci.yml)
[![CodeQL](https://github.com/nfsarch33/commission-quote-app/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/codeql.yml)
[![Release](https://github.com/nfsarch33/commission-quote-app/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/nfsarch33/commission-quote-app/actions/workflows/release.yml)

Generates loan commission quotes from a React 18 UI through a hardened Node 24 / Express 5 **Backend-for-Frontend (BFF)** to a third-party vendor API, keeping the vendor API key strictly server-side.

> **Companion implementation (same OpenAPI 3.1 contract):** also implemented in **Python 3.12 (FastAPI + Pydantic v2) + Next.js 16 (React 19)** at [`nfsarch33/commission-quote-app-python-next`](https://github.com/nfsarch33/commission-quote-app-python-next) — sharing the identical [`contracts/openapi.yaml`](contracts/openapi.yaml) spec, resilience invariants, ≥95 % coverage floor, AI-coding CI guardrails, and AWS ECS Fargate Terraform architecture.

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
npm run ci            # lint + typecheck + 117 tests (>=95% all 4 metrics) + build + OpenAPI/AI guardrails
npm run test:mutation # 4-mutant security/financial/idempotency/resilience smoke gate
npm run test:e2e      # 3 Playwright Chromium E2E tests against built BFF + mock vendor
npm run codegen       # regenerate src/generated/openapi.ts from contracts/openapi.yaml
```

## How it works (ELI5)

**What it does:** Turns three loan inputs into an exact commission quote without ever sending the vendor's secret API key to the browser.

**The analogy:** Picture a **bank teller behind bulletproof glass**.

1. **You (the browser)** slide a loan slip under the glass (`POST /api/quotes`). You never see the vault key.
2. **The teller (the BFF)** checks the numbers against the shared rulebook (`contracts/openapi.yaml` + Zod 4) before walking away.
3. **The teller steps into the back room** with the vault key (`api-key`) and asks the **pricing desk (Vendor API)** for a quote.
4. **If the pricing desk hiccups or stalls**, the teller retries up to twice using the same ticket number (`Idempotency-Key`) so you are never quoted twice. Five straight failures trip a 10-second circuit breaker.
5. **The teller slides back the quote** (or a plain-English error with a reference ID) and logs metrics for operators.

**Why it matters:** A leaked browser bundle exposes zero secrets, slow vendor calls never cause duplicate quotes, and bad vendor outages fail fast instead of hanging the UI.

```mermaid
flowchart LR
  Browser["Browser (React + Vite SPA)"] -->|"POST /api/quotes\n(no api-key)"| BFF["Node/Express BFF\nValidate · Retry · Breaker · EMF"]
  BFF -->|"POST /v1/commission-quotes\napi-key + Idempotency-Key + traceparent"| Vendor["Third-Party Vendor API\n(Mock locally)"]
```

Full Mermaid diagrams (topology, sequence, circuit breaker, AWS ECS Fargate): [`docs/architecture.md`](docs/architecture.md) · Interactive viewer: [`docs/architecture.html`](docs/architecture.html).

## How this repo was built (7-stage TDD history)

Run `git log --oneline --reverse` to inspect each verifiable stage in order:

1. **Designs & architecture** — diagrams, interactive HTML viewer, ADRs, and operations runbook.
2. **Contract (API)** — canonical OpenAPI 3.1.0 spec (`contracts/openapi.yaml`), generated TS types, and shared Zod 4 schemas.
3. **Stubs, servers & mocks** — compilable BFF, mock vendor, and React shell stubs (`tsc --noEmit` green).
4. **Tests (TDD RED)** — contract, vendor, BFF, circuit breaker, and UI tests written before implementation (proven failing against stubs).
5. **Implementation (TDD GREEN)** — full hardened vendor, BFF, and React UI passing **117/117** tests at **≥95 %** coverage.
6. **Test validation & CI/CD** — Playwright E2E, multi-stage Docker, AWS Terraform, AI guardrails, 4-mutant gate, CodeQL, and SHA-pinned Actions.
7. **Bug fixes & doc polish** — runtime container CVE/UID hardening, live CI/Release/CodeQL fixes, Mermaid/SVG diagram fixes, ADR-009, and ELI5 / ADHD-friendly documentation.

## Architecture layers & quality bar

| Layer | What is included | Where |
|---|---|---|
| **Contract-first core** | OpenAPI 3.1.0 spec, `openapi-typescript` codegen, shared Zod 4 schema & error contract, integer basis-points half-up pricing | `contracts/`, `src/generated/`, `src/shared/` |
| **Hardening & resilience** | Circuit breaker (injected clock), 8 s whole-call budget, `redirect: 'error'`, stalled-body timeout, `409`/`422` bounded LRU idempotency, security + `no-store` headers, graceful shutdown | `src/bff/`, `src/vendor/` |
| **Observability** | `x-request-id` + W3C `traceparent`, structured JSON logs, CloudWatch EMF (`LOG_FORMAT=emf`), `/healthz` & `/readyz` | `src/bff/correlation.ts`, `src/bff/telemetry.ts`, `docs/operations.md` |
| **Quality & AI CI gates** | **117 tests** (**≥95 %** lines/statements/functions/branches), `scripts/guardrails.mjs` (codegen drift, anti-shortcut, bundle secret scan), `scripts/mutation-gate.mjs` (**4/4 killed**), 3 Chromium E2E, SHA-pinned CI + CodeQL + Trivy + Gitleaks | `scripts/`, `.github/workflows/`, `e2e/`, `vitest.config.ts` |
| **Cloud infra (AWS)** | Multi-stage non-root Alpine image, `docker-compose.yml`, offline-validated ECS Fargate + TLS 1.3 ALB + KMS Secrets/Logs + EMF alarms Terraform | `Dockerfile`, `docker-compose.yml`, `infra/` |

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
  vendor/     app.ts, auth.ts, pricing.ts,    Mock vendor: constant-time SHA-256 auth,
              config.ts, server.ts            integer basis-points pricing, bounded 409/422 idempotency
  web/        App.tsx, QuoteForm.tsx,         React 18 + Vite 6 UI: blur/submit validation,
              ErrorBoundary.tsx, api.ts,      15s client timeout, error boundary, AUD formatting
              main.tsx, styles.css
e2e/          quote.spec.ts                   Playwright Chromium E2E against built BFF + vendor
infra/        *.tf, example.tfvars, README.md AWS ECS Fargate + ALB + Secrets Manager + CloudWatch
docs/         architecture.md, architecture.html, operations.md, decisions.md
```

## With more time

- Staff authentication (SSO / OIDC) and per-user rate limiting on `/api/quotes`.
- Shared Redis/DynamoDB idempotency store and distributed circuit breaker across BFF replicas.
- Consumer-driven Pact contract tests against the real third-party vendor, plus quote persistence.
- Dual-key secret rotation window and OTLP collector integration alongside CloudWatch EMF.

## How I used AI

I used AI coding assistants as a design, TDD, and verification partner across two passes:

1. **Contract-first vertical slice:** defined the OpenAPI 3.1 contract, shared Zod schemas, stubs, failing TDD tests, and initial working implementation.
2. **Independent security/resilience audit and hardening:** ran a red-team pass (catching stalled-body timeout misclassification, overlapping `Idempotency-Key` races, unbounded replay memory, redirect `api-key` forwarding, and vulnerable transitive packages), enforced a 95 % coverage gate, added automated AI-coding guardrails, mutation testing, Playwright E2E, SHA-pinned CI/CD, CodeQL, and offline-validated AWS Terraform.

I directed the architecture and boundaries, verified every test, build, container check, and security scan locally, and own every line of code.
