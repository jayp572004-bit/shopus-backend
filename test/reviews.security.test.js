const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

const customerId = new ObjectId();
const otherCustomerId = new ObjectId();
const productId = new ObjectId();
const otherProductId = new ObjectId();
const ownReviewId = new ObjectId();
const otherReviewId = new ObjectId();

let orders;
let reviews;
let concurrentDuplicate;
const database = {
  collection(name) {
    if (name === "Products") {
      return {
        async findOne(filter) {
          if (String(filter._id) === String(productId)) {
            return { _id: productId, name: "Eligible Product" };
          }
          return null;
        },
      };
    }
    if (name === "Orders") {
      return {
        find(filter) {
          return {
            async toArray() {
              return orders.filter((order) =>
                String(order.userId) === String(filter.userId) &&
                (order.items || []).some(
                  (item) => String(item.productId) === String(productId),
                )
              );
            },
          };
        },
      };
    }
    if (name === "Reviews") {
      return {
        async findOne(filter) {
          return reviews.find((review) =>
            Object.entries(filter).every(
              ([key, value]) => String(review[key]) === String(value),
            ),
          ) || null;
        },
        async insertOne(review) {
          const duplicate = reviews.find(
            (existing) =>
              String(existing.userId) === String(review.userId) &&
              String(existing.productId) === String(review.productId),
          );
          if (duplicate || concurrentDuplicate) {
            const error = new Error("duplicate review");
            error.code = 11000;
            throw error;
          }
          const inserted = { ...review, _id: new ObjectId() };
          reviews.push(inserted);
          return { acknowledged: true, insertedId: inserted._id };
        },
        async updateOne(filter, update) {
          const review = reviews.find((candidate) =>
            String(candidate._id) === String(filter._id) &&
            (!filter.userId || String(candidate.userId) === String(filter.userId)),
          );
          if (!review) return { matchedCount: 0 };
          Object.assign(review, update.$set);
          return { matchedCount: 1 };
        },
        async deleteOne(filter) {
          const index = reviews.findIndex((candidate) =>
            String(candidate._id) === String(filter._id) &&
            (!filter.userId || String(candidate.userId) === String(filter.userId)),
          );
          if (index === -1) return { deletedCount: 0 };
          reviews.splice(index, 1);
          return { deletedCount: 1 };
        },
      };
    }
    throw new Error(`Unexpected collection: ${name}`);
  },
};

require("../src/config/mongodb").MongodbData = async () => database;
const {
  CreateProductReview,
  UpdateProductReview,
  DeleteProductReview,
} = require("../src/controllers/reviews.controllers");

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

const customerRequest = (body = {}, extra = {}) => ({
  user: { _id: customerId.toString(), role: "user", username: "Customer" },
  params: { productId: productId.toString(), ...extra.params },
  body,
  ...extra,
});

const createReview = async (request, response = createResponse()) => {
  await CreateProductReview(request, response);
  return response;
};

test.beforeEach(() => {
  concurrentDuplicate = false;
  reviews = [
    {
      _id: ownReviewId,
      userId: customerId,
      productId: productId,
      rating: 4,
      title: "Own review",
      comment: "A previous review",
    },
    {
      _id: otherReviewId,
      userId: otherCustomerId,
      productId: productId,
      rating: 3,
      title: "Other review",
      comment: "Another customer's review",
    },
  ];
  orders = [];
});

test("customer with delivered COD purchase can review", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "COD",
    paymentStatus: "Paid",
    orderStatus: "Delivered",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Excellent",
    comment: "The delivered product was excellent.",
  }));
  assert.equal(response.statusCode, 201);
  assert.equal(reviews.length, 1);
  assert.equal(String(reviews[0].userId), String(customerId));
});

test("customer with paid Razorpay-delivered purchase can review", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "Razorpay",
    paymentStatus: "Paid",
    orderStatus: "Completed",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 4,
    title: "Good",
    comment: "Completed and paid.",
  }));
  assert.equal(response.statusCode, 201);
});

test("customer without purchase cannot review", async () => {
  reviews = [];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Fake",
    comment: "No purchase.",
  }));
  assert.equal(response.statusCode, 403);
});

