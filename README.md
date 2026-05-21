# Payment Gateway — Backend Assignment

A payment processing system built with **Node.js + Express** that simulates real-world payment gateway behavior including retries, idempotency, concurrency control, webhooks, and circuit breaking.

---

## Table of Contents

- [Tech Stack](#tech-stack)
- [Architecture Overview](#architecture-overview)
- [Prerequisites](#prerequisites)
- [Setup & Installation](#setup--installation)
- [Running the App](#running-the-app)
- [Running Tests](#running-tests)
- [API Reference](#api-reference)
- [Key Design Decisions](#key-design-decisions)

---

## Tech Stack

| Layer        | Technology              |
|--------------|-------------------------|
| Runtime      | Node.js 18+             |
| Framework    | Express.js              |
| Database     | PostgreSQL               |
| Cache / Lock | Redis (ioredis)         |
| Queue        | Bull (Redis-backed)     |
| Logging      | Winston                  |
| Validation   | express-validator        |
| Rate Limiting| express-rate-limit       |
| Testing      | Jest + Supertest         |

---

## Architecture Overview

```
Client
  │
  ▼
Express API (rate limit + validation)
  │
  ├── Idempotency Middleware  ──► Redis (cache response 24h)
  │
  ▼
Payment Controller
  │
  ▼
Payment Service
  ├── Distributed Lock (Redis)      ← prevents concurrent processing
  ├── Gateway Service (simulated)   ← random success/fail/timeout/decline
  │     └── Circuit Breaker         ← stops calling dead gateway
  └── Retry Queue (Bull + Redis)    ← exponential backoff retries
        │
        ▼
    DB (PostgreSQL)
    └── State Machine: PENDING → PROCESSING → SUCCESS / FAILED
```

---

## Prerequisites

Make sure you have these installed:

- [Node.js 18+](https://nodejs.org)
- [PostgreSQL 14+](https://www.postgresql.org/)
- [Redis 6+](https://redis.io/)

---

## Setup & Installation

### 1. Clone and install dependencies

```bash
git clone <repo-url>
cd payment-gateway
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` with your local database and Redis credentials:

```env
PORT=3000
NODE_ENV=development

DB_HOST=localhost
DB_PORT=5432
DB_NAME=payment_gateway
DB_USER=postgres
DB_PASSWORD=yourpassword

REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

MAX_RETRIES=3
BASE_RETRY_DELAY_MS=1000
GATEWAY_TIMEOUT_MS=5000

CB_FAILURE_THRESHOLD=5
CB_RECOVERY_TIME_MS=30000
```

### 3. Create the database

```bash
# Connect to PostgreSQL and create the database
psql -U postgres -c "CREATE DATABASE payment_gateway;"
```

### 4. Run database migrations

```bash
npm run migrate
```

This creates the `payments` and `webhook_events` tables with all indexes and triggers.

---

## Running the App

**Development (with auto-reload):**

```bash
npm run dev
```

**Production:**

```bash
npm start
```

Server starts at `http://localhost:3000`

---

## Running Tests

```bash
# Run all tests
npm test

# Run with coverage report
npm run test:coverage
```

Tests use mocks for DB and Redis, so no external services needed to run tests.

---

## API Reference

### POST `/api/payments`

Initiate a new payment. Processing starts immediately in the background.

**Request:**

```json
{
  "amount": 1500.00,
  "currency": "INR",
  "description": "Order #12345",
  "metadata": {
    "orderId": "12345",
    "customerId": "cust-001"
  }
}
```

**Headers (optional):**

```
Idempotency-Key: your-unique-key-here
```

> If you send the same `Idempotency-Key` twice, the second request returns the original payment — no duplicate is created.

**Response (201):**

```json
{
  "message": "Payment initiated",
  "payment": {
    "id": "uuid",
    "amount": 1500,
    "currency": "INR",
    "status": "PENDING",
    "retryCount": 0,
    "maxRetries": 3,
    "createdAt": "2024-01-01T10:00:00Z"
  }
}
```

---

### GET `/api/payments/:id`

Get the current status of a payment.

**Response (200):**

```json
{
  "payment": {
    "id": "uuid",
    "amount": 1500,
    "currency": "INR",
    "status": "SUCCESS",
    "gatewayRef": "GW-1234567-ABC",
    "retryCount": 1,
    "createdAt": "...",
    "updatedAt": "..."
  }
}
```

Possible `status` values: `PENDING`, `PROCESSING`, `SUCCESS`, `FAILED`

---

### POST `/api/payments/:id/retry`

Manually trigger a retry for a stuck or failed payment.

**Response (200):**

```json
{
  "message": "Payment retry initiated",
  "payment": { "id": "...", "status": "PROCESSING" }
}
```

---

### POST `/api/webhooks`

Receive asynchronous payment status updates from the gateway.

**Request:**

```json
{
  "payment_id": "uuid",
  "event_type": "payment.success",
  "payload": {
    "gateway_ref": "GW-999",
    "reason": null
  }
}
```

Supported event types: `payment.success`, `payment.failed`, `payment.pending`

**Response always 200** — even for duplicates or conflicts (standard gateway practice).

```json
{
  "received": true,
  "processed": true,
  "newStatus": "SUCCESS"
}
```

---

### GET `/api/payments/health`

System health check — includes circuit breaker state.

```json
{
  "status": "ok",
  "timestamp": "2024-01-01T10:00:00Z",
  "circuitBreaker": {
    "state": "CLOSED",
    "failureCount": 0,
    "lastFailureTime": null
  }
}
```

---

## Key Design Decisions

### 1. Payment State Machine

Payments flow through strictly controlled states:

```
PENDING → PROCESSING → SUCCESS
                     ↘ FAILED

PROCESSING → PENDING (on retry)
```

Invalid transitions (e.g. `SUCCESS → FAILED`) are rejected at the model level. This prevents race conditions where two processes try to apply conflicting updates.

### 2. Idempotency

Two layers:
- **Redis cache**: Caches the HTTP response for `Idempotency-Key` header for 24 hours. Identical requests return the same cached response.
- **DB check**: `idempotency_key` column with a `UNIQUE` constraint ensures no duplicate payments even if Redis is down.

### 3. Distributed Lock (Concurrency Control)

Before processing a payment, we acquire a Redis lock using `SET NX PX` (atomic set-if-not-exists). Only one instance can hold the lock at a time. The lock is released via a Lua script that checks ownership (prevents accidental unlock by wrong process).

If the lock can't be acquired → 409 response.

### 4. Retry with Exponential Backoff

On gateway failure, retries are scheduled with:

```
Delay = baseDelay × 2^(retryCount - 1) ± 10% jitter
```

| Attempt | Base Delay |
|---------|-----------|
| 1       | ~1 second  |
| 2       | ~2 seconds |
| 3       | ~4 seconds |

Permanent failures (e.g. card declined) skip retry entirely.

### 5. Circuit Breaker

Tracks gateway failures. After `CB_FAILURE_THRESHOLD` failures:
- State goes **OPEN** — all gateway calls blocked immediately
- After `CB_RECOVERY_TIME_MS` — state goes **HALF_OPEN** (probe allowed)
- On probe success → **CLOSED** again

Prevents cascading failures when the external gateway is down.

### 6. Queue-based Retries (Bonus)

Retries are added to a Bull queue with a delay. Bull persists jobs in Redis, so retries survive server restarts. If Bull/Redis is unavailable, the retry is still saved in PostgreSQL (`next_retry_at` column) for a polling fallback.

### 7. Webhook Idempotency

Webhooks from gateways can arrive more than once. We handle:
- **Duplicate payloads** — detected by matching `payment_id + event_type + payload`, ignored silently
- **Early callbacks** — gateway responded before payment was saved, event is recorded but ignored
- **Terminal state conflicts** — once a payment is `SUCCESS` or `FAILED`, no webhook can change it
- **Always return 200** — returning non-200 to a gateway causes it to retry forever

---

## Project Structure

```
src/
├── config/
│   ├── index.js          # All config from env vars
│   ├── database.js       # PostgreSQL pool
│   ├── redis.js          # Redis client
│   └── migrate.js        # DB migration runner
├── controllers/
│   ├── paymentController.js
│   └── webhookController.js
├── services/
│   ├── paymentService.js  # Core business logic
│   ├── gatewayService.js  # External gateway simulation
│   └── webhookService.js  # Webhook processing
├── models/
│   ├── payment.js         # DB queries + state machine
│   └── webhookEvent.js
├── queues/
│   └── paymentQueue.js    # Bull retry queue
├── middleware/
│   ├── idempotency.js
│   ├── rateLimiter.js
│   ├── validate.js
│   └── errorHandler.js
├── utils/
│   ├── logger.js          # Winston logger
│   ├── lock.js            # Distributed Redis lock
│   └── circuitBreaker.js  # Circuit breaker pattern
├── routes/
│   ├── paymentRoutes.js
│   └── webhookRoutes.js
└── app.js
tests/
├── payment.test.js        # Service layer + retry logic
├── webhook.test.js        # Webhook edge cases
├── circuitBreaker.test.js # Circuit breaker states
└── api.test.js            # HTTP layer (supertest)
```
