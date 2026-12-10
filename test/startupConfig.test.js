const test = require("node:test");
const assert = require("node:assert/strict");

const { validateStartupConfig } = require("../src/config/startupConfig");

const restoreEnvironment = (original) => {
  for (const key of Object.keys(process.env)) {
    delete process.env[key];
  }
  Object.assign(process.env, original);
};

test("startup configuration requires database, JWT, CORS, and Razorpay API keys in production", () => {
  const original = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.URL = "mongodb://127.0.0.1:27017/Ecommerce";
  process.env.JWT_SECRETKEY = "a-long-random-production-jwt-secret-32-plus";
  process.env.CORS_ORIGINS =
    "https://shop.example.com,https://admin.example.com";
  process.env.RAZORPAY_KEY_ID = "rzp_live_configured";
  process.env.RAZORPAY_KEY_SECRET = "configured-secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "configured-webhook-secret";

  assert.doesNotThrow(validateStartupConfig);
  restoreEnvironment(original);
});

test("startup configuration rejects missing production variables without values", () => {
  const original = { ...process.env };
  process.env.NODE_ENV = "production";
  delete process.env.URL;
  delete process.env.JWT_SECRETKEY;
  delete process.env.CORS_ORIGINS;
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;

  assert.throws(
    validateStartupConfig,
    (error) =>
      error.configNames.includes("URL") &&
      error.configNames.includes("JWT_SECRETKEY") &&
      error.configNames.includes("CORS_ORIGINS") &&
      error.configNames.includes("RAZORPAY_KEY_ID") &&
      error.configNames.includes("RAZORPAY_KEY_SECRET") &&
      !error.configNames.includes("RAZORPAY_WEBHOOK_SECRET"),
  );
  restoreEnvironment(original);
});
