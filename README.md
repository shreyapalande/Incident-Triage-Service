# Incident Triage Service

Receives incident alerts via webhook, triages them with Gemini (severity, category,
summary, recommended action), posts a structured summary to Slack, and shows incident
history on a dashboard with a manual resolve action.

## Demo

![Incident dashboard with fictional alerts](docs/portfolio/dashboard.png)

[Watch the 47-second demo](docs/portfolio/demo.mp4) ·
[Incident details](docs/portfolio/incident-details.png) ·
[Resolved incident](docs/portfolio/incident-resolved.png)

The walkthrough submits a fictional preset, shows its live Gemini classification,
summary and recommended action, and resolves it manually. The dashboard also contains
prewritten demo examples; the `UNKNOWN` incident reflects an earlier failed triage
attempt. The recording uses an isolated demo database. Slack is not shown because an
authorized test channel was not available.

## Triage quality

I measured triage against 20 hand-labelled incidents (clear-cut, ambiguous and edge
cases), then used the mismatches to improve the prompt and schema:

| Match with my labels | Baseline | Final |
|---|---|---|
| Severity | 60% | 90% |
| Category | 70% | 70% |
| Both | 35% | 65% |

The same 20 cases guided the prompt changes, so these are not held-out results. Two
expected categories were also changed to `unknown` along the way.
[EVAL_FINDINGS.md](EVAL_FINDINGS.md) covers each round, including a fix that backfired.

To rerun it, start the server locally and run `npm run eval:triage` (it uses Gemini quota).

## Architecture

```
webhook POST -> persist raw alert -> Gemini triage -> update record -> Slack notify
                                                              |
                                            React SPA <- REST API (list/detail/resolve)
```

- **Server**: Express + TypeScript (`src/`). `POST /api/webhook/incident` ingests
  alerts (HMAC-SHA256 signed, see below); `GET /api/incidents`, `GET /api/incidents/:id`,
  `PATCH /api/incidents/:id/resolve` serve the dashboard.
- **Triage**: [src/triage/triageIncident.ts](src/triage/triageIncident.ts) calls Gemini
  (`gemini-3.5-flash-lite`) for structured JSON output, validated against a Zod schema.
- **Key rotation**: [src/llm/keyRotation.ts](src/llm/keyRotation.ts) is a standalone,
  unit-tested module (`npm test`) that round-robins a pool of Gemini API keys and
  benches any key that comes back rate-limited (429) until its cooldown elapses.
- **Data**: Prisma + Postgres (Neon), one `Incident` table.
- **Dashboard**: Vite + React SPA (`client/`), built and served statically by Express
  in production — one deployable unit, no separate frontend host.
- **Observability**: [src/logger.ts](src/logger.ts) (Pino) + a per-request correlation
  ID ([src/middleware/correlationId.ts](src/middleware/correlationId.ts)) turn every
  webhook request into a structured, greppable trace — see below.

## Key design decisions

- **Persist before triage.** The incident is written to the DB immediately on webhook
  receipt, before calling Gemini or Slack. If triage or Slack fails, the alert is still
  captured (with `triageError` set) instead of being silently dropped — failure in a
  downstream step never costs the record of the alert itself. If triage fails, Slack
  still gets an "UNTRIAGED" message so someone can review the alert manually.
- **Idempotent webhook.** Alerting tools retry deliveries, so a sender can pass an
  `Idempotency-Key` header. A repeated key returns the existing incident with `200`
  instead of triaging and posting it again. A unique constraint in Postgres settles
  simultaneous requests, rather than relying on the lookup alone.
- **Key rotation for Gemini.** When a key is rate-limited, triage moves to the next one
  and benches the first until its cooldown ends. Gemini applies limits per project, not
  per key, so keys from the same project share a quota and rotating between them adds no
  capacity. It's a pure, I/O-free class, so the logic is testable without hitting the API.
- **Slack Incoming Webhook, not a full Bolt app.** Resolve happens on the dashboard,
  not via Slack interactivity, so there's no need for OAuth, signing-secret
  verification, or a public request URL just to post a message — one webhook URL is
  the entire integration surface.
- **Prisma + Neon pooled connection.** Neon's pooled (`-pooler`) endpoint is required
  because the app opens short-lived connections per request/container; the direct
  (non-pooled) endpoint runs out of connections under normal traffic.
- **HMAC-signed webhook, verified before anything else runs.** `/api/webhook/incident`
  is a public URL, so anyone who finds it could otherwise inject fake incidents (spam,
  bogus Slack posts, wasted Gemini calls). Signature verification runs as the first
  middleware on the route — before body validation, persistence, or triage — so an
  unsigned or forged request is rejected with `401` before it touches the database or
  costs an LLM call.
