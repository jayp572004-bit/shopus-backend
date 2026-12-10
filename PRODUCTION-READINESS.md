# ShopUs Production Readiness

## Required environment variables

Copy `./.env.example` to `./.env` for local development or
inject the variables through the deployment platform.

Required in every production deployment:

- `PORT`: HTTP listen port. The default is `8000`.
- `NODE_ENV`: Set to `production`.
- `URL`: MongoDB connection string.
- `JWT_SECRETKEY`: A random secret of at least 32 characters.
- `CORS_ORIGINS`: Exact comma-separated storefront/admin origins.
- `RAZORPAY_KEY_ID`: Razorpay API key ID.
- `RAZORPAY_KEY_SECRET`: Razorpay API key secret.

Optional or feature-specific:

- `JWT_EXPIRES_IN`: Defaults to `4d`.
- `RAZORPAY_WEBHOOK_SECRET`: Optional; required only to receive and verify webhook events.
- `MONGODB_DNS_SERVER`: DNS fallback for SRV resolution.
- `GMAIL_USER` and `GMAIL_APP_PASSWORD`: Required only for email features.
- `GEMINI_API_KEY` and `GEMINI_MODEL`: Required only for Gemini chatbot features.

Never commit or print secret values. Rotate existing credentials before deployment.

## Render environment setup

Render does not read `./.env`. In the API web service, open
**Environment** and add these variables:

- `CORS_ORIGINS`: the exact production storefront and admin origins, separated
  by commas, without paths. For example:
  `https://your-store.example,https://your-admin.example`.
`RAZORPAY_WEBHOOK_SECRET` is optional. Without it, the API still starts and
checkout payment signatures continue to be verified with
`RAZORPAY_KEY_SECRET`. The webhook endpoint returns `503` until a webhook
signing secret is configured, so asynchronous webhook updates are not processed.
If you enable webhooks, set the exact secret from the Razorpay dashboard; it is
separate from `RAZORPAY_KEY_SECRET`.

Save the changes and redeploy the API. Do not paste these values into source
files or commit them. Configure the other required production variables listed
above in the same Render service environment.

## Frontend API configuration

For same-origin hosting, both frontends can use `/api`.

For split-origin hosting, set `REACT_APP_API_URL` to the full backend API base
URL when building each React application:

```text
REACT_APP_API_URL=https://api.example.com/api
```

Set `CORS_ORIGINS` to exact browser origins, for example:

```text
CORS_ORIGINS=https://shop.example.com,https://admin.example.com
```

Do not use `*` with credentialed requests. Development origins are
`http://localhost:3000` and `http://localhost:3001`.

## MongoDB

Use MongoDB Atlas or a self-managed MongoDB replica set or sharded cluster.
Standalone MongoDB deployments cannot execute the application's transactions.

Before deployment:

1. Back up the database.
2. Confirm transaction support with a staging replica-set deployment.
3. Start the application and review startup index errors.
4. Do not let the application delete or merge duplicate records.
5. Resolve cart, review, payment, or webhook duplicate records manually.

Useful read-only duplicate checks:

```javascript
db.Cart.aggregate([
  { $match: { userId: { $exists: true } } },
  { $group: { _id: "$userId", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.Reviews.aggregate([
  { $match: { userId: { $exists: true }, productId: { $exists: true } } },
  { $group: { _id: { userId: "$userId", productId: "$productId" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.PaymentOrders.aggregate([
  { $match: { razorpayOrderId: { $exists: true } } },
  { $group: { _id: "$razorpayOrderId", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.RazorpayWebhookEvents.aggregate([
  { $match: { eventId: { $exists: true } } },
  { $group: { _id: "$eventId", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])
```

Verify required indexes:

```javascript
db.Cart.getIndexes()
db.Products.getIndexes()
db.Reviews.getIndexes()
db.PaymentOrders.getIndexes()
db.RazorpayWebhookEvents.getIndexes()
```

## Razorpay

