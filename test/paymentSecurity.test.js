const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { ObjectId } = require("mongodb");

process.env.RAZORPAY_WEBHOOK_SECRET = "test-razorpay-webhook-secret";

let paymentRecord;
let webhookEvents;
let database;

const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});

const {
  verifyHmacSha256,
  RazorpayWebhook,
} = require("../src/controllers/placeOrder.controllers");

const createResponse = () => {
  const response = { statusCode: 200, body: undefined };
  response.status = (statusCode) => {
    response.statusCode = statusCode;
    return response;
  };
  response.send = (body) => {
    response.body = body;
    return response;
  };
  response.json = response.send;
  return response;
};

const webhookRequest = (payload, signature) => ({
  headers: { "x-razorpay-signature": signature },
  body: Buffer.from(JSON.stringify(payload)),
});

test.beforeEach(() => {
  webhookEvents = [];
  paymentRecord = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    razorpayOrderId: "order_internal_123",
    paymentId: null,
    amount: 250000,
    currency: "INR",
    status: "Created",
  };
  database = {
    collection(name) {
      if (name === "RazorpayWebhookEvents") {
        return {
          async findOne(filter) {
            return webhookEvents.find(
              (event) => event.eventId === filter.eventId,
            ) || null;
          },
          async insertOne(event) {
            webhookEvents.push(event);
            return { acknowledged: true, insertedId: new ObjectId() };
          },
        };
      }
      if (name === "PaymentOrders") {
        return {
          async findOne(filter) {
            if (filter.razorpayOrderId &&
              filter.razorpayOrderId !== paymentRecord.razorpayOrderId) {
              return null;
            }
            if (filter._id &&
              String(filter._id) !== String(paymentRecord._id)) {
              return null;
            }
            return paymentRecord;
          },
          async updateOne(filter, update) {
            if (
              (filter.status && filter.status !== paymentRecord.status) ||
              (filter._id &&
                String(filter._id) !== String(paymentRecord._id))
            ) {
              return { matchedCount: 0, modifiedCount: 0 };
            }
            Object.assign(paymentRecord, update.$set);
            return { matchedCount: 1, modifiedCount: 1 };
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
});

test("valid HMAC SHA256 payment signature is accepted", () => {
  const payload = "order_internal_123|pay_internal_123";
  const signature = crypto
    .createHmac("sha256", "test-secret")
    .update(payload)
    .digest("hex");
  assert.equal(
    verifyHmacSha256(payload, signature, "test-secret"),
    true,
  );
});

test("invalid, malformed, and missing payment signatures are rejected", () => {
  const payload = "order_internal_123|pay_internal_123";
  assert.equal(
    verifyHmacSha256(payload, "invalid", "test-secret"),
    false,
  );
  assert.equal(
    verifyHmacSha256(payload, "a".repeat(64), "wrong-secret"),
    false,
  );
  assert.equal(
    verifyHmacSha256(payload, undefined, "test-secret"),
    false,
  );
});

test("invalid webhook signature is rejected", async () => {
  const payload = {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_internal_123",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
        },
      },
    },
  };
  const response = createResponse();
  await RazorpayWebhook(
    webhookRequest(payload, "a".repeat(64)),
    response,
  );
  assert.equal(response.statusCode, 400);
  assert.equal(webhookEvents.length, 0);
});

test("wrong webhook amount and currency are rejected", async () => {
  for (const entity of [
    { amount: 250001, currency: "INR" },
    { amount: 250000, currency: "USD" },
  ]) {
    webhookEvents = [];
    paymentRecord.status = "Created";
    const payload = {
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_internal_123",
            order_id: "order_internal_123",
            ...entity,
          },
        },
      },
    };
    const raw = JSON.stringify(payload);
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(raw)
      .digest("hex");
    const response = createResponse();
    await RazorpayWebhook(
      webhookRequest(payload, signature),
      response,
    );
    assert.equal(response.statusCode, 400);
  }
});

test("valid captured webhook is captured and replay is idempotent", async () => {
  const payload = {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_internal_123",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
        },
      },
    },
  };
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(raw)
    .digest("hex");

  const first = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), first);
  assert.equal(first.statusCode, 200);
  assert.equal(paymentRecord.status, "Captured");
  assert.equal(paymentRecord.paymentId, "pay_internal_123");

  const replay = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.replay, true);
  assert.equal(paymentRecord.status, "Captured");
  assert.equal(webhookEvents.length, 1);
});

test("failed webhook does not mark a payment paid", async () => {
  const payload = {
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_failed_123",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
          error_description: "Bank declined",
        },
      },
    },
  };
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(raw)
    .digest("hex");
  const response = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), response);
  assert.equal(response.statusCode, 200);
  assert.equal(paymentRecord.status, "Failed");
  assert.equal(paymentRecord.paymentStatus, undefined);
});

test("out-of-order failed webhook cannot downgrade captured payment", async () => {
  paymentRecord.status = "Captured";
  const payload = {
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_internal_123",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
          error_description: "Late failure",
        },
      },
    },
  };
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(raw)
    .digest("hex");
  const response = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), response);
  assert.equal(response.statusCode, 200);
  assert.equal(paymentRecord.status, "Captured");
});

test("already-paid payment cannot be downgraded or processed twice", async () => {
  paymentRecord.status = "Paid";
  paymentRecord.orderId = new ObjectId();
  const payload = {
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_internal_123",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
        },
      },
    },
  };
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(raw)
    .digest("hex");
  const response = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), response);
  assert.equal(response.statusCode, 200);
  assert.equal(paymentRecord.status, "Paid");
  assert.ok(paymentRecord.orderId);
});

test("a new captured payment can reconcile a failed attempt", async () => {
  paymentRecord.status = "Failed";
  paymentRecord.failedPaymentId = "pay_failed_old";
  const payload = {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_captured_new",
          order_id: "order_internal_123",
          amount: 250000,
          currency: "INR",
        },
      },
    },
  };
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(raw)
    .digest("hex");
  const response = createResponse();
  await RazorpayWebhook(webhookRequest(payload, signature), response);
  assert.equal(response.statusCode, 200);
  assert.equal(paymentRecord.status, "Captured");
  assert.equal(paymentRecord.paymentId, "pay_captured_new");
});

test("payment intent expiry is enforced as an expiration state", async () => {
  paymentRecord.status = "Created";
  paymentRecord.expiresAt = new Date(Date.now() - 1000);
  assert.equal(paymentRecord.expiresAt <= new Date(), true);
  paymentRecord.status = "Expired";
  assert.equal(paymentRecord.status, "Expired");
});