test("customer cannot review another customer's purchase", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: otherCustomerId,
    paymentMethod: "Razorpay",
    paymentStatus: "Paid",
    orderStatus: "Delivered",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Not mine",
    comment: "Should be rejected.",
  }));
  assert.equal(response.statusCode, 403);
});

test("cancelled order is rejected", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "COD",
    paymentStatus: "Paid",
    orderStatus: "Cancelled",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 1,
    title: "Cancelled",
    comment: "No review.",
  }));
  assert.equal(response.statusCode, 403);
});

test("failed or unpaid Razorpay order is rejected", async () => {
  reviews = [];
  for (const paymentStatus of ["Failed", "Unpaid"]) {
    orders = [{
      _id: new ObjectId(),
      userId: customerId,
      paymentMethod: "Razorpay",
      paymentStatus,
      orderStatus: "Delivered",
      items: [{ productId }],
    }];
    const response = await createReview(customerRequest({
      rating: 2,
      title: "Unpaid",
      comment: "Should be rejected.",
    }));
    assert.equal(response.statusCode, 403);
  }
});

test("delivered COD order with pending or unpaid payment is rejected", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "COD",
    paymentStatus: "Pending",
    orderStatus: "Delivered",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 3,
    title: "COD pending",
    comment: "Payment not confirmed.",
  }));
  assert.equal(response.statusCode, 403);
});

test("product absent from the purchased order is rejected", async () => {
  reviews = [];
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "COD",
    paymentStatus: "Paid",
    orderStatus: "Delivered",
    items: [{ productId: otherProductId }],
  }];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Wrong product",
    comment: "Not in the order.",
  }));
  assert.equal(response.statusCode, 403);
});

test("duplicate review is rejected", async () => {
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "COD",
    paymentStatus: "Paid",
    orderStatus: "Delivered",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Duplicate",
    comment: "Already submitted.",
  }));
  assert.equal(response.statusCode, 409);
});

test("concurrent duplicate submissions are handled as duplicate key conflicts", async () => {
  reviews = [];
  concurrentDuplicate = true;
  orders = [{
    _id: new ObjectId(),
    userId: customerId,
    paymentMethod: "Razorpay",
    paymentStatus: "Paid",
    orderStatus: "Delivered",
    items: [{ productId }],
  }];
  const response = await createReview(customerRequest({
    rating: 5,
    title: "Concurrent",
    comment: "Atomic duplicate conflict.",
  }));
  assert.equal(response.statusCode, 409);
});

test("customer cannot update another customer's review", async () => {
  const response = createResponse();
  await UpdateProductReview(
    customerRequest(
      { rating: 5, title: "Changed", comment: "Should not apply." },
      { params: { reviewId: otherReviewId.toString() } },
    ),
    response,
  );
  assert.equal(response.statusCode, 404);
});

test("customer cannot delete another customer's review", async () => {
  const response = createResponse();
  await DeleteProductReview(
    customerRequest({}, { params: { reviewId: otherReviewId.toString() } }),
    response,
  );
  assert.equal(response.statusCode, 404);
});

test("invalid rating is rejected", async () => {
  const response = await createReview(customerRequest({
    rating: 6,
    title: "Invalid",
    comment: "Invalid rating.",
  }));
  assert.equal(response.statusCode, 400);
});

test("admin moderation can update or delete a review", async () => {
  const updateResponse = createResponse();
  await UpdateProductReview(
    {
      user: { _id: new ObjectId().toString(), role: "admin" },
      params: { reviewId: otherReviewId.toString() },
      body: { rating: 2, title: "Moderated", comment: "Removed abusive wording." },
    },
    updateResponse,
  );
  assert.equal(updateResponse.statusCode, 200);

  const deleteResponse = createResponse();
  await DeleteProductReview(
    {
      user: { _id: new ObjectId().toString(), role: "admin" },
      params: { reviewId: otherReviewId.toString() },
    },
    deleteResponse,
  );
  assert.equal(deleteResponse.statusCode, 200);
});
