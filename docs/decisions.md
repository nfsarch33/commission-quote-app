# Architecture Decision Records

> **TL;DR (index):** Every major engineering choice — credential isolation (001), single-layer retry & breaker (002), redirect/HTTPS safety (003), bounded idempotency (004), exact integer money math (005), RFC 9110 error codes (006), decoupled liveness (007), CloudWatch EMF (008), and OpenAPI 3.1 contract-first + AI CI gates (009).

## ADR-001: Keep the vendor API key strictly in a Backend-for-Frontend (BFF)

- **Context:** The vendor requires a static `api-key` header. Shipping credentials in a browser bundle exposes them to every user and network proxy.
- **Decision:** Route all browser calls to same-origin `POST /api/quotes` on the BFF, which holds `VENDOR_API_KEY` server-side and forwards requests to the vendor.
- **Consequences:** Matches RFC 10017 (OAuth 2.0 for Browser-Based Applications, BCP 212) credential isolation and gives one server-side control plane for validation, retries, circuit breaking, and telemetry.

## ADR-002: Single-layer retry with one `Idempotency-Key`, whole-call budget, and circuit breaker

- **Context:** Retrying at both browser and server layers multiplies load during vendor outages ("retry storms"). Retrying without idempotency risks duplicate quotes if a slow attempt actually succeeded.
- **Decision:** Retries happen only in `src/bff/vendorClient.ts` (2 retries, 2 s per-attempt timeout, 8 s whole-call budget, exponential backoff 200/400 ms + jitter, honoring `Retry-After` up to 2 s, one UUID v4 `Idempotency-Key` per user request). Consecutive transient failures trip a 5-failure / 10 s circuit breaker. The browser never auto-retries; it surfaces a **Try again** button.
- **Consequences:** Bounded worst-case latency and bounded vendor load under outages.

## ADR-003: Reject redirects (`redirect: 'error'`) and require HTTPS in production

- **Context:** Node's `fetch` (undici) follows redirects by default and can forward custom headers (`api-key`) across cross-origin redirects. Plain `http://` exposes the key on the wire.
- **Decision:** Set `redirect: 'error'` on all vendor fetches and reject non-`https://` `VENDOR_BASE_URL` when `NODE_ENV=production` unless `ALLOW_INSECURE_VENDOR_URL=true` is explicitly opted in.
- **Consequences:** Eliminates credential exfiltration via redirect chains and prevents accidental plaintext deployments.

## ADR-004: IETF draft-09 idempotency semantics in the mock vendor (`200` / `409` / `422`)

- **Context:** When the BFF times out at 2 s during the vendor's 3 s slow path, retry #2 arrives while attempt #1 is still running. A naive check-then-act map produces duplicate quotes with different `quoteId`s.
- **Decision:** Track in-flight keys before `await sleep(...)` and store completed quotes in a bounded LRU map (`IDEMPOTENCY_MAX_ENTRIES`, default `10000`). Return `409 IDEMPOTENCY_KEY_IN_PROGRESS` for overlapping identical requests (retried by BFF), `422 IDEMPOTENCY_KEY_REUSED` if reused with different inputs, and never cache 5xx failures.
- **Consequences:** Eliminates both the concurrent duplicate-quote race and unbounded memory growth.

## ADR-005: Integer cents × basis points half-up pricing

- **Context:** IEEE-754 floating point drifts on rates such as `0.0065` (`Math.round(1030 * 0.0065 * 100) / 100` yields `6.69` instead of `6.70`).
- **Decision:** Convert `loanAmount` to integer cents, store rates in basis points (`50`, `65`, `80`), compute `Math.floor((amountCents * bps + 5_000) / 10_000)`, and divide by `100`.
- **Consequences:** Exact half-up rounding to the cent with zero external decimal libraries.

## ADR-006: HTTP status mapping per RFC 9110 (`503` transient, `504` timeout, `502` invalid/rejected)

- **Context:** Clients and load balancers distinguish transient unavailability (`503` + `Retry-After`) from upstream timeouts (`504`) and non-retryable upstream rejections or contract violations (`502`).
- **Decision:** Map vendor transient failures to `503 UPSTREAM_UNAVAILABLE`, open breaker to `503 UPSTREAM_CIRCUIT_OPEN` (both with `Retry-After`), timeouts (including mid-stream body stalls) to `504 UPSTREAM_TIMEOUT`, and non-retryable 4xx / invalid 200 payloads to `502` without leaking upstream status details to the browser.
- **Consequences:** Semantically accurate HTTP responses and clean operator vs. user error separation.

## ADR-007: Liveness (`/healthz`) decoupled from vendor health

- **Context:** Failing a liveness probe when a third-party vendor is down causes ECS/Kubernetes to kill healthy BFF containers in a restart loop.
- **Decision:** `/healthz` always returns `200 {"status":"ok"}`. `/readyz` is strictly local (`200 {"status":"ready"}` while serving, `503 {"status":"shutting_down"}` during graceful shutdown) and never makes outbound vendor requests from an unauthenticated probe endpoint.
- **Consequences:** Zero cascading restarts during external vendor outages.

## ADR-008: CloudWatch Embedded Metric Format (EMF) over synchronous `PutMetricData`

- **Context:** Synchronous `PutMetricData` calls add latency, IAM surface area, and SDK bloat to every request.
- **Decision:** Emit zero-dependency CloudWatch EMF JSON envelopes to stdout when `LOG_FORMAT=emf`. CloudWatch Logs extracts `RequestCount`, `RequestLatency`, `VendorAttempts`, and `VendorFailures` asynchronously with zero runtime latency impact.
- **Consequences:** Task role requires zero IAM permissions; alarms use M-of-N (2 of 3 one-minute periods) and `p95` tail latency.

## ADR-009: OpenAPI 3.1 contract-first codegen and AI-coding CI guardrails

- **Context:** Hand-maintained client/server types drift silently, and AI-assisted edits can slip in suppressed checks (`@ts-ignore`, `eslint-disable`), skipped tests, leaked secrets in browser bundles, or tautological tests that pass even when core logic is broken.
- **Decision:** Make `contracts/openapi.yaml` (OpenAPI 3.1.0) the canonical API spec, generate `src/generated/openapi.ts` with `openapi-typescript`, verify compile-time (`expectTypeOf`) and runtime (`z.toJSONSchema()`) parity in `src/shared/contract.test.ts`, and gate every PR on `scripts/guardrails.mjs` (codegen drift + anti-shortcut + built-bundle secret scan), `scripts/mutation-gate.mjs` (4 named security/financial/idempotency/resilience mutants), and SHA-pinned GitHub CodeQL SAST.
- **Consequences:** Schema drift, accidental secret leaks, and weak assertions fail CI deterministically before human review.
