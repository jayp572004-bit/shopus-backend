const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

const customerId = new ObjectId();
const otherCustomerId = new ObjectId();
const ownOrderId = new ObjectId();
const otherOrderId = new ObjectId();

let orders;
const database = {
  collection(name) {
    assert.equal(name, "Orders");
    return {
      find(filter) {
        return {
          async toArray() {
            return orders.filter(
              (order) => String(order.userId) === String(filter.userId),
            );
          },
        };
      },
      async findOne(filter) {
        return (
          orders.find(
            (order) =>
              String(order._id) === String(filter._id) &&
              String(order.userId) === String(filter.userId),
          ) || null
        );
      },
    };
  },
};

require("../src/config/mongodb").MongodbData = async () => database;
const {
  UserOrders,
  UserOrderDetail,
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
  return response;
};

test.beforeEach(() => {
  orders = [
    { _id: ownOrderId, userId: customerId, grandTotal: 100 },
    { _id: otherOrderId, userId: otherCustomerId, grandTotal: 900 },
  ];
});

test("customer authorized access is limited to own orders", async () => {
  const ownResponse = createResponse();
  await UserOrderDetail(
    {
      user: { _id: customerId.toString(), role: "user" },
      params: { orderId: ownOrderId.toString() },
    },
    ownResponse,
  );
  assert.equal(ownResponse.statusCode, 200);
  assert.equal(String(ownResponse.body.order.userId), String(customerId));

  const listResponse = createResponse();
  await UserOrders(
    { user: { _id: customerId.toString(), role: "user" } },
    listResponse,
  );
  assert.equal(listResponse.statusCode, 200);
  assert.equal(listResponse.body.orders.length, 1);
  assert.equal(String(listResponse.body.orders[0].userId), String(customerId));
});

test("customer cannot access another customer's order", async () => {
  const response = createResponse();
  await UserOrderDetail(
    {
      user: { _id: customerId.toString(), role: "user" },
      params: { orderId: otherOrderId.toString() },
    },
    response,
  );

  assert.equal(response.statusCode, 404);
});

test("request body user ID cannot override authenticated order ownership", async () => {
  const response = createResponse();
  await UserOrderDetail(
    {
      user: { _id: customerId.toString(), role: "user" },
      params: { orderId: ownOrderId.toString() },
      body: { userId: otherCustomerId.toString() },
    },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(String(response.body.order.userId), String(customerId));
});
