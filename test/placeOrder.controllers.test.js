const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const crypto = require("crypto");

const userId = new ObjectId();
const productId = new ObjectId();
let database;
let fetchedPayment = null;
let paymentFetchCount = 0;
const paymentSecret = "test-payment-secret";

process.env.RAZORPAY_KEY_ID = "test-payment-key";
process.env.RAZORPAY_KEY_SECRET = paymentSecret;
const razorpayPath = require.resolve("razorpay");
require(razorpayPath);
require.cache[razorpayPath].exports = class RazorpayStub {
  constructor() {
    this.orders = {
      async create() {
        return { id: "razorpay-order", amount: 9000, currency: "INR" };
      },
    };
    this.payments = {
      async fetch() {
        paymentFetchCount += 1;
        return fetchedPayment;
      },
      async capture() {
        return fetchedPayment;
      },
    };
  }
};

const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});

const { PlaceOrder, VerifyRazorpayPayment } = require("../src/controllers/placeOrder.controllers");

const createDatabase = ({
  cartExpiration = new Date(Date.now() + 60 * 60 * 1000),
  paymentRecord = null,
} = {}) => {
  const cart = {
    _id: new ObjectId(),
    userId,
    reservationId: new ObjectId().toString(),
    reservationExpiresAt: cartExpiration,
    items: [
      {
        productId,
        quantity: 2,
        price: 25,
        total: 50,
        cartStatus: 1,
      },
    ],
  };

  const product = {
    _id: productId,
    name: "Test item",
    price: 25,
    qty: 3,
    sellerId: "seller-id",
  };
  const orders = [];
  const payment = paymentRecord;

  return {
    cart,
    product,
    payment,
    orders,
    collection(name) {
      if (name === "Cart") {
        return {
          async findOne(filter) {
            if (filter.reservationExpiresAt) {
              if (
                filter.reservationExpiresAt.$lte &&
                cart.reservationExpiresAt >
                  filter.reservationExpiresAt.$lte
              ) {
                return null;
              }
              if (
                filter.reservationExpiresAt.$gt &&
                cart.reservationExpiresAt <=
                  filter.reservationExpiresAt.$gt
              ) {
                return null;
              }
              if (
                filter.reservationId &&
                filter.reservationId !== cart.reservationId
              ) {
                return null;
              }
              if (filter.items?.$ne && cart.items.length === 0) {
                return null;
              }
              return cart;
            }
            return String(filter.userId) === String(userId) ? cart : null;
          },
          async updateOne(filter, update) {
            if (
              String(filter._id) !== String(cart._id) ||
              (filter.reservationId &&
                filter.reservationId !== cart.reservationId)
            ) {
              return { matchedCount: 0 };
            }
            Object.assign(cart, update.$set);
            return { matchedCount: 1 };
          },
        };
      }

      if (name === "Products") {
        return {
          async findOne(filter) {
            return String(filter._id) === String(productId) ? product : null;
          },
          async updateOne(filter, update) {
            if (
              String(filter._id) !== String(productId) ||
              (
                filter.qty !== undefined &&
                Number(filter.qty) !== Number(product.qty)
              )
            ) {
              return { matchedCount: 0 };
            }
            if (update.$set) {
              Object.assign(product, update.$set);
            }
            if (update.$inc) {
              product.qty = Number(product.qty) + update.$inc.qty;
            }
            return { matchedCount: 1 };
          },
        };
      }

      if (name === "PaymentOrders") {
        return {
          async findOne(filter) {
            if (
              (filter._id && String(filter._id) !== String(payment?._id)) ||
              (filter.userId && String(filter.userId) !== String(userId)) ||
              (filter.razorpayOrderId &&
                filter.razorpayOrderId !== payment?.razorpayOrderId)
            ) {
              return null;
            }
            return payment;
          },
          async updateOne(filter, update) {
            if (
              filter.status &&
              typeof filter.status === "object" &&
              filter.status.$in &&
              !filter.status.$in.includes(payment.status)
            ) {
              return { matchedCount: 0, modifiedCount: 0 };
            }
            if (
              !payment ||
              String(filter._id) !== String(payment._id) ||
              (filter.status && filter.status !== payment.status) ||
              (filter.paymentId && filter.paymentId !== payment.paymentId)
            ) {
              return { matchedCount: 0, modifiedCount: 0 };
            }
            Object.assign(payment, update.$set || {});
            for (const field of Object.keys(update.$unset || {})) {
              delete payment[field];
            }
            return { matchedCount: 1, modifiedCount: 1 };
          },
        };
      }

      if (name === "Orders") {
        return {
          async insertOne(order) {
            const insertedId = new ObjectId();
            orders.push({ ...order, _id: insertedId });
            return { acknowledged: true, insertedId };
          },
        };
      }

      throw new Error(`Unexpected collection: ${name}`);
    },
  };
};

