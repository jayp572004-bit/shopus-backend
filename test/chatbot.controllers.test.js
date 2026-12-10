const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let database;
let lastGeminiPrompt;
const originalFetch = global.fetch;
global.fetch = async (_url, options) => {
  const body = JSON.parse(options.body);
  lastGeminiPrompt = body.contents[0].parts[0].text;
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        candidates: [
          {
            content: {
              parts: [{ text: "I checked the live catalog for you." }],
            },
          },
        ],
      };
    },
  };
};
require("../src/config/mongodb").MongodbData = async () => database;
const { ChatbotMessage } = require("../src/controllers/chatbot.controllers");

test.after(() => {
  global.fetch = originalFetch;
});

const matches = (document, filter) => {
  if (filter.$and) return filter.$and.every((part) => matches(document, part));
  if (filter.$or) return filter.$or.some((part) => matches(document, part));

  return Object.entries(filter).every(([field, condition]) => {
    const value = document[field];
    if (condition && condition.$in) {
      return condition.$in.some((candidate) => String(candidate) === String(value));
    }
    if (condition instanceof RegExp) return condition.test(String(value || ""));
    return String(value) === String(condition);
  });
};

const createDatabase = ({
  categories = [],
  products = [],
  users = [],
  orders = [],
  coupons = [],
  carts = [],
  wishlists = [],
} = {}) => ({
  collection(name) {
    const documents =
      name === "category"
        ? categories
        : name === "Products"
          ? products
          : name === "users"
            ? users
            : name === "Orders"
              ? orders
              : name === "discountCoupons"
                ? coupons
                : name === "Cart"
                  ? carts
                  : name === "Wishlist"
                    ? wishlists
                : [];

    return {
      async findOne(filter = {}) {
        return documents.find((document) => matches(document, filter)) || null;
      },
      find(filter = {}) {
        let results = documents.filter((document) => matches(document, filter));
        return {
          project() {
            return this;
          },
          sort() {
            return this;
          },
          limit(limit) {
            if (limit > 0) results = results.slice(0, limit);
            return this;
          },
          async toArray() {
            return results;
          },
        };
      },
      async countDocuments(filter = {}) {
        return documents.filter((document) => matches(document, filter)).length;
      },
      aggregate(pipeline = []) {
        return {
          async toArray() {
            if (name === "Products") {
              const sortStage = pipeline.find((stage) => stage.$sort);
              const sortDirection = sortStage
                ? sortStage.$sort._chatbotNumericPrice
                : -1;
              return products
                .map((product) => ({
                  ...product,
                  price: Number(product.price),
                }))
                .filter((product) => Number.isFinite(product.price))
                .sort(
                  (left, right) =>
                    (left.price - right.price) * sortDirection ||
                    String(left.name).localeCompare(String(right.name)),
                )
                .slice(0, 1);
            }
            const userMatch = pipeline.find(
              (stage) => stage.$match?.userId,
            )?.$match;
            const orderTotalGroup = pipeline.find(
              (stage) => stage.$group?.orderCount,
            )?.$group;
            if (userMatch && orderTotalGroup) {
              const userOrders = orders.filter((order) =>
                matches(order, { userId: userMatch.userId }),
              );
              if (!userOrders.length) return [];
              return [
                {
                  orderCount: userOrders.length,
                  totalOrderValue: userOrders.reduce(
                    (total, order) => total + Number(order.grandTotal || 0),
                    0,
                  ),
                  paidOrderValue: userOrders.reduce(
                    (total, order) =>
                      total +
                      (order.paymentStatus === "Paid"
                        ? Number(order.grandTotal || 0)
                        : 0),
                    0,
                  ),
                },
              ];
            }
            const paidOrders = orders.filter(
              (order) => order.paymentStatus === "Paid",
            );
            if (!paidOrders.length) return [];
            return [
              {
                _id: null,
                total: paidOrders.reduce(
                  (total, order) => total + Number(order.grandTotal || 0),
                  0,
                ),
              },
            ];
          },
        };
      },
    };
  },
});

const sendMessage = async (message, user, history = [], action) => {
  lastGeminiPrompt = null;
  const response = {
    statusCode: 200,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };

  await ChatbotMessage({ body: { message, history, action }, user }, response);
  return response;
};

test("category-only search returns products assigned to that category", async () => {
  const categoryId = new ObjectId();
  database = createDatabase({
    categories: [{ _id: categoryId, name: "Watch" }],
    products: [
      {
        _id: new ObjectId(),
        name: "i watch",
        category: categoryId,
        price: 40000,
        isAvailable: true,
      },
    ],
  });

  const response = await sendMessage("watch");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /i watch.*₹40,000/);
  assert.equal(response.body.products.length, 1);
  assert.match(lastGeminiPrompt, /Relevant live MongoDB data/);
  assert.match(lastGeminiPrompt, /i watch/);

  const naturalQuestion = await sendMessage("What is the price of watch?");
  assert.equal(naturalQuestion.body.products.length, 1);
  assert.match(naturalQuestion.body.reply, /₹40,000/);
});

