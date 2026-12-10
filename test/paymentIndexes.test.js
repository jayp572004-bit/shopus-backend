const test = require("node:test");
const assert = require("node:assert/strict");

const state = {
  paymentDuplicates: [],
  paymentIndexes: [],
  eventIndexes: [],
  creations: [],
};

const makeCollection = (name) => ({
  listIndexes() {
    return {
      toArray: async () =>
        name === "PaymentOrders"
          ? state.paymentIndexes
          : state.eventIndexes,
    };
  },
  aggregate() {
    return { toArray: async () => state.paymentDuplicates };
  },
  async createIndex(keys, options) {
    state.creations.push({ name, keys, options });
  },
});

const database = {
  collection(name) {
    return makeCollection(name);
  },
};

const { EnsurePaymentIndexes } = require("../src/config/mongodb");

test.beforeEach(() => {
  state.paymentDuplicates = [];
  state.paymentIndexes = [];
  state.eventIndexes = [];
  state.creations = [];
});

test("creates Razorpay payment and webhook idempotency indexes", async () => {
  await EnsurePaymentIndexes(database);

  assert.ok(state.creations.some(
    (entry) =>
      entry.name === "PaymentOrders" &&
      entry.keys.razorpayOrderId === 1 &&
      entry.options.unique === true,
  ));
  assert.ok(state.creations.some(
    (entry) =>
      entry.name === "RazorpayWebhookEvents" &&
      entry.keys.eventId === 1 &&
      entry.options.unique === true,
  ));
});

test("blocks payment indexes when duplicate Razorpay order records exist", async () => {
  state.paymentDuplicates = [
    { _id: "order_duplicate", count: 2 },
  ];

  await assert.rejects(
    EnsurePaymentIndexes(database),
    /Duplicate Razorpay payment-order records exist/,
  );
  assert.equal(state.creations.length, 0);
});
