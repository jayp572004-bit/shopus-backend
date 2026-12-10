const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let targetUser;
let usersResult = [];
let updatedStatus;
let projection;

const database = {
  collection(name) {
    assert.equal(name, "users");
    return {
      find() {
        return {
          project(value) {
            projection = value;
            return {
              async toArray() {
                return usersResult;
              },
            };
          },
        };
      },
      async findOne(_filter, options) {
        projection = options?.projection;
        return targetUser;
      },
      async updateOne(_filter, update) {
        updatedStatus = update.$set.isActive;
        return { matchedCount: 1 };
      },
    };
  },
};

require("../src/config/mongodb").MongodbData = async () => database;
const {
  FetchUser,
  FetcSingleUserProfile,
  UpdateUserStatus,
} = require("../src/controllers/Admin.controllers");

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
  return response;
};

test.beforeEach(() => {
  targetUser = null;
  usersResult = [];
  updatedStatus = undefined;
  projection = undefined;
});

test("Admin user list excludes password hashes", async () => {
  usersResult = [{ _id: new ObjectId(), username: "Customer" }];
  const response = createResponse();

  await FetchUser({}, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(projection, { password: 0 });
  assert.deepEqual(response.body.usersdata, usersResult);
});

test("Admin user detail uses the route id and excludes password hashes", async () => {
  const userId = new ObjectId();
  targetUser = { _id: userId, username: "Customer" };
  const response = createResponse();

  await FetcSingleUserProfile({ params: { id: userId.toString() } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(projection, { password: 0 });
  assert.equal(response.body.user, targetUser);
});

test("Admin can block a customer, but cannot block itself or another admin", async () => {
  const adminId = new ObjectId();
  const customerId = new ObjectId();
  targetUser = { _id: customerId, role: "user" };
  const customerResponse = createResponse();

  await UpdateUserStatus(
    {
      params: { id: customerId.toString() },
      body: { isActive: false },
      user: { _id: adminId.toString(), role: "admin" },
    },
    customerResponse,
  );

  assert.equal(customerResponse.statusCode, 200);
  assert.equal(updatedStatus, false);

  targetUser = { _id: new ObjectId(), role: "admin" };
  const otherAdminResponse = createResponse();
  await UpdateUserStatus(
    {
      params: { id: targetUser._id.toString() },
      body: { isActive: false },
      user: { _id: adminId.toString(), role: "admin" },
    },
    otherAdminResponse,
  );
  assert.equal(otherAdminResponse.statusCode, 403);

  const selfResponse = createResponse();
  await UpdateUserStatus(
    {
      params: { id: adminId.toString() },
      body: { isActive: false },
      user: { _id: adminId.toString(), role: "admin" },
    },
    selfResponse,
  );
  assert.equal(selfResponse.statusCode, 400);
});
