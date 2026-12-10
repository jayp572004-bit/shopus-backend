const test = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");
const mongodb = require("../src/config/mongodb");

let database;
let deliveries;
let failAtDelivery;
let smtpError;
let smtpAuth;
const originalCreateTransport = nodemailer.createTransport;
const originalMongodbData = mongodb.MongodbData;
const originalSender = process.env.GMAIL_USER;
const originalPassword = process.env.GMAIL_APP_PASSWORD;

mongodb.MongodbData = async () => database;
nodemailer.createTransport = ({ auth }) => {
  smtpAuth = auth;
  return {
    async sendMail(mail) {
      if (deliveries.length === failAtDelivery) {
        throw smtpError;
      }
      deliveries.push(mail);
    },
  };
};

const {
  GetEmailCampaignRecipients,
  SendEmailCampaign,
} = require("../src/controllers/emailCampaigns.controllers");

test.beforeEach(() => {
  deliveries = [];
  failAtDelivery = -1;
  smtpError = new Error("SMTP delivery failed");
  smtpAuth = null;
  process.env.GMAIL_USER = "sender@example.com";
  process.env.GMAIL_APP_PASSWORD = "test-password";
});

test.after(() => {
  nodemailer.createTransport = originalCreateTransport;
  mongodb.MongodbData = originalMongodbData;
  if (originalSender === undefined) delete process.env.GMAIL_USER;
  else process.env.GMAIL_USER = originalSender;
  if (originalPassword === undefined) delete process.env.GMAIL_APP_PASSWORD;
  else process.env.GMAIL_APP_PASSWORD = originalPassword;
});

const createDatabase = (users) => ({
  collection() {
    return {
      countDocuments: async (filter) =>
        users.filter((user) => matchesCustomerFilter(user, filter)).length,
      find(filter) {
        return {
          project() {
            return this;
          },
          toArray: async () =>
            users
              .filter((user) => matchesCustomerFilter(user, filter))
              .map(({ email }) => ({ email })),
        };
      },
    };
  },
});

const matchesCustomerFilter = (user, filter) =>
  user.role === filter.role &&
  typeof user.email === "string" &&
  filter.email.$regex.test(user.email);

const makeResponse = () => ({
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
});

test("recipient summary counts only registered customers with valid email addresses", async () => {
  database = createDatabase([
    { role: "user", email: "one@example.com" },
    { role: "admin", email: "admin@example.com" },
    { role: "user", email: "invalid-address" },
    { role: "user", email: "two@example.com" },
  ]);
  const response = makeResponse();

  await GetEmailCampaignRecipients({}, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.recipientCount, 2);
  assert.equal(response.body.senderConfigured, true);
});

test("campaign sends the admin-authored subject and message separately to each customer", async () => {
  database = createDatabase([
    { role: "user", email: "one@example.com" },
    { role: "admin", email: "admin@example.com" },
    { role: "user", email: "two@example.com" },
  ]);
  const response = makeResponse();

  await SendEmailCampaign(
    { body: { subject: "Weekend offer", message: "Save 20% this weekend." } },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.sentCount, 2);
  assert.deepEqual(
    deliveries.map(({ to, subject, text }) => ({ to, subject, text })),
    [
      {
        to: "one@example.com",
        subject: "Weekend offer",
        text: "Save 20% this weekend.",
      },
      {
        to: "two@example.com",
        subject: "Weekend offer",
        text: "Save 20% this weekend.",
      },
    ],
  );
});

test("campaign removes Google App Password display spaces before SMTP authentication", async () => {
  database = createDatabase([{ role: "user", email: "one@example.com" }]);
  process.env.GMAIL_USER = " sender@example.com ";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  const response = makeResponse();

  await SendEmailCampaign(
    { body: { subject: "Update", message: "A customer update." } },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.deepEqual(smtpAuth, {
    user: "sender@example.com",
    pass: "abcdefghijklmnop",
  });
});

test("campaign stops and reports partial delivery when SMTP fails", async () => {
  database = createDatabase([
    { role: "user", email: "one@example.com" },
    { role: "user", email: "two@example.com" },
    { role: "user", email: "three@example.com" },
  ]);
  failAtDelivery = 1;
  const response = makeResponse();

  await SendEmailCampaign(
    { body: { subject: "Update", message: "A customer update." } },
    response,
  );

  assert.equal(response.statusCode, 502);
  assert.equal(response.body.sentCount, 1);
  assert.equal(response.body.recipientCount, 3);
  assert.equal(deliveries.length, 1);
});

test("campaign explains when Gmail rejects the configured credentials", async () => {
  database = createDatabase([{ role: "user", email: "one@example.com" }]);
  failAtDelivery = 0;
  smtpError = Object.assign(new Error("Authentication failed"), {
    code: "EAUTH",
    responseCode: 535,
  });
  const response = makeResponse();

  await SendEmailCampaign(
    { body: { subject: "Update", message: "A customer update." } },
    response,
  );

  assert.equal(response.statusCode, 502);
  assert.match(response.body.message, /Google App Password/);
  assert.equal(response.body.sentCount, 0);
});
