# Operations Runbook

> **TL;DR (on-call cheat sheet):**
> 1. **Bad API key (`502` spike):** rotate `VENDOR_API_KEY` in AWS Secrets Manager, then run `aws ecs update-service --force-new-deployment`.
> 2. **Vendor outage (`503 UPSTREAM_CIRCUIT_OPEN`):** do **not** restart healthy BFF tasks — the breaker auto-probes every 10 s.
> 3. **Trace any user error:** paste their `requestId` into the CloudWatch Logs Insights query in §3.

## 1. Environment configuration

Both services validate all configuration at startup with Zod 4 and exit non-zero immediately on invalid values.

### BFF (`src/bff/config.ts`)

| Variable | Required | Default | Production rule |
|---|:-:|---|---|
| `VENDOR_API_KEY` | Yes | — | Minimum 16 characters; injected via Secrets Manager in AWS |
| `VENDOR_BASE_URL` | Yes | — | Must use `https://` when `NODE_ENV=production` unless `ALLOW_INSECURE_VENDOR_URL=true` |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `BFF_PORT` | No | `3000` | `0`–`65535` |
| `ALLOW_INSECURE_VENDOR_URL` | No | `false` | Set `true` only for local/internal mock vendor over plain HTTP |
| `VENDOR_TIMEOUT_MS` | No | `2000` | Per-attempt timeout (`50`–`30000` ms) |
| `VENDOR_MAX_RETRIES` | No | `2` | Retries after attempt 1 (`0`–`5`, max 3 attempts by default) |
| `VENDOR_TOTAL_BUDGET_MS` | No | `8000` | Whole-request deadline across all attempts and backoffs |
| `BREAKER_FAILURE_THRESHOLD` | No | `5` | Consecutive `timeout`/`unavailable` calls before opening |
| `BREAKER_OPEN_MS` | No | `10000` | Cooldown before half-open probe |
| `WEB_DIST_DIR` | No | — | Directory containing built Vite SPA (`dist/web` in container) |
| `LOG_FORMAT` | No | `json` | `json` (local) or `emf` (CloudWatch Embedded Metric Format) |
| `LOG_LEVEL` | No | `info` | `debug` \| `info` \| `warn` \| `error` |
| `SHUTDOWN_TIMEOUT_MS` | No | `10000` | Graceful drain window (container `stopTimeout` is `15s`) |

### Mock Vendor (`src/vendor/config.ts`)

| Variable | Required | Default | Notes |
|---|:-:|---|---|
| `VENDOR_API_KEY` | Yes | — | Minimum 8 characters |
| `VENDOR_PORT` | No | `4000` | `0`–`65535` |
| `FAILURE_RATE` | No | `0.2` | `0.0`–`1.0` random 500/503 failure rate |
| `SLOW_RATE` | No | `0.05` | `0.0`–`1.0` 3-second slow response rate |
| `IDEMPOTENCY_MAX_ENTRIES` | No | `10000` | Bounded LRU cache cap |

## 2. Health and readiness probes

| Endpoint | Purpose | Success | Failure | Checks vendor? |
|---|---|---|---|:-:|
| `GET /healthz` | Liveness (ALB / ECS / Kubernetes) | `200 {"status":"ok"}` | Only if process is dead/hung | **Never** (prevents restart cascades) |
| `GET /readyz` | Readiness / traffic drain | `200 {"status":"ready","vendor":"reachable"\|"unreachable"}` | `503 {"status":"shutting_down"}` after `SIGTERM`/`SIGINT` | Diagnostic metadata only |
| Vendor `GET /healthz` | Internal vendor health | `200 {"status":"ok"}` | `401` without valid `api-key` | N/A |

## 3. Logging and CloudWatch EMF metrics

Every request emits one structured JSON line (`msg: "http_request"`) with `requestId`, `traceId`, `spanId`, `method`, `route`, `status`, `durationMs`, `vendorAttempts`, `vendorDurationMs`, and `vendorFailed`. Neither `api-key` nor loan payloads are logged.

When `LOG_FORMAT=emf`, each request also emits a CloudWatch EMF envelope (`Namespace: CommissionQuoteApp`, `Service=bff`) with `RequestCount`, `RequestLatency`, `VendorAttempts`, and `VendorFailures`.

### CloudWatch Logs Insights queries

**1. Trace a broker's reference ID end to end:**

```sql
fields @timestamp, service, msg, status, code, durationMs, vendorAttempts, detail
| filter requestId = "REPLACE_WITH_REQUEST_ID"
| sort @timestamp asc
```

**2. Top failing upstream errors over the last hour:**

```sql
fields @timestamp, requestId, status, code, detail
| filter msg = "bff_request_error"
| stats count() as hits by code, status, detail
| sort hits desc
```

**3. p50 / p95 / p99 latency by route:**

```sql
filter msg = "http_request"
| stats count() as reqs, pct(durationMs, 50) as p50, pct(durationMs, 95) as p95, pct(durationMs, 99) as p99 by route
```

## 4. Incident triage by alarm / error code

| Symptom / Alarm | Likely cause | Immediate check | Mitigation |
|---|---|---|---|
| `UPSTREAM_ERROR` (`502`) spike | Vendor rejected request (commonly `401` expired/rotated API key) | Query `bff_request_error` for `detail` (`Vendor returned 401`) | Rotate secret in Secrets Manager + ECS force-new-deployment |
| `UPSTREAM_CIRCUIT_OPEN` (`503`) | 5+ consecutive vendor timeouts or 5xx responses | Check `vendor_failure_rate` alarm & vendor status page | Breaker auto-probes every 10 s; do not restart healthy BFF tasks |
| `UPSTREAM_TIMEOUT` (`504`) / `request-latency-p95` | Vendor latency > `2s` or stalled stream | Compare `durationMs` vs `vendorDurationMs` and `vendorAttempts` | Verify vendor health and egress NAT/proxy latency |
| `unhealthy-hosts` alarm | Tasks failing `/healthz` or OOM | Inspect ECS stopped task reason and `/ecs/.../app` logs | ECS deployment circuit breaker auto-rolls back bad releases |

## 5. Secret rotation and graceful shutdown (3 steps)

1. Update the secret value out-of-band:
   ```bash
   aws secretsmanager put-secret-value \
     --secret-id commission-quote-app-prod/vendor-api-key \
     --secret-string '<new-key>'
   ```
2. Trigger a rolling task replacement so ECS injects the new version:
   ```bash
   aws ecs update-service --cluster commission-quote-app-prod --service commission-quote-app-prod-app --force-new-deployment
   ```
3. Verify zero-downtime drain: ECS sends `SIGTERM`, BFF flips `/readyz` to `503`, drains in-flight requests within `10s` (`stopTimeout = 15s`), logs `bff_stopped`, and exits `0`.
