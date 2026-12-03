# Operations Runbook

## 1. Environment configuration

Both services validate all configuration at startup using Zod and exit non-zero immediately on invalid values.

### BFF (`src/bff/config.ts`)

| Variable | Required | Default | Production rule |
|---|:-:|---|---|
| `VENDOR_API_KEY` | Yes | — | Minimum 16 characters; injected via Secrets Manager in AWS |
| `VENDOR_BASE_URL` | Yes | — | Must use `https://` when `NODE_ENV=production` unless `ALLOW_INSECURE_VENDOR_URL=true` |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `BFF_PORT` | No | `3000` | `0`–`65535` |
| `ALLOW_INSECURE_VENDOR_URL` | No | `false` | Set `true` only for local/internal mock vendor over plain HTTP |
| `VENDOR_TIMEOUT_MS` | No | `2000` | Per-attempt timeout (`50`–`30000` ms) |
| `VENDOR_MAX_RETRIES` | No | `2` | Retries after attempt 1 (`0`–`5`, so max 3 attempts by default) |
| `VENDOR_TOTAL_BUDGET_MS` | No | `8000` | Whole-request deadline across all attempts and backoffs |
| `BREAKER_FAILURE_THRESHOLD` | No | `5` | Consecutive `timeout`/`unavailable` calls before opening |
| `BREAKER_OPEN_MS` | No | `10000` | Cooldown before half-open probe |
| `WEB_DIST_DIR` | No | — | Directory containing built Vite SPA (`dist/web` in container) |
| `LOG_FORMAT` | No | `json` | `json` (local) or `emf` (CloudWatch Embedded Metric Format) |
| `LOG_LEVEL` | No | `info` | `debug` \| `info` \| `warn` \| `error` |
| `SHUTDOWN_TIMEOUT_MS` | No | `10000` | Graceful drain window (set container `stopTimeout` higher, e.g. `15s`) |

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
| `GET /readyz` | Readiness / traffic drain | `200 {"status":"ready","vendor":"reachable"\|"unreachable"}` | `503 {"status":"shutting_down"}` after `SIGTERM`/`SIGINT` | Reports status as info only |
| Vendor `GET /healthz` | Internal vendor health | `200 {"status":"ok"}` | `401` without valid `api-key` | N/A |

## 3. Logging and CloudWatch EMF metrics

Every request emits one structured JSON line (`msg: "http_request"`) containing `requestId`, `traceId`, `spanId`, `method`, `route`, `status`, `durationMs`, `vendorAttempts`, `vendorDurationMs`, and `vendorFailed`. Neither `api-key` nor loan payloads are logged.

When `LOG_FORMAT=emf`, each request also emits a CloudWatch Embedded Metric Format envelope in namespace `CommissionQuoteApp` with dimension `Service=bff` and metrics `RequestCount`, `RequestLatency`, `VendorAttempts`, and `VendorFailures`.

### CloudWatch Logs Insights queries

**Trace a broker's reference ID end to end:**

```sql
fields @timestamp, service, msg, status, code, durationMs, vendorAttempts, detail
| filter requestId = "REPLACE_WITH_REQUEST_ID"
| sort @timestamp asc
```

**Top failing upstream errors over the last hour:**

```sql
fields @timestamp, requestId, status, code, detail
| filter msg = "bff_request_error"
| stats count() as hits by code, status, detail
| sort hits desc
```

**p50 / p95 / p99 latency by route:**

```sql
filter msg = "http_request"
| stats count() as reqs, pct(durationMs, 50) as p50, pct(durationMs, 95) as p95, pct(durationMs, 99) as p99 by route
```

## 4. Incident triage by alarm / error code

| Symptom / Alarm | Likely cause | Immediate check | Mitigation |
|---|---|---|---|
| `UPSTREAM_ERROR` (`502`) spike | Vendor rejected our request (most commonly `401` expired/rotated API key) | Query `bff_request_error` for `detail` (`Vendor returned 401`) | Rotate secret in AWS Secrets Manager and trigger ECS force-new-deployment |
| `UPSTREAM_CIRCUIT_OPEN` (`503`) | 5+ consecutive vendor timeouts or 5xx responses | Check `vendor_failure_rate` alarm & vendor status page | Breaker auto-probes every 10 s; do not restart healthy BFF tasks |
| `UPSTREAM_TIMEOUT` (`504`) / `request-latency-p95` alarm | Vendor latency > `VENDOR_TIMEOUT_MS` (2 s) or stalled response stream | Compare `durationMs` vs `vendorDurationMs` and `vendorAttempts` | Verify vendor health; check egress NAT/proxy latency |
| `unhealthy-hosts` alarm | Tasks failing `/healthz` or OOM | Inspect ECS stopped task reason and `/ecs/.../app` logs | ECS deployment circuit breaker auto-rolls back bad releases |

## 5. Secret rotation and graceful shutdown

1. Update the secret value out-of-band:
   ```bash
   aws secretsmanager put-secret-value \
     --secret-id commission-quote-app-prod/vendor-api-key \
     --secret-string '<new-key>'
   ```
2. Trigger a rolling task replacement so ECS injects the new version (running tasks do not auto-refresh injected env secrets):
   ```bash
   aws ecs update-service --cluster commission-quote-app-prod --service commission-quote-app-prod-app --force-new-deployment
   ```
3. During replacement, ECS sends `SIGTERM`. The BFF flips `/readyz` to `503`, stops accepting new connections, drains in-flight requests up to `SHUTDOWN_TIMEOUT_MS` (10 s) inside ECS's `stopTimeout` (15 s), logs `bff_stopped`, and exits `0`.
