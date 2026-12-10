const test = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "production";
process.env.CORS_ORIGINS =
  "https://shop.example.com,https://admin.example.com";

const app = require("../src/app");

test("production CORS allows configured origins and rejects unconfigured origins", async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();

  try {
    const allowed = await fetch(
      `http://127.0.0.1:${address.port}/health`,
      {
        headers: { Origin: "https://shop.example.com" },
      },
    );
    assert.equal(allowed.status, 200);
    assert.equal(
      allowed.headers.get("access-control-allow-origin"),
      "https://shop.example.com",
    );
    assert.equal(
      allowed.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );

    const rejected = await fetch(
      `http://127.0.0.1:${address.port}/health`,
      {
        headers: { Origin: "https://evil.example.com" },
      },
    );
    assert.equal(
      rejected.headers.get("access-control-allow-origin"),
      null,
    );

    const preflight = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders`,
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://admin.example.com",
          "Access-Control-Request-Method": "PATCH",
          "Access-Control-Request-Headers": "authorization,content-type",
        },
      },
    );
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get("access-control-allow-origin"),
      "https://admin.example.com",
    );
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