const placeOrder = async () => {
  let status;
  let body;
  const response = {
    status(code) {
      status = code;
      return this;
    },
    send(data) {
      body = data;
      return this;
    },
  };

  await PlaceOrder(
    {
      user: { _id: userId },
      body: {
        name: "Test Customer",
        phone: "6352704160",
        address: "123 Example Road",
        city: "Test City",
        state: "Test State",
        pincode: "123456",
        paymentMethod: "COD",
      },
    },
    response,
  );
  return { status, body };
};

const verifyPayment = async (orderId, paymentId) => {
  let status;
  let body;
  const response = {
    status(code) {
      status = code;
      return this;
    },
    send(data) {
      body = data;
      return this;
    },
  };
  const signature = crypto
    .createHmac("sha256", paymentSecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  await VerifyRazorpayPayment(
    {
      user: { _id: userId },
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      },
    },
    response,
  );
  return { status, body };
};

test("places a COD order and clears its reserved cart atomically", async () => {
  database = createDatabase();

  const response = await placeOrder();

  assert.equal(response.status, 200);
  assert.equal(database.orders.length, 1);
  assert.equal(database.orders[0].items[0].quantity, 2);
  assert.equal(database.orders[0].paymentMethod, "COD");
  assert.equal(database.cart.items.length, 0);
  assert.equal(database.cart.reservationId, null);
  assert.equal(database.cart.reservationExpiresAt, null);
});

test("does not create another order after the cart has been cleared", async () => {
  database = createDatabase();

  const firstResponse = await placeOrder();
  const secondResponse = await placeOrder();

  assert.equal(firstResponse.status, 200);
  assert.equal(secondResponse.status, 400);
  assert.equal(database.orders.length, 1);
});

test("refuses an expired online payment without capturing or placing an order", async () => {
  const cartReservationId = new ObjectId().toString();
  database = createDatabase({
    cartExpiration: new Date(Date.now() - 1000),
    paymentRecord: {
      _id: new ObjectId(),
      userId,
      razorpayOrderId: "razorpay-expired-order",
      cartReservationId,
      amount: 9000,
      currency: "INR",
      status: "Created",
      items: [],
      expiresAt: new Date(Date.now() - 1000),
    },
  });
  database.cart.reservationId = cartReservationId;
  paymentFetchCount = 0;
  fetchedPayment = {
    order_id: "razorpay-expired-order",
    amount: 9000,
    currency: "INR",
    status: "captured",
  };

  const response = await verifyPayment(
    "razorpay-expired-order",
    "razorpay-expired-payment",
  );

  assert.equal(response.status, 409);
  assert.equal(database.orders.length, 0);
  assert.equal(database.payment.status, "Expired");
});

test("finalizes a captured payment once and clears its stock reservation", async () => {
  const cartReservationId = new ObjectId().toString();
  database = createDatabase({
    paymentRecord: {
      _id: new ObjectId(),
      userId,
      razorpayOrderId: "razorpay-valid-order",
      cartReservationId,
      amount: 9000,
      currency: "INR",
      items: [{ productId, name: "Test item", quantity: 2 }],
      subtotal: 50,
      discountAmount: 0,
      shippingCharge: 40,
      grandTotal: 90,
      address: { name: "Test Customer" },
      status: "Created",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    },
  });
  database.cart.reservationId = cartReservationId;
  paymentFetchCount = 0;
  fetchedPayment = {
    order_id: "razorpay-valid-order",
    amount: 9000,
    currency: "INR",
    status: "captured",
  };

  const response = await verifyPayment(
    "razorpay-valid-order",
    "razorpay-valid-payment",
  );
  const retryResponse = await verifyPayment(
    "razorpay-valid-order",
    "razorpay-valid-payment",
  );

  assert.equal(response.status, 200);
  assert.equal(retryResponse.status, 200);
  assert.equal(database.orders.length, 1);
  assert.equal(database.payment.status, "Paid");
  assert.equal(database.cart.items.length, 0);
  assert.equal(database.cart.reservationId, null);
});
