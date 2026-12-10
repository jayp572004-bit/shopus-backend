const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let database;
const mongodb = require("../src/config/mongodb");
mongodb.MongodbData = async () => database;
mongodb.WithTransaction = async (operation) => operation(database, {});

const {
  Addtocart,
  DeletCart,
  ExpireCartReservations,
  UpdateCarts,
} = require("../src/controllers/addtocart.controllers");

const userId = new ObjectId();
const productId = new ObjectId();

const createDatabase = ({ stock, cartQuantity }) => {
  const product = { _id: productId, qty: stock, price: 10 };
  const cart = {
    _id: new ObjectId(),
    userId,
    reservationId: new ObjectId().toString(),
    reservationExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    items: [
      {
        productId,
        quantity: cartQuantity,
        price: 10,
        total: 10 * cartQuantity,
      },
    ],
  };

  return {
    product,
    cart,
    collection(name) {
      if (name === "Products") {
        return {
          async findOne(filter) {
            return String(filter._id) === String(productId) ? product : null;
          },
          async updateOne(filter, update) {
            if (
              String(filter._id) !== String(productId) ||
              (
                typeof filter.qty === "number" &&
                String(filter.qty) !== String(product.qty)
              ) ||
              (
                filter.qty?.$gte &&
                Number(product.qty) < Number(filter.qty.$gte)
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

      return {
        async findOne(filter) {
          if (filter.reservationExpiresAt) {
            return cart.reservationExpiresAt <=
              filter.reservationExpiresAt.$lte &&
              cart.items.length > 0
              ? cart
              : null;
          }
          return String(filter.userId) === String(userId) ? cart : null;
        },
        async updateOne(filter, update) {
          if (
            (filter._id && String(filter._id) !== String(cart._id)) ||
            (filter.items &&
              JSON.stringify(filter.items) !== JSON.stringify(cart.items))
          ) {
            return { matchedCount: 0 };
          }

          Object.assign(cart, update.$set);
          return { matchedCount: 1 };
        },
      };
    },
  };
};

const createResponse = () => {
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
  return {
    response,
    result: () => ({ status, body }),
  };
};

const updateCart = async (quantity, requestUserId = userId) => {
  const { response, result } = createResponse();
  await UpdateCarts(
    {
      user: { _id: requestUserId },
      body: { productId: String(productId), quantity },
    },
    response,
  );
  return result();
};

const addCart = async () => {
  const { response, result } = createResponse();
  await Addtocart(
    {
      user: { _id: userId },
      body: { productId: String(productId), quantity: 1 },
    },
    response,
  );
  return result();
};

const deleteCartItem = async () => {
  const { response, result } = createResponse();
  await DeletCart(
    { user: { _id: userId }, params: { productId: String(productId) } },
    response,
  );
  return result();
};

test("increments cart quantity when product stock is stored as a string", async () => {
  database = createDatabase({ stock: "5", cartQuantity: 2 });

  const response = await updateCart(3);

  assert.equal(response.status, 200);
  assert.equal(database.product.qty, 4);
  assert.equal(typeof database.product.qty, "number");
  assert.equal(database.cart.items[0].quantity, 3);
  assert.equal(database.cart.items[0].total, 30);
});

test("decrements cart quantity and restores numeric stock", async () => {
  database = createDatabase({ stock: "4", cartQuantity: 3 });

  const response = await updateCart(2);

  assert.equal(response.status, 200);
  assert.equal(database.product.qty, 5);
  assert.equal(typeof database.product.qty, "number");
  assert.equal(database.cart.items[0].quantity, 2);
  assert.equal(database.cart.items[0].total, 20);
});

test("rejects quantity increases that exceed available stock", async () => {
  database = createDatabase({ stock: 0, cartQuantity: 2 });

  const response = await updateCart(3);

  assert.equal(response.status, 409);
  assert.equal(database.product.qty, 0);
  assert.equal(database.cart.items[0].quantity, 2);
});

test("adds to a user's cart while reserving only the added stock", async () => {
  database = createDatabase({ stock: 5, cartQuantity: 2 });
  const previousReservationId = database.cart.reservationId;

  const response = await addCart();

  assert.equal(response.status, 200);
  assert.equal(database.product.qty, 4);
  assert.equal(database.cart.items[0].quantity, 3);
  assert.notEqual(database.cart.reservationId, previousReservationId);
});

test("deleting a cart item restores its reserved stock", async () => {
  database = createDatabase({ stock: 4, cartQuantity: 3 });

  const response = await deleteCartItem();

  assert.equal(response.status, 200);
  assert.equal(database.product.qty, 7);
  assert.equal(database.cart.items.length, 0);
  assert.equal(database.cart.reservationId, null);
});

test("expired cart reservations are cleared and returned to stock", async () => {
  database = createDatabase({ stock: 3, cartQuantity: 2 });
  database.cart.reservationExpiresAt = new Date(Date.now() - 1000);

  const released = await ExpireCartReservations({ userId });

  assert.equal(released, 1);
  assert.equal(database.product.qty, 5);
  assert.equal(database.cart.items.length, 0);
  assert.equal(database.cart.reservationId, null);
});

test("a user cannot update another user's cart", async () => {
  database = createDatabase({ stock: 4, cartQuantity: 3 });

  const response = await updateCart(2, new ObjectId());

  assert.equal(response.status, 404);
  assert.equal(database.product.qty, 4);
  assert.equal(database.cart.items[0].quantity, 3);
});
