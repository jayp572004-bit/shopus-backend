const { ObjectId } = require("mongodb");
const { MongodbData, WithTransaction } = require("../config/mongodb");

const RESERVATION_DURATION_MS = 24 * 60 * 60 * 1000;

const createCartError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const parseObjectId = (value) =>
  ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null;

const normalizeQuantity = (value) => {
  const quantity = Number(value);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : null;
};

const adjustProductStock = async (collection, productId, delta, session) => {
  const filter = { _id: productId };
  if (delta > 0) {
    filter.qty = { $gte: delta };
  }

  const result = await collection.updateOne(
    filter,
    { $inc: { qty: -delta } },
    { session },
  );
  if (result.matchedCount !== 1) {
    throw createCartError(
      409,
      delta > 0
        ? "There is not enough stock available."
        : "Product stock could not be restored.",
    );
  }

  return result;
};

const refreshReservationExpiry = (items) =>
  items.length > 0
    ? new Date(Date.now() + RESERVATION_DURATION_MS)
    : null;

const ExpireCartReservations = async ({ userId, cartId } = {}) => {
  const filter = {
    reservationExpiresAt: { $lte: new Date() },
    items: { $ne: [] },
  };
  if (userId) {
    const userObjectId = parseObjectId(userId);
    if (!userObjectId) {
      throw createCartError(401, "Invalid user account.");
    }
    filter.userId = userObjectId;
  }
  if (cartId) {
    const cartObjectId = parseObjectId(cartId);
    if (!cartObjectId) {
      throw createCartError(400, "Invalid cart id.");
    }
    filter._id = cartObjectId;
  }

  return WithTransaction(async (db, session) => {
    const cartCollection = db.collection("Cart");
    const productCollection = db.collection("Products");
    const cart = await cartCollection.findOne(filter, { session });
    if (!cart) {
      return 0;
    }

    const itemsToRelease = cart.items.map((item) => ({ ...item }));
    const releasedItemCount = itemsToRelease.length;
    const now = new Date();
    const cleared = await cartCollection.updateOne(
      {
        _id: cart._id,
        reservationExpiresAt: cart.reservationExpiresAt,
        items: cart.items,
      },
      {
        $set: {
          items: [],
          reservationExpiresAt: null,
          reservationId: null,
          updated_At: now,
          expiredAt: now,
        },
      },
      { session },
    );
    if (cleared.matchedCount !== 1) {
      throw createCartError(
        409,
        "Cart changed while its reservation was expiring.",
      );
    }

    for (const item of itemsToRelease) {
      const quantity = normalizeQuantity(item.quantity);
      const productId = parseObjectId(item.productId);
      if (!quantity || !productId) {
        throw createCartError(
          409,
          "An invalid cart item prevented its stock reservation from being released.",
        );
      }
      await adjustProductStock(
        productCollection,
        productId,
        -quantity,
        session,
      );
    }

    return releasedItemCount;
  });
};

const ReleaseCartReservation = async ({ userId, reservationId } = {}) => {
  const userObjectId = parseObjectId(userId);
  if (!userObjectId || typeof reservationId !== "string") {
    throw createCartError(400, "Invalid reservation.");
  }

  return WithTransaction(async (db, session) => {
    const cartCollection = db.collection("Cart");
    const productCollection = db.collection("Products");
    const cart = await cartCollection.findOne(
      { reservationId },
      { session },
    );
    if (!cart) {
      return 0;
    }
    if (String(cart.userId) !== String(userObjectId)) {
      throw createCartError(403, "Reservation belongs to another customer.");
    }
    if (!Array.isArray(cart.items) || cart.items.length === 0) {
      return 0;
    }

    const cleared = await cartCollection.updateOne(
      {
        _id: cart._id,
        userId: userObjectId,
        reservationId,
        items: cart.items,
      },
      {
        $set: {
          items: [],
          reservationExpiresAt: null,
          reservationId: null,
          updated_At: new Date(),
          failedPaymentReleasedAt: new Date(),
        },
      },
      { session },
    );
    if (cleared.matchedCount !== 1) {
      throw createCartError(409, "Reservation changed. Stock was not restored.");
    }

    for (const item of cart.items) {
      const quantity = normalizeQuantity(item.quantity);
      const productId = parseObjectId(item.productId);
      if (!quantity || !productId) {
        throw createCartError(409, "Invalid reserved cart item.");
      }
      await adjustProductStock(productCollection, productId, -quantity, session);
    }

    return cart.items.length;
  });
};

