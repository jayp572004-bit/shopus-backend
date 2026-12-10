const test = require("node:test");
const assert = require("node:assert/strict");
const mongodb = require("../src/config/mongodb");
const nodemailer = require("nodemailer");

let aggregateRows = [];
let aggregatePipeline;
let sentEmail;
let insertedRun;
const originalMongodbData = mongodb.MongodbData;
const originalCreateTransport = nodemailer.createTransport;
const originalGmailUser = process.env.GMAIL_USER;
const originalGmailPassword = process.env.GMAIL_APP_PASSWORD;

process.env.GMAIL_USER = "reports@example.com";
process.env.GMAIL_APP_PASSWORD = "test-app-password";
mongodb.MongodbData = async () => ({
  collection(name) {
    if (name === "Orders") {
      return {
        aggregate(pipeline) {
          aggregatePipeline = pipeline;
          return {
            async toArray() {
              return aggregateRows;
            },
          };
        },
      };
    }

    if (name === "users") {
      return {
        find(filter) {
          assert.equal(filter.role, "admin");
          return {
            project() {
              return this;
            },
            async toArray() {
              return [
                { email: "admin@example.com" },
                { email: "second-admin@example.com" },
              ];
            },
          };
        },
      };
    }

    return {
      async findOne() {
        return null;
      },
      async insertOne(document) {
        insertedRun = document;
      },
    };
  },
});
nodemailer.createTransport = () => ({
  async sendMail(message) {
    sentEmail = message;
  },
});

const {
  GetMonthlyCustomerSalesReport,
} = require("../src/controllers/Admin.controllers");
const {
  getDueMonthKey,
  getNextMonthlyRun,
  sendMonthlySalesReport,
} = require("../src/utils/monthlyCustomerSalesReportScheduler");
const {
  getMonthKey,
  shiftMonth,
} = require("../src/utils/monthlyCustomerSalesReport");

test.after(() => {
  mongodb.MongodbData = originalMongodbData;
  nodemailer.createTransport = originalCreateTransport;
  if (originalGmailUser === undefined) delete process.env.GMAIL_USER;
  else process.env.GMAIL_USER = originalGmailUser;
  if (originalGmailPassword === undefined) {
    delete process.env.GMAIL_APP_PASSWORD;
  } else {
    process.env.GMAIL_APP_PASSWORD = originalGmailPassword;
  }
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

test("returns monthly totals for the last 12 completed months", async () => {
  aggregateRows = [
    {
      _id: shiftMonth(getMonthKey(), -1),
      customerCount: 2,
      orderCount: 3,
      totalOrderValue: 4500,
      paidOrderCount: 2,
      paidRevenue: 3000,
      cancelledOrderCount: 1,
    },
  ];
  const response = makeResponse();

  await GetMonthlyCustomerSalesReport({}, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.reports.length, 12);
  assert.equal(response.body.reports[11].monthKey, shiftMonth(getMonthKey(), -1));
  assert.equal(response.body.reports[11].paidRevenue, 3000);
  assert.equal(response.body.reports[0].orderCount, 0);
  assert.equal(response.body.emailConfigured, true);
  const match = aggregatePipeline.find((stage) => stage.$match).$match;
  assert.deepEqual(match.userId, { $exists: true, $ne: null });
  assert.ok(match.reportDate.$gte instanceof Date);
  assert.ok(match.reportDate.$lt instanceof Date);
});

test("sends a monthly report to admin emails and records successful delivery", async () => {
  aggregateRows = [
    {
      _id: "2026-10",
      customerCount: 2,
      orderCount: 3,
      totalOrderValue: 4500,
      paidOrderCount: 2,
      paidRevenue: 3000,
      cancelledOrderCount: 1,
    },
  ];
  sentEmail = null;
  insertedRun = null;

  await sendMonthlySalesReport("2026-10");

  assert.deepEqual(sentEmail.to, [
    "admin@example.com",
    "second-admin@example.com",
  ]);
  assert.match(sentEmail.subject, /October 2026/);
  assert.match(sentEmail.text, /Paid sales: ₹3,000/);
  assert.equal(insertedRun._id, "2026-10");
  assert.equal(insertedRun.recipients.length, 2);
});

test("schedules previous-month emails for 9 AM India time on the first", () => {
  assert.equal(getDueMonthKey(new Date("2026-10-01T03:29:00.000Z")), null);
  assert.equal(getDueMonthKey(new Date("2026-10-01T03:30:00.000Z")), "2026-09");
  assert.equal(
    getNextMonthlyRun(new Date("2026-10-01T03:29:00.000Z")).toISOString(),
    "2026-10-01T03:30:00.000Z",
  );
  assert.equal(
    getNextMonthlyRun(new Date("2026-10-01T03:31:00.000Z")).toISOString(),
    "2026-11-01T03:30:00.000Z",
  );
});
