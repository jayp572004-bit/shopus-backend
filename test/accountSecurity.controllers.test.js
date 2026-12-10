const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const { ObjectId } = require("mongodb");

let user;
let update;
const database = {
  collection(name) {
    assert.equal(name, "users");
    return {
      async findOne(filter) {
        if (String(filter._id) !== String(user._id)) {
          return null;
        }
        return user;
      },
      async updateOne(filter, change) {
        if (
          String(filter._id) !== String(user._id) ||
          filter.password !== user.password
        ) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        update = change.$set;
        Object.assign(user, change.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  },
};

require("../src/config/mongodb").MongodbData = async () => database;
const { ChangePassword, Fetchprofile } = require("../src/controllers/users.controllers");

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

test.beforeEach(async () => {
  user = {
    _id: new ObjectId(),
    role: "user",
    isActive: true,
    credentialVersion: 2,
    password: await bcrypt.hash("old-password", 4),
  };
  update = undefined;
});

test("password change updates the credential version and password", async () => {
  const response = createResponse();

  await ChangePassword(
    {
      user: { _id: user._id.toString(), role: "user" },
      body: {
        oldPassword: "old-password",
        newPassword: "new-password",
        confirmPassword: "new-password",
      },
    },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(update.credentialVersion, 3);
  assert.equal(await bcrypt.compare("new-password", user.password), true);
});

test("blocked account cannot change password", async () => {
  user.isActive = false;
  const response = createResponse();

  await ChangePassword(
    {
      user: { _id: user._id.toString(), role: "user" },
      body: {
        oldPassword: "old-password",
        newPassword: "new-password",
        confirmPassword: "new-password",
      },
    },
    response,
  );

  assert.equal(response.statusCode, 403);
  assert.equal(update, undefined);
});

test("own profile returns only authenticated account data", async () => {
  const response = createResponse();
  await Fetchprofile(
    {
      user: {
        _id: user._id.toString(),
        username: "Own Customer",
        role: "user",
        email: "own@example.test",
      },
      body: { userId: new ObjectId().toString() },
    },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.user._id, user._id.toString());
  assert.equal(response.body.user.role, "user");
});
