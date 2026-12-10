const test = require("node:test");
const assert = require("node:assert/strict");
const mongodb = require("../src/config/mongodb");

let aggregatePipeline;
let aggregatePipelines = [];
let aggregateRows = [];
let databaseError;
const originalMongodbData = mongodb.MongodbData;

mongodb.MongodbData = async () => {
  if (databaseError) throw databaseError;
  return {
    collection(name) {
      assert.equal(name, "Orders");
      return {
        aggregate(pipeline) {
          aggregatePipeline = pipeline;
          aggregatePipelines.push(pipeline);
          return {
            async toArray() {
              return aggregateRows;
            },
          };
        },
      };
    },
  };
};

const { GetCustomerSalesReport } = require("../src/controllers/Admin.controllers");

test.after(() => {
  mongodb.MongodbData = originalMongodbData;
});

const makeResponse = () => ({
  statusCode: null,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  send(body) {
    this.body = body;
    return this;
  },
});

test("groups order totals by customer and returns only report fields", async () => {
  databaseError = null;
  aggregateRows = [
    {
      customerName: "A Customer",
      orderCount: 3,
      totalOrderValue: 4500,
      paidOrderCount: 1,
      paidRevenue: 1200,
      cancelledOrderCount: 1,
      lastOrderDate: "2026-11-24T00:00:00.000Z",
    },
    {
      customerName: "B Customer",
      orderCount: 1,
      totalOrderValue: 900,
      paidOrderCount: 0,
      paidRevenue: 0,
      cancelledOrderCount: 0,
      lastOrderDate: null,
    },
  ];
  const response = makeResponse();

  await GetCustomerSalesReport({}, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.summary, {
    customerCount: 2,
    orderCount: 4,
    totalOrderValue: 5400,
    paidOrderCount: 1,
    paidRevenue: 1200,
    cancelledOrderCount: 1,
  });
  assert.equal(response.body.customers[0].customerName, aggregateRows[0].customerName);
  assert.equal(response.body.customers[0].orderCount, aggregateRows[0].orderCount);
  assert.equal(response.body.customers[0].totalOrderValue, aggregateRows[0].totalOrderValue);
  assert.equal(response.body.customers[0].paidOrderCount, aggregateRows[0].paidOrderCount);
  assert.equal(response.body.customers[0].paidRevenue, aggregateRows[0].paidRevenue);
  assert.equal(response.body.customers[0].cancelledOrderCount, aggregateRows[0].cancelledOrderCount);
  assert.equal(response.body.customers[0].lastOrderDate, aggregateRows[0].lastOrderDate);
  assert.ok(Array.isArray(response.body.customers[0].items));

  const customerPipeline = aggregatePipelines.find(
    (pipeline) => pipeline.some((stage) => stage.$lookup),
  );
  const matchStage = customerPipeline[0].$match;
  assert.deepEqual(matchStage, { userId: { $exists: true, $ne: null } });
  const groupedOrders = customerPipeline.find((stage) => stage.$group).$group;
  assert.deepEqual(groupedOrders.orderCount, { $sum: 1 });
  const paidSaleExpression = JSON.stringify(groupedOrders.paidRevenue);
  assert.match(paidSaleExpression, /paymentStatus/);
  assert.match(paidSaleExpression, /cancelled/);
  assert.match(paidSaleExpression, /canceled/);
  const lookupStage = customerPipeline.find((stage) => stage.$lookup).$lookup;
  assert.deepEqual(lookupStage.pipeline[1], {
    $project: { _id: 0, username: 1 },
  });
  const serializedResponse = JSON.stringify(response.body).toLowerCase();
  assert.equal(serializedResponse.includes("email"), false);
  assert.equal(serializedResponse.includes("phone"), false);
  assert.equal(serializedResponse.includes("address"), false);
});

test("returns zero-valued summary when there are no customer orders", async () => {
  databaseError = null;
  aggregateRows = [];
  const response = makeResponse();

  await GetCustomerSalesReport({}, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.summary, {
    customerCount: 0,
    orderCount: 0,
    totalOrderValue: 0,
    paidOrderCount: 0,
    paidRevenue: 0,
    cancelledOrderCount: 0,
  });
  assert.deepEqual(response.body.customers, []);
});

test("returns an explicit error when report data cannot be loaded", async () => {
  databaseError = new Error("database unavailable");
  const originalConsoleError = console.error;
  console.error = () => {};
  const response = makeResponse();

  try {
    await GetCustomerSalesReport({}, response);
  } finally {
    console.error = originalConsoleError;
    databaseError = null;
  }

  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.body, {
    success: false,
    message: "Unable to generate the customer sales report.",
  });
});