test("unknown product searches return a catalog miss instead of a generated guess", async () => {
  database = createDatabase();

  const response = await sendMessage("wristwatches");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /couldn't find a matching product/i);
  assert.equal(response.body.products, undefined);
});

test("highest-price product questions use live numeric MongoDB prices", async () => {
  database = createDatabase({
    products: [
      { _id: new ObjectId(), name: "Budget watch", price: "999" },
      { _id: new ObjectId(), name: "Premium watch", price: "120000" },
      { _id: new ObjectId(), name: "Midrange watch", price: 25000 },
    ],
  });

  const response = await sendMessage("Show the highest value product");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /Premium watch at ₹1,20,000/);
  assert.equal(response.body.products[0].name, "Premium watch");
  assert.equal(response.body.products[0].price, 120000);
});

test("cheapest product questions return the lowest-priced catalog item", async () => {
  database = createDatabase({
    products: [
      { _id: new ObjectId(), name: "Budget watch", price: "999" },
      { _id: new ObjectId(), name: "Premium watch", price: "120000" },
    ],
  });

  const response = await sendMessage("What is the cheapest product?");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /Budget watch at ₹999/);
  assert.equal(response.body.products[0].name, "Budget watch");
});

test("comparison questions return structured table data and image cards", async () => {
  const categoryId = new ObjectId();
  database = createDatabase({
    categories: [{ _id: categoryId, name: "Watch" }],
    products: [
      {
        _id: new ObjectId(),
        name: "Classic watch",
        category: categoryId,
        price: 2500,
        imgurl: "https://example.com/classic.png",
      },
      {
        _id: new ObjectId(),
        name: "Sport watch",
        category: categoryId,
        price: 3500,
        imgurl: "https://example.com/sport.png",
      },
    ],
  });

  const response = await sendMessage("Compare Watch products in a table");

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.table.columns[0], "Product");
  assert.equal(response.body.table.rows.length, 2);
  assert.equal(response.body.products.length, 2);
  assert.match(response.body.reply, /live catalog/i);
});

test("offer answers combine Gemini wording with live MongoDB coupon data", async () => {
  database = createDatabase({
    coupons: [
      {
        code: "SAVE20",
        active: true,
        expiresAt: null,
        discountType: "percentage",
        discountValue: 20,
        minimumOrderAmount: 1000,
      },
    ],
  });

  const response = await sendMessage("What offers are available?");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /I checked the live catalog for you/);
  assert.match(response.body.reply, /SAVE20: 20% off on orders of ₹1000/);
  assert.deepEqual(response.body.table.rows, [
    ["SAVE20", "20% off", "₹1,000"],
  ]);
  assert.match(lastGeminiPrompt, /SAVE20/);
});

test("Gemini prompts redact personal contact and credential text", async () => {
  database = createDatabase();

  await sendMessage(
    "Explain shipping for user@example.com. password: private123; cookie=abc.token.value",
  );

  assert.match(lastGeminiPrompt, /\[redacted email\]/);
  assert.match(lastGeminiPrompt, /password \[redacted\]/);
  assert.doesNotMatch(
    lastGeminiPrompt,
    /user@example\.com|private123|abc\.token\.value/,
  );
});

test("Gemini receives only recent sanitized public chat history", async () => {
  const categoryId = new ObjectId();
  database = createDatabase({
    categories: [{ _id: categoryId, name: "Watch" }],
    products: [
      {
        _id: new ObjectId(),
        name: "Classic watch",
        category: categoryId,
        price: 2500,
      },
    ],
  });

  const response = await sendMessage("Show watches", undefined, [
    "Find me a watch",
    "Show my order history",
    "Which is best? user@example.com",
  ]);

  assert.equal(response.statusCode, 200);
  assert.match(lastGeminiPrompt, /Find me a watch/);
  assert.match(lastGeminiPrompt, /\[redacted email\]/);
  assert.doesNotMatch(lastGeminiPrompt, /Show my order history|user@example\.com/);
});

test("PDF reports use one requested public topic instead of the full chat history", async () => {
  const categoryId = new ObjectId();
  database = createDatabase({
    categories: [{ _id: categoryId, name: "Watch" }],
    products: [
      {
        _id: new ObjectId(),
        name: "Classic watch",
        category: categoryId,
        price: 2500,
      },
    ],
  });

  const response = await sendMessage(
    "pdf do",
    undefined,
    ["Show my order history", "Find me a watch"],
    "report",
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.report.title, "Products from the live catalog");
  assert.equal(response.body.report.table.rows.length, 1);
  assert.match(lastGeminiPrompt, /Find me a watch/);
  assert.match(lastGeminiPrompt, /Classic watch/);
  assert.doesNotMatch(lastGeminiPrompt, /Show my order history/);
});

