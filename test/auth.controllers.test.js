const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { ObjectId } = require("mongodb");

process.env.JWT_SECRETKEY = "shopus-auth-test-secret-with-32-plus-chars";

let users = [];
const database = {
  collection(name) {
    assert.equal(name, "users");
    return {
      async findOne(filter) {
        if (filter.$or) {
          return (
            users.find(
              (user) =>
                filter.$or.some((condition) =>
                  Object.entries(condition).some(
                    ([key, value]) => user[key] === value,
                  ),
                ),
            ) || null
          );
        }
        if (filter.email) {
          return users.find((user) => user.email === filter.email) || null;
        }
        return (
          users.find(
            (user) => String(user._id) === String(filter._id),
          ) || null
        );
      },
      async insertOne(user) {
        const inserted = { ...user, _id: new ObjectId() };
        users.push(inserted);
        return { acknowledged: true, insertedId: inserted._id };
      },
    };
  },
};

require("../src/config/mongodb").MongodbData = async () => database;
const { SignIn, SignUp } = (() => {
  const auth = require("../src/controllers/auth.controllers");
  return { SignIn: auth.Signin, SignUp: auth.SignUp };
})();
const { Authenticate, Authorize } = require("../src/middlewares/Auth.middlewares");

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

test.beforeEach(() => {
  users = [];
});

test("public signup always assigns the customer role", async () => {
  const response = createResponse();

  await SignUp(
    {
      body: {
        username: "Test Customer",
        phone: "6352704160",
        email: "customer@example.test",
        password: "a-test-password",
        profile: "https://example.test/profile.png",
        role: "admin",
      },
    },
    response,
  );

  assert.equal(response.statusCode, 201);
  assert.equal(users.length, 1);
  assert.equal(users[0].role, "user");
  assert.equal(users[0].isActive, true);
  assert.notEqual(users[0].password, "a-test-password");
});

test("login signs a token with the stored server-side role", async () => {
  const user = {
    _id: new ObjectId(),
    username: "Test Seller",
    email: "seller@example.test",
    phone: "6352704160",
    profile: "https://example.test/profile.png",
    role: "seller",
    isActive: true,
    password: await bcrypt.hash("a-test-password", 4),
  };
  users.push(user);
  const response = createResponse();

  await SignIn(
    {
      body: {
        email: user.email,
        password: "a-test-password",
      },
    },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(jwt.verify(response.body.token, process.env.JWT_SECRETKEY).role, "seller");
});

test("valid customer and admin logins return server-side roles", async () => {
  for (const role of ["user", "admin"]) {
    const user = {
      _id: new ObjectId(),
      username: `${role} account`,
      email: `${role}@example.test`,
      role,
      isActive: true,
      credentialVersion: 0,
      password: await bcrypt.hash("a-test-password", 4),
    };
    users.push(user);
    const response = createResponse();

    await SignIn(
      { body: { email: user.email, password: "a-test-password" } },
      response,
    );

    assert.equal(response.statusCode, 200);
    const payload = jwt.verify(response.body.token, process.env.JWT_SECRETKEY, {
      algorithms: ["HS256"],
    });
    assert.equal(payload.role, role);
    assert.equal(payload.credentialVersion, 0);
    assert.equal(payload.username, undefined);
    assert.equal(payload.email, undefined);
  }
});

test("expired, invalid, missing, malformed, and wrong-algorithm JWTs are rejected", async () => {
  const user = {
    _id: new ObjectId(),
    role: "user",
    isActive: true,
    credentialVersion: 0,
  };
  users.push(user);

  const expired = jwt.sign(
    { _id: user._id.toString(), role: "user", credentialVersion: 0 },
    process.env.JWT_SECRETKEY,
    { algorithm: "HS256", expiresIn: -1 },
  );
  const invalid = "header.payload.signature";
  const wrongAlgorithm = jwt.sign(
    { _id: user._id.toString(), role: "user", credentialVersion: 0, exp: Math.floor(Date.now() / 1000) + 60 },
    process.env.JWT_SECRETKEY,
    { algorithm: "HS384" },
  );

  for (const authorization of [
    undefined,
    "",
    "Bearer",
    "Bearer token extra",
    "Basic value",
    `Bearer ${expired}`,
    `Bearer ${invalid}`,
    `Bearer ${wrongAlgorithm}`,
  ]) {
    const response = createResponse();
    await Authenticate(
      { headers: authorization ? { authorization } : {} },
      response,
      () => assert.fail("Invalid or missing token must not pass authentication."),
    );
    assert.equal(response.statusCode, 401);
  }
});

test("deleted account with an old token is rejected", async () => {
  const response = createResponse();
  const token = jwt.sign(
    {
      _id: new ObjectId().toString(),
      role: "user",
      credentialVersion: 0,
      exp: Math.floor(Date.now() / 1000) + 60,
    },
    process.env.JWT_SECRETKEY,
    { algorithm: "HS256" },
  );

  await Authenticate(
    { headers: { authorization: `Bearer ${token}` } },
    response,
    () => assert.fail("Deleted account must not pass authentication."),
  );

  assert.equal(response.statusCode, 401);
});

test("credential changes invalidate old tokens", async () => {
  const user = {
    _id: new ObjectId(),
    role: "user",
    isActive: true,
    credentialVersion: 1,
  };
  users.push(user);
  const oldToken = jwt.sign(
    {
      _id: user._id.toString(),
      role: "user",
      credentialVersion: 0,
      exp: Math.floor(Date.now() / 1000) + 60,
    },
    process.env.JWT_SECRETKEY,
    { algorithm: "HS256" },
  );
  const response = createResponse();

  await Authenticate(
    { headers: { authorization: `Bearer ${oldToken}` } },
    response,
    () => assert.fail("Old credential token must not pass authentication."),
  );

  assert.equal(response.statusCode, 401);
});

test("customer cannot access an admin-only operation", () => {
  const response = createResponse();
  let nextCalled = false;

  Authorize("admin")(
    { user: { _id: new ObjectId().toString(), role: "user" } },
    response,
    () => {
      nextCalled = true;
    },
  );

  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 403);
});

test("authentication rejects inactive accounts and multi-role authorization accepts either role", async () => {
  const user = {
    _id: new ObjectId(),
    username: "Inactive Customer",
    email: "inactive@example.test",
    role: "user",
    isActive: false,
  };
  users.push(user);
  const response = createResponse();
  const token = jwt.sign(
    {
      _id: user._id.toString(),
      role: "user",
      credentialVersion: 0,
      exp: Math.floor(Date.now() / 1000) + 60,
    },
    process.env.JWT_SECRETKEY,
    { algorithm: "HS256" },
  );

  await Authenticate(
    { headers: { authorization: `Bearer ${token}` } },
    response,
    () => assert.fail("Inactive user must not pass authentication."),
  );

  assert.equal(response.statusCode, 401);

  let authorized = false;
  const authorizeResponse = createResponse();
  Authorize("seller", "user")(
    { user: { role: "user" } },
    authorizeResponse,
    () => {
      authorized = true;
    },
  );
  assert.equal(authorized, true);
});