Razorpay webhooks are optional for checkout. The backend verifies the checkout
payment signature with `RAZORPAY_KEY_SECRET`. If webhook delivery is enabled,
configure this endpoint:

```text
https://shopus-backend.onrender.com/api/payments/razorpay/webhook
```

Set `RAZORPAY_WEBHOOK_SECRET` to the same signing secret configured in Razorpay.
Without it, webhook requests are rejected and asynchronous webhook updates are
not processed. Test invalid signatures, replay, and captured/failed events only
in Razorpay test mode. Do not perform live financial operations during deployment.

## Refund workflow

Only authenticated administrators may initiate Razorpay refunds. The backend:

- derives the captured payment amount from the payment record and order;
- rejects refund amounts above the remaining captured amount;
- requires an idempotency key for duplicate prevention;
- calls Razorpay only through the server;
- records refunded amount, refund ID, status, timestamp, and initiating actor;
- does not mark full cancellation/restocking until a processed refund response
  is received;
- marks delivered refunds separately and does not restock delivered goods;
- treats pending, failed, and processed refunds differently.

Razorpay refund webhooks should target the same signed webhook URL. Configure
`refund.processed`, `refund.failed`, and `refund.pending` event delivery if the
Razorpay dashboard supports those events. Verify refund replay and
out-of-order events in test mode before production.

## Startup and health checks

In production:

```text
npm start
```

The server validates critical configuration, creates required indexes, checks
transaction support, and then starts listening.

Verify:

```text
GET /health
GET /
```

Example health response:

```json
{"success":true,"status":"ok"}
```

Use `/health` for liveness and `/health/ready` for dependency readiness.
`/health/ready` performs a MongoDB ping and returns `503` when MongoDB is
unavailable. It does not expose database host, credentials, or internal errors.

## Deployment

1. Restore only a tested backup.
2. Set all required environment variables in the deployment platform.
3. Build and deploy storefront/admin with the intended API base URL.
4. Verify CORS from both exact browser origins.
5. Verify MongoDB replica-set/sharded-cluster transaction support.
6. Run duplicate-record checks and review all startup output.
7. Configure Razorpay test webhook delivery.
8. Verify `/health` before routing traffic.
9. Roll back by restoring the previous application binary/build and database
   backup when a migration or index change is unsafe.

## Recommended deployment architecture

- Deploy the backend as one or more stateless containers behind HTTPS/TLS
  termination.
- Deploy the storefront and admin as static assets behind HTTPS.
- Prefer same-origin `/api` routing for both static apps.
- If storefront/admin and API use separate origins, set
  `REACT_APP_API_URL=https://api.example.com/api` during each frontend build
  and set exact `CORS_ORIGINS`.
- Use MongoDB Atlas or a managed replica set as the transaction-enabled
  database.
- Configure Razorpay test credentials and webhook delivery before controlled
  production release.

## Deployment release gates

Release only after:

1. HTTPS redirects and HSTS are verified at the edge.
2. Backend liveness and readiness endpoints are reachable.
3. MongoDB replica-set status, transaction support, indexes, and backups are verified.
4. Razorpay test-mode creation, verification, webhook, and refund flows pass.
5. Duplicate-data checks return no blocking duplicates.
6. Frontend source maps are disabled and static assets are cached safely.
7. Database, application, and webhook logs are retained and monitored.

## Live verification status

The following remain manual and have not been claimed as verified:

- MongoDB replica-set/sharded-cluster topology.
- Live transaction support.
- Database backup and restore execution.
- HTTPS certificate, redirect, and HSTS behavior.
- Reverse-proxy `/api` routing.
- Razorpay test-mode and live-dashboard webhook configuration.
- Docker runtime image build and container health check.
- Static-host caching and source-map availability.

## Rollback and backups

- Take a restorable MongoDB backup immediately before deployment.
- Keep the previous backend and frontend build artifacts available.
- Do not roll back payment or order records manually.
- Roll back application code first, then reconcile data only with a reviewed
  operations plan.
- Stop traffic before a destructive database change; no destructive automatic
  cleanup is performed by this application.