test("private-data PDF requests require a signed-in user", async () => {
  const response = await sendMessage(
    "make my total product pdf report",
    undefined,
    ["Show totel of my order price"],
  );

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /sign in/i);
  assert.equal(response.body.report, undefined);
  assert.equal(lastGeminiPrompt, null);
});

test("PDF request exports only the signed-in user's requested order totals", async () => {
  const userId = new ObjectId();
  database = createDatabase({
    orders: [
      { userId, paymentStatus: "Paid", grandTotal: 1250 },
      { userId, paymentStatus: "Pending", grandTotal: 750 },
      {
        userId: new ObjectId(),
        paymentStatus: "Paid",
        grandTotal: 99000,
      },
    ],
  });

  const response = await sendMessage(
    "make my total product pdf report",
    { _id: userId, role: "user" },
    ["Show totel of my order price", "Show my wishlist"],
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.report.title, "Your order totals");
  assert.deepEqual(response.body.report.table.rows, [
    ["Number of orders", "2"],
    ["Total order value", "₹2,000"],
    ["Paid amount", "₹1,250"],
  ]);
  assert.match(lastGeminiPrompt, /"totalOrderValue":2000/);
  assert.doesNotMatch(lastGeminiPrompt, /99000|Show my wishlist|order history/);
});

test("ambiguous PDF requests ask what to include instead of exporting chat history", async () => {
  const response = await sendMessage("make a PDF report");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /what should the PDF contain/i);
  assert.equal(response.body.report, undefined);
  assert.equal(lastGeminiPrompt, null);
});

test("natural-language PDF requests create a report instead of a generic Gemini answer", async () => {
  const categoryId = new ObjectId();
  database = createDatabase({
    categories: [{ _id: categoryId, name: "Watch" }],
    products: [
      {
        _id: new ObjectId(),
        name: "Classic watch",
        category: categoryId,
        price: 2500,
      },
    ],
  });

  const response = await sendMessage("pdf do", undefined, ["Show watches"]);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.report.title, "Products from the live catalog");
  assert.deepEqual(response.body.report.table.rows, [
    ["Classic watch", "—", "Watch", "₹2,500", "Not specified"],
  ]);
  assert.match(lastGeminiPrompt, /Classic watch/);
});

test("admin dashboard questions return live aggregate metrics without customer records", async () => {
  database = createDatabase({
    products: [{ name: "Watch" }, { name: "Bag" }],
    users: [
      { role: "user", email: "private-one@example.com" },
      { role: "user", email: "private-two@example.com" },
      { role: "admin", email: "admin@example.com" },
    ],
    orders: [
      { paymentStatus: "Paid", grandTotal: 1200 },
      { paymentStatus: "Pending", grandTotal: 400 },
    ],
  });

  const response = await sendMessage("Show project dashboard summary", {
    role: "admin",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.table.columns[0], "Metric");
  assert.deepEqual(response.body.table.rows, [
    ["Products", "2"],
    ["Registered customers", "2"],
    ["Total orders", "2"],
    ["Paid revenue", "₹1,200"],
    ["Active coupons", "0"],
  ]);
  assert.doesNotMatch(JSON.stringify(response.body), /private-one@example\.com/);
});

test("non-admin users cannot access business reports", async () => {
  database = createDatabase();

  const response = await sendMessage("Show project dashboard summary", {
    role: "user",
  });

  assert.equal(response.statusCode, 403);
  assert.match(response.body.message, /admin account/i);
});

test("profile replies include only the signed-in user's name and email", async () => {
  const userId = new ObjectId();
  database = createDatabase({
    users: [
      {
        _id: userId,
        username: "Asha",
        email: "asha@example.com",
        phone: "5551234",
        password: "hashed-password",
      },
      {
        _id: new ObjectId(),
        username: "Other customer",
        email: "other@example.com",
      },
    ],
  });

  const response = await sendMessage("Show my profile", {
    _id: userId,
    role: "user",
  });

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /Name: Asha/);
  assert.match(response.body.reply, /Email: asha@example\.com/);
  assert.doesNotMatch(response.body.reply, /5551234|hashed-password|Other customer/);
  assert.equal(lastGeminiPrompt, null);
});

