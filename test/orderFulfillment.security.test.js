const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let order;
let product;
const database = {
  collection(name) {
    if (name === "Products") {
      return {
        async findOne(filter) {
          if (String(filter._id) !== String(product._id)) return null;
          return product;
        },
        async updateOne(filter, update) {
          if (String(filter._id) !== String(product._id)) {
            return { matchedCount: 0 };
          }
          if (update.$inc) {
            product.qty += update.$inc.qty;
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    }
    assert.equal(name, "Orders");
    return {
      async findOne(filter) {
        if (String(filter._id) !== String(order._id)) {
          return null;
        }
        return order;
      },
      async updateOne(filter, update) {
        if (
          String(filter._id) !== String(order._id) ||
          (filter.orderStatus && filter.orderStatus !== order.orderStatus) ||
          (filter.paymentStatus && filter.paymentStatus !== order.paymentStatus) ||
          (filter.paymentMethod && filter.paymentMethod !== order.paymentMethod)
        ) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        Object.assign(order, update.$set);
        if (update.$push?.statusHistory) {
          order.statusHistory = [
            ...(order.statusHistory || []),
            update.$push.statusHistory,
          ];
        }
        if (update.$push?.paymentHistory) {
          order.paymentHistory = [
            ...(order.paymentHistory || []),
            update.$push.paymentHistory,
          ];
        }
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  },
};

const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});
const {
  UpdateOrderStatus,
  CollectCODPayment,
} = require("../src/controllers/Admin.controllers");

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

const adminRequest = (statusBody = {}) => ({
  user: { _id: new ObjectId().toString(), role: "admin" },
  params: { id: order._id.toString() },
  body: statusBody,
});

test.beforeEach(() => {
  product = { _id: new ObjectId(), qty: 3 };
  order = {
    _id: new ObjectId(),
    orderStatus: "Placed",
    paymentStatus: "Pending",
    paymentMethod: "COD",
    items: [{ productId: product._id, quantity: 2 }],
  };
});

test("admin can perform valid delivery transitions", async () => {
  for (const status of ["Processing", "Shipped", "Delivered"]) {
    const response = createResponse();
    await UpdateOrderStatus(
      adminRequest({ status }),
      response,
    );
    assert.equal(response.statusCode, 200);
  }
  assert.equal(order.orderStatus, "Delivered");
  assert.equal(order.statusHistory.length, 3);
});

test("customer cannot mark an order delivered", async () => {
  const response = createResponse();
  await UpdateOrderStatus(
    {
      user: { _id: new ObjectId().toString(), role: "user" },
      params: { id: order._id.toString() },
      body: { status: "Delivered" },
    },
    response,
  );
  assert.equal(response.statusCode, 403);
  assert.equal(order.orderStatus, "Placed");
});

test("invalid transitions are rejected", async () => {
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Delivered" }),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(order.orderStatus, "Placed");
});

test("COD order is not automatically marked paid by delivery status", async () => {
  order.orderStatus = "Shipped";
  order.paymentStatus = "Pending";
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Delivered" }),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(order.paymentStatus, "Pending");
  assert.equal(order.codCollectedAt, undefined);
});

test("COD payment becomes paid only after authorized collection", async () => {
  order.orderStatus = "Delivered";
  const response = createResponse();
  await CollectCODPayment(
    adminRequest(),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(order.paymentStatus, "Paid");
  assert.equal(typeof order.codCollectedAt, "object");
  assert.equal(order.paymentHistory.length, 1);
});

test("COD payment collection is rejected before delivery", async () => {
  const response = createResponse();
  await CollectCODPayment(
    adminRequest(),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(order.paymentStatus, "Pending");
});

test("Razorpay payment cannot become paid through delivery status", async () => {
  order.paymentMethod = "Razorpay";
  order.orderStatus = "Shipped";
  order.paymentStatus = "Paid";
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Delivered" }),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(order.paymentStatus, "Paid");
  assert.equal(order.codCollectedAt, undefined);
});

test("duplicate status transitions are handled safely", async () => {
  order.orderStatus = "Processing";
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Processing" }),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(order.statusHistory?.length || 0, 0);
});

test("order and COD payment history record actor and timestamps", async () => {
  for (const status of ["Processing", "Shipped", "Delivered"]) {
    await UpdateOrderStatus(adminRequest({ status }), createResponse());
  }
  const statusEntry = order.statusHistory.at(-1);
  assert.equal(statusEntry.previousStatus, "Shipped");
  assert.equal(statusEntry.newStatus, "Delivered");
  assert.equal(statusEntry.updatedByRole, "admin");
  assert.ok(statusEntry.updatedAt instanceof Date);

  await CollectCODPayment(adminRequest(), createResponse());
  const paymentEntry = order.paymentHistory.at(-1);
  assert.equal(paymentEntry.previousStatus, "Pending");
  assert.equal(paymentEntry.newStatus, "Paid");
  assert.equal(paymentEntry.updatedByRole, "admin");
  assert.ok(paymentEntry.updatedAt instanceof Date);
});

test("unauthorized users cannot modify order history", async () => {
  const customerStatusResponse = createResponse();
  await UpdateOrderStatus(
    {
      user: { _id: new ObjectId().toString(), role: "seller" },
      params: { id: order._id.toString() },
      body: { status: "Processing" },
    },
    customerStatusResponse,
  );
  assert.equal(customerStatusResponse.statusCode, 403);

  const customerCollectionResponse = createResponse();
  await CollectCODPayment(
    {
      user: { _id: new ObjectId().toString(), role: "customer" },
      params: { id: order._id.toString() },
      body: {},
    },
    customerCollectionResponse,
  );
  assert.equal(customerCollectionResponse.statusCode, 403);
  assert.equal(order.statusHistory, undefined);
  assert.equal(order.paymentHistory, undefined);
});

test("eligible cancellation restores stock exactly once", async () => {
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Cancelled" }),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(order.orderStatus, "Cancelled");
  assert.equal(order.stockRestored, true);
  assert.equal(product.qty, 5);

  const duplicate = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Cancelled" }),
    duplicate,
  );
  assert.equal(duplicate.statusCode, 409);
  assert.equal(product.qty, 5);
});

test("delivered order cancellation does not restore stock", async () => {
  order.orderStatus = "Delivered";
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Cancelled" }),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(order.orderStatus, "Delivered");
  assert.equal(order.stockRestored, undefined);
  assert.equal(product.qty, 3);
});

test("paid Razorpay order cancellation is blocked pending refund workflow", async () => {
  order.paymentMethod = "Razorpay";
  order.paymentStatus = "Paid";
  order.orderStatus = "Processing";
  const response = createResponse();
  await UpdateOrderStatus(
    adminRequest({ status: "Cancelled" }),
    response,
  );
  assert.equal(response.statusCode, 409);
  assert.equal(order.orderStatus, "Processing");
  assert.equal(order.stockRestored, undefined);
  assert.equal(product.qty, 3);
});