- **Bounded retries with a real time budget, not just a retry count.** Triage retries
  on `429` (rotate to the next key) and `503` (short delay, since a whole-service
  outage isn't fixed by switching keys), capped at 3 attempts. A 15s overall time
  budget is enforced two ways: checked between attempts, and passed as an HTTP timeout
  on the in-flight Gemini call itself — a single slow/hanging call was found in testing
  to blow past a between-attempts-only check on its own (one attempt alone took 88s),
  so the budget has to bound the call, not just the loop around it. `persist-before-
  triage` means a timeout still fails gracefully: the incident stays saved with
  `triageError` set instead of the request hanging.
- **Structured logs, not `console.log`.** Every log line is a JSON object (Pino) with
  an `event` field and relevant data, not a free-text string — built for grepping/
  aggregating, not just reading in a terminal. A correlation ID is generated per
  webhook request and attached to every log line produced while handling it (signature
  check, validation, each DB write, the triage call and its retries, the Slack post),
  so one request's full trace can be pulled out of an interleaved log stream by
  `correlationId` alone. `triage_call_completed`/`triage_call_failed` also carry
  `attempts` and `retryTimeMs`, so retry stacking that inflates latency is visible in
  the logs, not just folded into one final latency number.

## Local development

```bash
# server
cp .env.example .env   # fill in DATABASE_URL, GEMINI_API_KEYS, SLACK_WEBHOOK_URL, WEBHOOK_SECRET
npm install
npx prisma migrate deploy
npm run dev             # http://localhost:3000

# client (separate terminal)
cd client
npm install
npm run dev              # http://localhost:5173, proxies /api to :3000
```

### Signing webhook requests

`/api/webhook/incident` requires an `X-Signature` header: the lowercase hex-encoded
HMAC-SHA256 of the exact raw request body, keyed with `WEBHOOK_SECRET`. Requests with
a missing, malformed, or mismatched signature get `401 Unauthorized` before any other
logic runs.

To call it manually, compute the signature over the exact JSON string you're sending
(whitespace matters — sign the same bytes you `curl -d`) and pass it as a header:

```bash
BODY='{"source":"datadog","title":"DB CPU at 95%","description":"Primary Postgres instance CPU sustained above 90% for 10 minutes"}'
SIGNATURE=$(node -e "console.log(require('crypto').createHmac('sha256', process.env.WEBHOOK_SECRET).update(process.argv[1]).digest('hex'))" "$BODY")

curl -X POST http://localhost:3000/api/webhook/incident \
  -H "Content-Type: application/json" \
  -H "X-Signature: $SIGNATURE" \
  -d "$BODY"
```

(`WEBHOOK_SECRET` must be exported in your shell, or substitute its value directly.)

To make retries safe, add `-H "Idempotency-Key: <unique-id>"` and reuse the same value
when resending the same alert.

## Public demo

Set `DEMO_MODE=true` to let visitors try the service without an account:

- **Preset alerts only.** Visitors pick a sample alert, which runs through the same
  triage, database and Slack code as the webhook. The endpoint accepts a preset ID, not
  text, so nobody can publish their own content.
- **Rate limits.** 5 alerts per visitor per hour and 100 per day overall, to protect the
  Gemini quota. Counts are held in memory, so they assume one instance and clear on restart.
- **Separate data.** Demo rows are flagged `isDemo`. In demo mode the API reads and
  changes only those rows, so incidents from the signed webhook stay hidden.
- **24-hour cleanup.** Demo rows are deleted after a day and the starting examples restored.

The webhook still requires a signature, and `/api/triage-eval` is not served when
`NODE_ENV=production`. Set `TRUST_PROXY_HOPS` to match your host, otherwise all visitors
can end up sharing one rate limit.

## Docker

```bash
docker build -t incident-triage .
docker run -p 3000:3000 --env-file .env incident-triage
```

## Deploying

- **Render**: Web Service from this repo's Dockerfile, env vars `DATABASE_URL`
  (Neon pooled connection string), `GEMINI_API_KEYS`, `SLACK_WEBHOOK_URL`,
  `PUBLIC_BASE_URL`, `WEBHOOK_SECRET`, plus `DEMO_MODE` and `TRUST_PROXY_HOPS` for a
  public demo.
- **Fly.io**: `fly launch`, then `fly secrets set DATABASE_URL=... GEMINI_API_KEYS=...
  SLACK_WEBHOOK_URL=... PUBLIC_BASE_URL=... WEBHOOK_SECRET=...`. For a public
  demo, also set `DEMO_MODE=true` and `TRUST_PROXY_HOPS`.

The container runs `prisma migrate deploy` on startup before starting the server.

## Bugs found and fixed

1. **OpenSSL missing on `node:20-slim`.** Prisma's query engine couldn't detect
   libssl at runtime and silently guessed a version (`prisma:warn ... Defaulting to
   "openssl-1.1.x"`) — a latent risk of the engine failing to load. Fixed by adding
   `RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*`
   to the Dockerfile's runtime stage.
2. **`docker run --env-file` doesn't strip quotes.** `.env` had quoted values
   (`DATABASE_URL="postgresql://..."`), which is fine for shells and `dotenv`, but
   Docker's `--env-file` passes the quotes through literally — Prisma then saw a URL
   starting with `"` and failed schema validation (`P1012`). Fixed by reformatting
   `.env` and `.env.example` to unquoted `KEY=value` lines, which both Docker and
   `dotenv` handle correctly.
3. **Retries across the whole key pool could silently take 60+ seconds.** Before
   adding structured logging, triage failures on Gemini's free tier were invisible
   beyond one final latency number. Once per-attempt logging was added, a real request
   traced to 130s+, caused by retrying every key in a 12-key pool sequentially on any
   error. Fixed by capping retries at 3 attempts, treating `429`/`503` differently
   (rotate vs. short delay), and adding a 15s overall time budget.
4. **A time budget checked only between attempts doesn't bound a single hanging
   attempt.** The first version of the fix above still let one in-flight Gemini call
   run for 88s uninterrupted, because the budget check only ran before starting a new
   attempt. Fixed by also passing the remaining budget as `httpOptions.timeout` on the
   call itself, so the SDK aborts it once the budget is spent, regardless of whether
   another attempt would have been made.
5. **One failed database query could take down the whole server.** Express 4 doesn't
   catch errors from async route handlers, so an unreachable database became an unhandled
   rejection and Node exited. Reproduced by pointing the app at a dead database, then
   fixed with an async wrapper and a central error handler
   ([src/middleware/errors.ts](src/middleware/errors.ts)) that returns a `500`.
