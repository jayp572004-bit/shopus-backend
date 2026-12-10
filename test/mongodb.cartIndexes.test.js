const test = require("node:test");
const assert = require("node:assert/strict");

const state = {
  indexes: [],
  duplicateOwners: false,
  stringOwners: [],
  indexCreations: [],
  updates: [],
};

const collection = {
  listIndexes() {
    return { toArray: async () => state.indexes };
  },
  aggregate(pipeline) {
    return {
      async toArray() {
        return pipeline.some((stage) => stage.$group) &&
          state.duplicateOwners
          ? [{ _id: "duplicate", count: 2 }]
          : [];
      },
    };
  },
  find() {
    return {
      project() {
        return this;
      },
      async toArray() {
        return state.stringOwners;
      },
    };
  },
  async updateMany(filter, update) {
    state.updates.push({ filter, update });
    return { modifiedCount: 0 };
  },
  async createIndex(keys, options) {
    state.indexCreations.push({ keys, options });
  },
};

const database = {
  collection(name) {
    assert.equal(name, "Cart");
    return collection;
  },
};

const { EnsureCartIndexes } = require("../src/config/mongodb");

test.beforeEach(() => {
  state.indexes = [];
  state.duplicateOwners = false;
  state.stringOwners = [
    { _id: "legacy-cart", userId: "507f1f77bcf86cd799439011" },
  ];
  state.indexCreations = [];
  state.updates = [];
});

test("normalizes legacy string owners and ensures cart indexes", async () => {
  await EnsureCartIndexes(database);

  assert.equal(state.indexCreations.length, 2);
  assert.deepEqual(state.indexCreations[0], {
    keys: { userId: 1 },
    options: { unique: true, name: "cart_user_id_unique" },
  });
  assert.deepEqual(state.updates[0].update, [
    { $set: { userId: { $toObjectId: "$userId" } } },
  ]);
  assert.equal(state.updates[1].update.$set.reservationId.length, 24);
  assert.ok(
    state.updates[1].update.$set.reservationExpiresAt instanceof Date,
  );
});

test("blocks duplicate cart owners without changing cart data", async () => {
  state.duplicateOwners = true;

  await assert.rejects(
    EnsureCartIndexes(database),
    /Duplicate cart owners exist/,
  );
  assert.equal(state.indexCreations.length, 0);
  assert.equal(state.updates.length, 0);
});