const Addtocart = async (req, res) => {
  try {
    const userObjectId = parseObjectId(req.user?._id);
    const productObjectId = parseObjectId(req.body?.productId);
    const quantity = normalizeQuantity(req.body?.quantity ?? 1);
    if (!userObjectId) {
      return res.status(401).send({
        success: false,
        message: "Invalid user account.",
      });
    }
    if (!productObjectId || !quantity) {
      return res.status(400).send({
        success: false,
        message: "A valid product id and positive integer quantity are required.",
      });
    }

    await ExpireCartReservations({ userId: userObjectId });

    await WithTransaction(async (db, session) => {
      const cartCollection = db.collection("Cart");
      const productCollection = db.collection("Products");
      const product = await productCollection.findOne(
        { _id: productObjectId },
        { session },
      );
      if (!product) {
        throw createCartError(404, "Product not found.");
      }
      if (product.isAvailable === false || product.isAvailable === "false") {
        throw createCartError(409, "This product is not available.");
      }

      const price = Number(product.price);
      const availableStock = Number(product.qty);
      if (
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isInteger(availableStock) ||
        availableStock < quantity
      ) {
        throw createCartError(
          409,
          "There is not enough valid stock available.",
        );
      }

      const cart = await cartCollection.findOne(
        { userId: userObjectId },
        { session },
      );
      const existingItems = Array.isArray(cart?.items) ? cart.items : [];
      const matchingItems = existingItems.filter(
        (item) => String(item.productId) === String(productObjectId),
      );
      const existingQuantity = matchingItems.reduce(
        (total, item) => total + Number(item.quantity),
        0,
      );
      if (
        matchingItems.some(
          (item) =>
            !Number.isInteger(Number(item.quantity)) ||
            Number(item.quantity) < 1,
        )
      ) {
        throw createCartError(409, "The existing cart quantity is invalid.");
      }

      const now = new Date();
      const nextQuantity = existingQuantity + quantity;
      const nextItem = {
        productId: productObjectId,
        price,
        quantity: nextQuantity,
        total: price * nextQuantity,
        cartStatus: 1,
        add_At: now.toLocaleDateString(),
      };
      const nextItems = [
        ...existingItems.filter(
          (item) => String(item.productId) !== String(productObjectId),
        ),
        nextItem,
      ];

      const stockUpdate = await productCollection.updateOne(
        {
          _id: productObjectId,
          qty: availableStock,
          isAvailable: { $nin: [false, "false"] },
        },
        { $inc: { qty: -quantity } },
        { session },
      );
      if (stockUpdate.matchedCount !== 1) {
        throw createCartError(
          409,
          "Product stock changed. Please try again.",
        );
      }

      const reservationExpiresAt = refreshReservationExpiry(nextItems);
      if (cart) {
        const cartUpdate = await cartCollection.updateOne(
          { _id: cart._id },
          {
            $set: {
              items: nextItems,
              reservationExpiresAt,
              reservationId: new ObjectId().toString(),
              updated_At: now,
            },
          },
          { session },
        );
        if (cartUpdate.matchedCount !== 1) {
          throw createCartError(409, "Cart changed. Please try again.");
        }
      } else {
        await cartCollection.insertOne(
          {
            userId: userObjectId,
            items: nextItems,
            add_At: now.toLocaleDateString(),
            updated_At: now,
            reservationExpiresAt,
            reservationId: new ObjectId().toString(),
          },
          { session },
        );
      }
    });

    return res.status(200).send({
      success: true,
      message: "Product added to cart.",
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Add to cart failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to update the cart.",
    });
  }
};

const GetCart = async (req, res) => {
  try {
    const userObjectId = parseObjectId(req.user?._id);
    if (!userObjectId) {
      return res.status(401).send({
        success: false,
        message: "Invalid user account.",
      });
    }

    await ExpireCartReservations({ userId: userObjectId });

    const db = await MongodbData();
    const cartData = await db
      .collection("Cart")
      .aggregate([
        { $match: { userId: userObjectId } },
        { $unwind: "$items" },
        {
          $lookup: {
            from: "Products",
            localField: "items.productId",
            foreignField: "_id",
            as: "productDetails",
          },
        },
        { $unwind: "$productDetails" },
        {
          $project: {
            _id: 0,
            productId: "$items.productId",
            quantity: "$items.quantity",
            price: "$items.price",
            total: "$items.total",
            name: "$productDetails.name",
            imgurl: "$productDetails.imgurl",
          },
        },
      ])
      .toArray();
    return res.status(200).send({
      success: true,
      data: cartData,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Get cart failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve the cart.",
    });
  }
};

