# Architecture

> **TL;DR (plain language):** The browser only talks to our BFF (`POST /api/quotes`). The BFF holds the secret `api-key`, checks inputs against `contracts/openapi.yaml`, safely retries slow/flaky vendor calls with one `Idempotency-Key`, trips a circuit breaker after 5 straight failures, and logs CloudWatch EMF metrics.
>
> **Visual viewer:** open [`architecture.html`](architecture.html) in any browser for interactive path highlighting and light/dark themes.

## 1. System topology

The browser talks only to the same-origin BFF. The vendor API key, vendor base URL, retry loop, and circuit breaker live strictly on the server side (RFC 10017 / OAuth BCP 212 BFF credential isolation).

```mermaid
flowchart LR
  subgraph Browser["Client Browser"]
    UI["React 18 SPA\nQuoteForm · ErrorBoundary"]
    API["web/api.ts\n15s AbortSignal.timeout"]
    UI --> API
  end

  subgraph BFF["Node 24 / Express 5 BFF (:3000)"]
    MW["Security Headers + CSP\nx-request-id · W3C traceparent"]
    VAL["Zod 4 Contract Validation\n(10kb JSON limit)"]
    CB["Circuit Breaker\n5 fails -> 10s open -> half-open"]
    VC["Vendor Client\n2s timeout · 2 retries · 8s budget\nredirect: 'error' · body cancel"]
    TEL["Telemetry\nStructured JSON + CloudWatch EMF"]
    MW --> VAL --> VC
    VC --> CB
    MW -.-> TEL
  end

  subgraph Vendor["Commission Vendor (:4000 internal / HTTPS prod)"]
    AUTH["SHA-256 timingSafeEqual\napi-key before body parse"]
    IDEM["Bounded LRU Idempotency\n200 replay · 409 in-flight · 422 reused"]
    PRICE["Integer Basis-Points Pricing\ncents x bps, half-up"]
    AUTH --> IDEM --> PRICE
  end

  API -->|"POST /api/quotes\n(no api-key)"| MW
  VC -->|"POST /v1/commission-quotes\napi-key + Idempotency-Key + traceparent"| AUTH
```

## 2. Quote request, retry, and idempotency sequence

**Plain-language flow (5 steps):**

1. Browser submits loan inputs to `/api/quotes` (no secrets sent).
2. BFF stamps `x-request-id` + W3C `traceparent`, validates with Zod 4, and asks the circuit breaker if traffic is allowed.
3. BFF mints **one** UUID v4 `Idempotency-Key` and calls the vendor with a 2 s per-attempt timeout (8 s whole-call budget).
4. If attempt 1 times out while the vendor is still working, attempt 2 gets `409` (in-flight), backs off, and attempt 3 replays the cached `200` with the exact same `quoteId` — never double-quoting.
5. BFF validates the vendor response, logs structured JSON + optional CloudWatch EMF metrics, and returns the quote with `Cache-Control: no-store`.

```mermaid
sequenceDiagram
  autonumber
  actor Broker as Browser (SPA)
  participant BFF as BFF (/api/quotes)
  participant CB as Circuit Breaker
  participant Vendor as Vendor (/v1/commission-quotes)

  Broker->>BFF: POST /api/quotes {loanAmount, loanTermInMonths, riskBand}
  BFF->>BFF: Attach x-request-id + continue W3C traceparent
  BFF->>BFF: Validate payload with shared Zod 4 schema
  BFF->>CB: allowRequest()
  alt Circuit is OPEN
    CB-->>BFF: blocked (retryAfterSeconds)
    BFF-->>Broker: 503 UPSTREAM_CIRCUIT_OPEN + Retry-After
  else Circuit is CLOSED or HALF-OPEN
    BFF->>Vendor: Attempt 1 (api-key, Idempotency-Key=K, traceparent)
    alt Transient failure (503 / 500 / 429 / 408 / 409 / timeout / stalled body)
      Vendor-->>BFF: 503 + Retry-After: 1 (or timeout at 2000ms)
      BFF->>BFF: Cancel response body; honour Retry-After (<=2s) or 200ms+jitter
      BFF->>Vendor: Attempt 2 (same Idempotency-Key=K)
      Vendor-->>BFF: 200 {quoteId, commissionRate, totalCommission}
      BFF->>BFF: Validate response against QuoteResponse schema
      BFF->>CB: recordSuccess()
      BFF->>BFF: Emit structured JSON log + CloudWatch EMF metrics
      BFF-->>Broker: 200 QuoteResponse (Cache-Control: no-store)
    else Non-transient 4xx (e.g. 401 bad key)
      Vendor-->>BFF: 401 UNAUTHORIZED (WWW-Authenticate: ApiKey)
      BFF->>BFF: Cancel body; log detail server-side only; do NOT retry
      BFF-->>Broker: 502 UPSTREAM_ERROR (generic message + requestId)
    end
  end
```

## 3. Circuit breaker state machine

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Closed: Success (reset failure count)
  Closed --> Open: 5 consecutive timeout/unavailable calls
  Open --> Open: Requests fast-fail 503 UPSTREAM_CIRCUIT_OPEN
  Open --> HalfOpen: 10s open window elapsed (allow 1 probe)
  HalfOpen --> Closed: Probe succeeds (200 valid quote)
  HalfOpen --> Open: Probe fails (re-open for 10s)
```

## 4. AWS production deployment topology (`infra/`)

```mermaid
flowchart TB
  User["Broker Browser"] -->|"HTTPS :443 (TLS 1.3)\nHTTP :80 -> 301 HTTPS"| ALB["Public Application Load Balancer\ndrop_invalid_header_fields=true"]
  subgraph VPC["Existing VPC (Multi-AZ)"]
    subgraph Public["Public Subnets (2+ AZs)"]
      ALB
    end
    subgraph Private["Private Subnets (2+ AZs, no public IP)"]
      ECS["ECS Fargate Service (desired 2, autoscale 2..4)\nNon-root node · read-only root FS\n/healthz liveness · 15s stopTimeout"]
    end
  end
  ALB -->|"HTTP :3000 (SG restricted)"| ECS
  SM["AWS Secrets Manager\nKMS CMK encrypted"] -.->|"ECS secrets.valueFrom\nVENDOR_API_KEY"| ECS
  ECS -->|"HTTPS :443"| ExtVendor["External Commission Vendor API"]
  ECS -->|"awslogs + EMF JSON"| CW["CloudWatch Logs (KMS)\nAlarms (M-of-N, p95) + Dashboard"]
  CW --> SNS["SNS Alarm Topic (KMS)"]
```
