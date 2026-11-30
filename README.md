# Commission Quote App

Staff enter loan details and get a commission quote from a third-party Commission Quote API. That vendor API isn't built yet, so this repo includes a mock of it that follows the agreed contract, enforces the `api-key` header and fails at random.

```
 Browser (React)            Our backend (BFF)                      Mock vendor
 localhost:5173   ──────▶   localhost:3000          ──────▶       localhost:4000
 POST /api/quotes           POST /api/quotes                       POST /v1/commission-quotes
 no secrets                 validates input                        checks api-key (401)
                            adds api-key from env                  validates body (400)
                            2s timeout, 2 retries                  random 500/503 and slow replies
                            maps errors, request ids
```

## Run it

You need **Node.js 20.6 or newer** (for `--env-file`). Nothing else.

```bash
npm install
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run dev                 # starts the vendor, BFF and web app together
```

Open http://localhost:5173. Try 500000 / 360 / MEDIUM. About 1 in 5 vendor calls fail on purpose. The BFF retries, so most requests still succeed, and some show the friendly error with a **Try again** button.

To force a failure path:

```bash
FAILURE_RATE=1 npm run dev                              # vendor always fails -> "temporarily unavailable"
FAILURE_RATE=0 SLOW_RATE=1 VENDOR_TIMEOUT_MS=500 npm run dev   # vendor always too slow -> "took too long"
```

(PowerShell: `$env:FAILURE_RATE=1; npm run dev`, then `Remove-Item Env:FAILURE_RATE` afterwards.)

## Test it

```bash
npm test            # all unit + integration tests (about 3s, no network beyond localhost)
npm run typecheck
npm run lint
npm run ci          # all three
```

## Project layout

```
src/
  shared/   quote.ts    the contract as zod schemas + input limits (used by all three parts)
            errors.ts   the error response shape and codes
  vendor/   app.ts      mock third-party API: auth -> body check -> simulated latency/failure -> price
            auth.ts     constant-time api-key check
            pricing.ts  rate table, integer cents maths
  bff/      app.ts      POST /api/quotes, request ids, error handler
            vendorClient.ts  timeout, retry, idempotency key, response validation
            errors.ts   vendor failure -> HTTP status/code/message table
            config.ts   env validation, fails fast on startup
  web/      App.tsx     idle / loading / success / error states
            QuoteForm.tsx  form + client-side validation
            api.ts      the one call to our BFF
```

Each `server.ts` only reads env and listens. Each `app.ts` takes its dependencies as arguments (vendor client, random number source, sleep), which is what makes the tests fast and deterministic.

## API

### Our BFF: `POST /api/quotes`

Request and success response follow the vendor contract exactly:

```json
{ "loanAmount": 500000, "loanTermInMonths": 360, "riskBand": "MEDIUM" }
{ "quoteId": "5f0c…", "commissionRate": 0.0065, "totalCommission": 3250 }
```

Every error has one shape. `requestId` matches the `x-request-id` response header and the server logs:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Some loan details are invalid.", "requestId": "…",
             "details": [{ "field": "loanAmount", "message": "Loan amount must be at least $1,000" }] } }