const DeletCart = async (req, res) => {
  try {
    const userObjectId = parseObjectId(req.user?._id);
    const productObjectId = parseObjectId(req.params?.productId);
    if (!userObjectId) {
      return res.status(401).send({
        success: false,
        message: "Invalid user account.",
      });
    }
    if (!productObjectId) {
      return res.status(400).send({
        success: false,
        message: "Invalid product id.",
      });
    }

    await ExpireCartReservations({ userId: userObjectId });

    await WithTransaction(async (db, session) => {
      const cartCollection = db.collection("Cart");
      const productCollection = db.collection("Products");
      const cart = await cartCollection.findOne(
        { userId: userObjectId },
        { session },
      );
      if (!cart) {
        throw createCartError(404, "Cart not found.");
      }

      const removedItems = cart.items.filter(
        (item) => String(item.productId) === String(productObjectId),
      );
      if (removedItems.length === 0) {
        throw createCartError(404, "Product not found in cart.");
      }
      for (const item of removedItems) {
        const quantity = normalizeQuantity(item.quantity);
        if (!quantity) {
          throw createCartError(409, "The cart contains an invalid quantity.");
        }
        await adjustProductStock(
          productCollection,
          productObjectId,
          -quantity,
          session,
        );
      }

      const remainingItems = cart.items.filter(
        (item) => String(item.productId) !== String(productObjectId),
      );
      const now = new Date();
      const result = await cartCollection.updateOne(
        { _id: cart._id, items: cart.items },
        {
          $set: {
            items: remainingItems,
            reservationExpiresAt: refreshReservationExpiry(remainingItems),
            reservationId:
              remainingItems.length > 0 ? new ObjectId().toString() : null,
            updated_At: now,
          },
        },
        { session },
      );
      if (result.matchedCount !== 1) {
        throw createCartError(409, "Cart changed. Please try again.");
      }
    });

    return res.status(200).send({
      success: true,
      message: "Item removed from cart.",
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Delete cart item failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to remove the cart item.",
    });
  }
};

const UpdateCarts = async (req, res) => {
  try {
    const userObjectId = parseObjectId(req.user?._id);
    const productObjectId = parseObjectId(req.body?.productId);
    const quantity = normalizeQuantity(req.body?.quantity);
    if (!userObjectId) {
      return res.status(401).send({
        success: false,
        message: "Invalid user account.",
      });
    }
    if (!productObjectId || !quantity) {
      return res.status(400).send({
        success: false,
        message: "A valid product id and positive integer quantity are required.",
      });
    }

    await ExpireCartReservations({ userId: userObjectId });

    const result = await WithTransaction(async (db, session) => {
      const cartCollection = db.collection("Cart");
      const productCollection = db.collection("Products");
      const cart = await cartCollection.findOne(
        { userId: userObjectId },
        { session },
      );
      if (!cart) {
        throw createCartError(404, "Cart not found.");
      }

      const item = cart.items.find(
        (cartItem) =>
          String(cartItem.productId) === String(productObjectId),
      );
      if (!item) {
        throw createCartError(404, "Product not found in cart.");
      }

      const oldQuantity = normalizeQuantity(item.quantity);
      if (!oldQuantity) {
        throw createCartError(409, "The cart contains an invalid quantity.");
      }
      const product = await productCollection.findOne(
        { _id: productObjectId },
        { session },
      );
      if (!product) {
        throw createCartError(404, "Product not found.");
      }

      const price = Number(product.price);
      if (!Number.isFinite(price) || price < 0) {
        throw createCartError(409, "Product price is invalid.");
      }

      const difference = quantity - oldQuantity;
      if (
        difference > 0 &&
        (product.isAvailable === false ||
          product.isAvailable === "false" ||
          Number(product.qty) < difference)
      ) {
        throw createCartError(409, "There is not enough stock available.");
      }
      if (difference !== 0) {
        await adjustProductStock(
          productCollection,
          productObjectId,
          difference,
          session,
        );
      }

      const now = new Date();
      const updatedItems = cart.items.map((cartItem) =>
        String(cartItem.productId) === String(productObjectId)
          ? {
              ...cartItem,
              quantity,
              price,
              total: price * quantity,
            }
          : cartItem,
      );
      const cartUpdate = await cartCollection.updateOne(
        { _id: cart._id, items: cart.items },
        {
          $set: {
            items: updatedItems,
            reservationExpiresAt: refreshReservationExpiry(updatedItems),
            reservationId: new ObjectId().toString(),
            updated_At: now,
          },
        },
        { session },
      );
      if (cartUpdate.matchedCount !== 1) {
        throw createCartError(409, "Cart changed. Please try again.");
      }

      return {
        productId: productObjectId,
        quantity,
        price,
        total: price * quantity,
        productQty: Number(product.qty) - difference,
      };
    });

    return res.status(200).send({
      success: true,
      message: "Cart updated successfully.",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Update cart failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to update the cart.",
    });
  }
};

module.exports = {
  Addtocart,
  GetCart,
  DeletCart,
  UpdateCarts,
  ExpireCartReservations,
  ReleaseCartReservation,
};
