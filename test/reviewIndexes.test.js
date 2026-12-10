const test = require("node:test");
const assert = require("node:assert/strict");

const state = {
  indexes: [],
  duplicates: [],
  creations: [],
};

const collection = {
  listIndexes() {
    return { toArray: async () => state.indexes };
  },
  aggregate() {
    return { toArray: async () => state.duplicates };
  },
  async createIndex(keys, options) {
    state.creations.push({ keys, options });
  },
};
const database = {
  collection(name) {
    assert.equal(name, "Reviews");
    return collection;
  },
};

const { EnsureReviewIndexes } = require("../src/config/mongodb");

test.beforeEach(() => {
  state.indexes = [];
  state.duplicates = [];
  state.creations = [];
});

test("creates the unique customer-product review index", async () => {
  await EnsureReviewIndexes(database);

  assert.equal(state.creations.length, 1);
  assert.deepEqual(state.creations[0], {
    keys: { userId: 1, productId: 1 },
    options: {
      unique: true,
      name: "review_customer_product_unique",
    },
  });
});

test("blocks index creation when duplicate review records exist", async () => {
  state.duplicates = [{ _id: { userId: "one", productId: "two" }, count: 2 }];

  await assert.rejects(
    EnsureReviewIndexes(database),
    /Duplicate Reviews documents exist/,
  );
  assert.equal(state.creations.length, 0);
});
