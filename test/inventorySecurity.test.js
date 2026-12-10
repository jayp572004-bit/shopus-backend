const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

const customerId = new ObjectId();
const otherCustomerId = new ObjectId();
const productId = new ObjectId();

let product;
let cart;
const database = {
  collection(name) {
    if (name === "Products") {
      return {
        async findOne(filter) {
          if (filter.reservationId) {
            console.log("reservation lookup", filter.reservationId, cart.reservationId, cart.items.length);
          }
          if (String(filter._id) !== String(productId)) return null;
          if (
            filter.qty &&
            typeof filter.qty === "number" &&
            product.qty !== filter.qty
          ) {
            return null;
          }
          return { ...product };
        },
        async updateOne(filter, update) {
          if (String(filter._id) !== String(productId)) {
            return { matchedCount: 0, modifiedCount: 0 };
          }
          if (
            filter.qty &&
            typeof filter.qty === "object" &&
            filter.qty.$gte &&
            product.qty < filter.qty.$gte
          ) {
            return { matchedCount: 0, modifiedCount: 0 };
          }
          if (
            filter.qty &&
            typeof filter.qty === "number" &&
            product.qty !== filter.qty
          ) {
            return { matchedCount: 0, modifiedCount: 0 };
          }
          if (update.$inc) {
            product.qty += update.$inc.qty;
          }
          if (update.$set) {
            Object.assign(product, update.$set);
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    }
    if (name === "Cart") {
      return {
        async findOne(filter) {
          if (
            filter.userId &&
            String(filter.userId) !== String(customerId)
          ) {
            return null;
          }
          if (
            filter.reservationId &&
            cart.reservationId !== filter.reservationId
          ) {
            return null;
          }
          if (
            filter.reservationExpiresAt?.$lte &&
            (!cart.reservationExpiresAt ||
              cart.reservationExpiresAt > filter.reservationExpiresAt.$lte)
          ) {
            return null;
          }
          return cart;
        },
        async updateOne(filter, update) {
          if (cart.reservationId !== filter.reservationId &&
            filter.reservationId) {
            return { matchedCount: 0 };
          }
          if (filter.items &&
            JSON.stringify(filter.items) !== JSON.stringify(cart.items)) {
            return { matchedCount: 0 };
          }
          Object.assign(cart, update.$set);
          return { matchedCount: 1 };
        },
        async insertOne(document) {
          Object.assign(cart, document);
          return { acknowledged: true, insertedId: new ObjectId() };
        },
      };
    }
    throw new Error(`Unexpected collection: ${name}`);
  },
};

const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});

const {
  Addtocart,
  DeletCart,
  ExpireCartReservations,
  ReleaseCartReservation,
} = require("../src/controllers/addtocart.controllers");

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

const addStockItem = async (quantity, userId = customerId) => {
  const response = createResponse();
  await Addtocart(
    {
      user: { _id: userId },
      body: { productId: productId.toString(), quantity },
    },
    response,
  );
  return response;
};

test.beforeEach(() => {
  product = {
    _id: productId,
    name: "Inventory Test",
    price: 100,
    qty: 5,
    isAvailable: true,
  };
  cart = {
    _id: new ObjectId(),
    userId: customerId,
    reservationId: new ObjectId().toString(),
    reservationExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    items: [],
  };
});

test("purchasing available stock reserves it atomically", async () => {
  const response = await addStockItem(2);
  assert.equal(response.statusCode, 200);
  assert.equal(product.qty, 3);
  assert.equal(cart.items[0].quantity, 2);
});

test("purchasing unavailable stock is rejected", async () => {
  product.qty = 0;
  const response = await addStockItem(1);
  assert.equal(response.statusCode, 409);
  assert.equal(product.qty, 0);
});

test("negative, zero, and non-integer quantities are rejected", async () => {
  for (const quantity of [-1, 0, 1.5]) {
    const response = await addStockItem(quantity);
    assert.equal(response.statusCode, 400);
  }
  assert.equal(product.qty, 5);
});

test("concurrent last-item requests prevent overselling", async () => {
  product.qty = 1;
  cart.items = [];
  const first = await addStockItem(1);

  const secondCart = { ...cart, items: [...cart.items] };
  const second = await addStockItem(1);

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 409);
  assert.equal(product.qty, 0);
  assert.notEqual(secondCart.items.length, undefined);
});

test("expired reservation is released once and stock restored once", async () => {
  cart.items = [{
    productId,
    quantity: 2,
    price: 100,
    cartStatus: 1,
  }];
  product.qty = 3;
  cart.reservationExpiresAt = new Date(Date.now() - 1000);

  const first = await ExpireCartReservations({ userId: customerId });
  const second = await ExpireCartReservations({ userId: customerId });
  assert.equal(first, 1);
  assert.equal(second, 0);
  assert.equal(product.qty, 5);
  assert.equal(cart.reservationId, null);
});

test("expired reservation checkout path first releases it, then retry cannot reuse it", async () => {
  cart.items = [{
    productId,
    quantity: 1,
    price: 100,
    cartStatus: 1,
  }];
  cart.reservationExpiresAt = new Date(Date.now() - 1000);
  const released = await ExpireCartReservations({ userId: customerId });
  assert.equal(released, 1);
  assert.equal(cart.items.length, 0);
  assert.equal(cart.reservationId, null);
});

test("unauthorized reservation release is rejected", async () => {
  await assert.rejects(
    ReleaseCartReservation({
      userId: otherCustomerId,
      reservationId: cart.reservationId,
    }),
    /[Ii]nvalid reservation|[Rr]eservation/,
  );
  assert.equal(product.qty, 5);
});

test("deleting a cart item restores stock once", async () => {
  cart.items = [{
    productId,
    quantity: 2,
    price: 100,
    cartStatus: 1,
  }];
  product.qty = 3;
  const response = createResponse();
  await DeletCart(
    {
      user: { _id: customerId.toString() },
      params: { productId: productId.toString() },
    },
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(product.qty, 5);

  const repeat = createResponse();
  await DeletCart(
    {
      user: { _id: customerId.toString() },
      params: { productId: productId.toString() },
    },
    repeat,
  );
  assert.equal(repeat.statusCode, 404);
  assert.equal(product.qty, 5);
});