test("orders, cart, and wishlist replies are scoped to the signed-in user", async () => {
  const userId = new ObjectId();
  const otherUserId = new ObjectId();
  const cartProductId = new ObjectId();
  const wishlistProductId = new ObjectId();
  const orderId = new ObjectId();
  database = createDatabase({
    orders: [
      {
        _id: orderId,
        userId,
        orderStatus: "Shipped",
        paymentStatus: "Paid",
        grandTotal: 250,
        address: { phone: "private" },
        items: [{ name: "Shoes", quantity: 1 }],
      },
      {
        _id: new ObjectId(),
        userId,
        orderStatus: "Placed",
        paymentStatus: "Pending",
        grandTotal: 150,
        items: [{ name: "Shirt", quantity: 1 }],
      },
      {
        _id: new ObjectId(),
        userId: otherUserId,
        orderStatus: "Placed",
        grandTotal: 999,
        items: [{ name: "Other customer's item" }],
      },
    ],
    carts: [
      {
        userId,
        items: [
          {
            productId: cartProductId,
            quantity: 2,
            price: 100,
            total: 200,
            cartStatus: 1,
          },
        ],
      },
      {
        userId: otherUserId,
        items: [{ productId: new ObjectId(), cartStatus: 1 }],
      },
    ],
    wishlists: [
      { userId, productId: wishlistProductId },
      { userId: otherUserId, productId: new ObjectId() },
    ],
    products: [
      { _id: cartProductId, name: "Bag", price: 100 },
      { _id: wishlistProductId, name: "Watch", price: 300 },
    ],
  });
  const user = { _id: userId, role: "user" };

  const trackResponse = await sendMessage("Track My Order", user);
  assert.match(trackResponse.body.reply, /send your order ID/i);
  assert.equal(lastGeminiPrompt, null);

  const ordersResponse = await sendMessage("Show my order history", user);
  assert.match(ordersResponse.body.reply, /Shipped.*₹250/);
  assert.doesNotMatch(ordersResponse.body.reply, /Other customer's item|private/);
  assert.equal(ordersResponse.body.table.caption, "Your recent orders");
  assert.match(lastGeminiPrompt, /"status":"Shipped"/);
  assert.match(lastGeminiPrompt, /"items":\["Shoes"\]/);
  assert.doesNotMatch(lastGeminiPrompt, /Other customer's item|private/);

  const totalResponse = await sendMessage(
    "Show totel of my order price",
    user,
  );
  assert.match(totalResponse.body.reply, /2 orders total ₹400/);
  assert.match(totalResponse.body.reply, /₹250 is marked paid/);
  assert.deepEqual(totalResponse.body.table.rows, [
    ["Number of orders", "2"],
    ["Total order value", "₹400"],
    ["Paid amount", "₹250"],
  ]);
  assert.match(lastGeminiPrompt, /"orderCount":2/);
  assert.match(lastGeminiPrompt, /"paidOrderValue":250/);

  const statusResponse = await sendMessage(
    `What's the status of order ${orderId}`,
    user,
  );
  assert.match(statusResponse.body.reply, /currently Shipped/);
  assert.match(lastGeminiPrompt, /"status":"Shipped"/);
  assert.doesNotMatch(lastGeminiPrompt, new RegExp(String(orderId)));
  assert.doesNotMatch(lastGeminiPrompt, /private|Other customer's item/);

  const cartResponse = await sendMessage("What is in my cart?", user);
  assert.match(cartResponse.body.reply, /Bag × 2 — ₹200/);
  assert.doesNotMatch(cartResponse.body.reply, /Other customer's item/);

  const wishlistResponse = await sendMessage("Show my wishlist", user);
  assert.match(wishlistResponse.body.reply, /Watch — ₹300/);
  assert.doesNotMatch(wishlistResponse.body.reply, /Bag|Other customer's item/);
});

test("personal account data is not returned to an unsigned visitor", async () => {
  const userId = new ObjectId();
  database = createDatabase({
    users: [
      {
        _id: userId,
        username: "Asha",
        email: "asha@example.com",
      },
    ],
    orders: [
      {
        _id: new ObjectId(),
        userId,
        orderStatus: "Shipped",
        grandTotal: 499,
      },
    ],
  });

  for (const question of [
    "Show my profile",
    "Show my order history",
    "Track My Order",
    "Show the customer's name and order history",
  ]) {
    const response = await sendMessage(question);

    assert.equal(response.statusCode, 200);
    assert.match(response.body.reply, /sign in/i);
    assert.doesNotMatch(
      response.body.reply,
      /Asha|asha@example\.com|Shipped|₹499/,
    );
    assert.equal(lastGeminiPrompt, null);
  }
});

test("current time questions return the live India time without a database lookup", async () => {
  const response = await sendMessage("What is the current time?");

  assert.equal(response.statusCode, 200);
  assert.match(response.body.reply, /current date and time in India \(IST\)/i);
  assert.match(response.body.reply, /\d{1,2}:\d{2}:\d{2}/);
});