```

| Situation | Status | Code | Retried? |
|---|---|---|---|
| Input fails validation | 400 | `VALIDATION_ERROR` | – |
| Body isn't JSON / over 10kb | 400 / 413 | `BAD_JSON` / `PAYLOAD_TOO_LARGE` | – |
| Vendor didn't answer in time (every attempt) | 504 | `UPSTREAM_TIMEOUT` | yes |
| Vendor 5xx or network error (retries used up) | 502 | `UPSTREAM_UNAVAILABLE` | yes |
| Vendor 4xx, e.g. 401 because our key is wrong | 502 | `UPSTREAM_ERROR` | no |
| Vendor 200 that breaks the contract | 502 | `UPSTREAM_BAD_RESPONSE` | no |
| Anything else | 500 | `INTERNAL_ERROR` | – |

### Mock vendor: `POST /v1/commission-quotes`

- **Headers:** `api-key` (required), `Idempotency-Key` (optional).
- **Statuses:** 401 if the key is missing or wrong, 400 if the body is invalid, a random 500/503 at `FAILURE_RATE`, 200 with the quote otherwise.

## Decisions and trade-offs

- **The key never reaches the browser.** The browser calls our own backend, which adds the `api-key` from server env. A key in frontend code (even in a `VITE_*` variable) ships in the bundle for anyone to read. The production build contains no key, no `api-key` header and no vendor URL. In dev, Vite proxies `/api/` to the BFF, so the browser stays same-origin and no CORS is needed.
- **Auth before anything else.** The vendor checks the key before it parses the body, so an unauthenticated caller learns nothing. The check hashes both values and uses `timingSafeEqual`, so response timing doesn't reveal how much of a guess was right.
- **A vendor 401 becomes our 502, not a 401.** It means *our* configuration is wrong, not the user's login. The user gets a generic message and a reference id. The detail goes to the server log, which never contains the key (a test checks this).
- **Timeout, then retry only what can succeed next time.** Each attempt gets 2s (`AbortSignal.timeout`). Timeouts, network errors and 5xx are retried twice, with 200ms/400ms backoff plus jitter so many clients don't retry in lockstep. 4xx is never retried, because the same request would fail the same way. The worst case is about 6.7s, which is acceptable for a staff tool. With more time I'd add a circuit breaker.
- **Retrying a POST safely.** All attempts for one user request share one `Idempotency-Key`. If an attempt "timed out" but the vendor did finish it, the retry gets that same quote back instead of a second one. I saw exactly this in a manual run: the vendor took 3s, the BFF gave up at 2s, and the retry returned the already-made quote. The real vendor would need to confirm it supports this header; the mock does.
- **One contract, validated at every boundary.** `src/shared/quote.ts` is the single source of truth. The form uses it for instant field errors, the BFF uses it as the trust boundary (client checks can be bypassed), and the BFF also checks the vendor's *response*, because a 200 with the wrong shape is still a failure.
- **Money in integers.** The mock prices in basis points and cents, rounding half-up to the cent. With floats, 1,030 × 0.65% gives $6.69 instead of $6.70 (there's a test for it).
- **One package, not a monorepo of three.** This keeps it to one install, one test command and one tsconfig. The folders are already split along deploy lines (`web`, `bff`, `vendor`, `shared`), so splitting into workspaces later is mechanical.
- **Express + plain React + plain CSS.** These are boring and familiar, with nothing to explain beyond the code itself.

## Assumptions

These are mine, not the vendor's, and each lives in one place (`src/shared/quote.ts`, `src/vendor/pricing.ts`):

- Loan amount: $1,000 to $10,000,000, at most 2 decimal places. Term: 1 to 360 whole months.
- Mock rates: LOW 0.50%, MEDIUM 0.65%, HIGH 0.80% of the loan amount. The term is validated but doesn't change the rate. The real vendor owns the formula; these are test data.
- `commissionRate` is a decimal fraction (0.0065 = 0.65%). `totalCommission` is AUD rounded to the cent.
- The vendor accepts `Idempotency-Key`. This needs confirming with the real vendor.

## With more time

- Playwright end-to-end tests for the happy path and a forced-failure run.
- A circuit breaker, so a vendor that's down fails fast instead of making each user wait about 7s.
- Rate limiting on `/api/quotes`, plus staff authentication (SSO). Right now anyone who can reach the BFF can request quotes.
- Secrets from a secret manager, with key rotation (accepting two keys during the switch).
- Structured logging (pino) and tracing (OpenTelemetry) carrying the request id to the vendor.
- Storing quotes and showing history. The mock's idempotency store is in-memory and unbounded, so a real one needs a TTL and shared storage.
- Docker Compose and a CI workflow running `npm run ci`.
- Contract tests against the real vendor once it exists.

## How I used AI

<!-- Founder: check this matches what you did before submitting. -->

I used **Claude Code** (Anthropic) throughout, as a pair programmer:

- **Planning:** I had it read the brief and draft a design (BFF, timeout/retry policy, error table) and a checklist for grading my own submission. I chose the stack and approved the plan before any code was written.
- **Code and tests:** it wrote the first draft of the code, the tests and this README, one layer at a time (contract, then vendor, then BFF, then UI), with tests alongside each layer.
- **Verification:**
  - typecheck, lint and the full test suite after every step;
  - manual runs against the live stack with forced failures and timeouts;
  - curl checks of the 401/400/502/504 paths;
  - a grep of the production bundle to prove the key isn't in it.
- **What the checks caught:**
  - the Vite proxy rule `/api` also matched the module file `/api.ts`, which blanked the page;
  - a rounding test example that didn't actually show float drift.

  Both were fixed.
- I reviewed every file and can explain each decision above. Anything I'd do differently is listed under "With more time".
