const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let order;
let paymentRecord;
let refundCalls;
let refundResult;

const razorpayPath = require.resolve("razorpay");
require(razorpayPath);
require.cache[razorpayPath].exports = class RazorpayStub {
  constructor() {
    this.refunds = {
      async create(payload) {
        refundCalls.push(payload);
        if (refundResult instanceof Error) {
          throw refundResult;
        }
        return refundResult;
      },
    };
  }
};

const database = {
  collection(name) {
    if (name === "Orders") {
      return {
        async findOne(filter) {
          if (String(filter._id) !== String(order._id)) return null;
          return order;
        },
        async updateOne(filter, update, options) {
          if (String(filter._id) !== String(order._id)) {
            return { matchedCount: 0 };
          }
          if (update.$set) Object.assign(order, update.$set);
          if (update.$push?.refundHistory) {
            order.refundHistory = [
              ...(order.refundHistory || []),
              update.$push.refundHistory,
            ];
          }
          if (update.$push?.statusHistory) {
            order.statusHistory = [
              ...(order.statusHistory || []),
              update.$push.statusHistory,
            ];
          }
          if (update.$inc) {
            return { matchedCount: 1 };
          }
          return { matchedCount: 1 };
        },
      };
    }
    if (name === "PaymentOrders") {
      return {
        async findOne() {
          return paymentRecord;
        },
      };
    }
    if (name === "Products") {
      return {
        async updateOne() {
          return { matchedCount: 1 };
        },
      };
    }
    throw new Error(`Unexpected collection: ${name}`);
  },
};

const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});

const { RefundRazorpayOrder } =
  require("../src/controllers/Admin.controllers");

process.env.RAZORPAY_KEY_ID = "test-key";
process.env.RAZORPAY_KEY_SECRET = "test-secret";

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
  return response;
};

const adminRequest = (body = {}) => ({
  user: { _id: new ObjectId().toString(), role: "admin" },
  params: { id: order._id.toString() },
  body,
});

test.beforeEach(() => {
  refundCalls = [];
  refundResult = {
    id: "rf_mock_processed",
    status: "processed",
  };
  paymentRecord = {
    razorpayOrderId: "order_mock",
    amount: 50000,
  };
  order = {
    _id: new ObjectId(),
    paymentMethod: "Razorpay",
    paymentStatus: "Paid",
    paymentId: "pay_mock",
    razorpayOrderId: "order_mock",
    grandTotal: 500,
    orderStatus: "Processing",
    items: [{ productId: new ObjectId(), quantity: 1 }],
  };
});

test("admin can initiate a server-valid partial refund", async () => {
  const response = createResponse();
  await RefundRazorpayOrder(
    adminRequest({
      amount: 100,
      idempotencyKey: "refund-partial-1",
    }),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(refundCalls.length, 1);
  assert.equal(refundCalls[0].payment_id, "pay_mock");
  assert.equal(refundCalls[0].amount, 10000);
  assert.equal(order.paymentStatus, "Partially Refunded");
  assert.equal(order.refundHistory.length, 1);
});

test("refund amount cannot exceed remaining captured amount", async () => {
  order.refundHistory = [
    {
      idempotencyKey: "refund-existing",
      amountPaise: 30000,
      status: "Processed",
    },
  ];
  const response = createResponse();
  await RefundRazorpayOrder(
    adminRequest({ amount: 250 }),
    response,
  );
  assert.equal(response.statusCode, 400);
  assert.equal(refundCalls.length, 0);
});

test("duplicate refund idempotency key is rejected", async () => {
  order.refundHistory = [
    {
      idempotencyKey: "duplicate-refund",
      amountPaise: 10000,
      status: "Processed",
    },
  ];
  const response = createResponse();
  await RefundRazorpayOrder(
    adminRequest({
      amount: 100,
      idempotencyKey: "duplicate-refund",
    }),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(refundCalls.length, 0);
});

test("customer cannot initiate refund", async () => {
  const response = createResponse();
  await RefundRazorpayOrder(
    {
      user: { _id: new ObjectId().toString(), role: "user" },
      params: { id: order._id.toString() },
      body: { amount: 100 },
    },
    response,
  );
  assert.equal(response.statusCode, 403);
  assert.equal(refundCalls.length, 0);
});

test("Razorpay refund failure is recorded safely", async () => {
  refundResult = Object.assign(new Error("refund failed"), {
    error: { description: "Mocked gateway failure" },
  });
  const response = createResponse();
  await RefundRazorpayOrder(
    adminRequest({
      amount: 100,
      idempotencyKey: "failed-refund",
    }),
    response,
  );
  assert.equal(response.statusCode, 502);
  assert.equal(refundCalls.length, 1);
  assert.equal(order.refundHistory.length, 1);
  assert.equal(order.refundHistory[0].status, "Failed");
});
