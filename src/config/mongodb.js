const dns = require("node:dns");
const path = require("node:path");
const { MongoClient, ObjectId } = require("mongodb");

require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env") });

const url = process.env.URL;
let clientPromise;

const isDnsResponseError = (error) => {
    let currentError = error;
    while (currentError) {
        if (
            currentError.code === "EBADRESP" ||
            String(currentError.message || "").includes("EBADRESP")
        ) {
            return true;
        }
        currentError = currentError.cause;
    }
    return false;
};

const connectToDatabase = async () => {
    const client = new MongoClient(url);
    try {
        await client.connect();
        console.log("MongoDB connected.");
        return client;
    } catch (error) {
        try {
            await client.close();
        } catch (closeError) {
            console.error("MongoDB client cleanup failed:", closeError.message);
        }
        throw error;
    }
};

const MongodbClient = async () => {
    if (!url) {
        throw new Error("Missing URL in the e-commerce backend environment.");
    }

    if (!clientPromise) {
        clientPromise = (async () => {
            try {
                return await connectToDatabase();
            } catch (error) {
                if (!isDnsResponseError(error)) {
                    throw error;
                }

                const systemDnsServers = dns.getServers();
                const fallbackDnsServer =
                    process.env.MONGODB_DNS_SERVER || "1.1.1.1";
                console.warn(
                    "System DNS failed the MongoDB Atlas SRV lookup; retrying with the configured fallback DNS server.",
                );
                dns.setServers([fallbackDnsServer]);

                try {
                    return await connectToDatabase();
                } catch (fallbackError) {
                    dns.setServers(systemDnsServers);
                    throw fallbackError;
                }
            }
        })().catch((error) => {
            clientPromise = null;
            console.error("MongoDB connection failed:", error.message);
            throw error;
        });
    }

    return clientPromise;
};

const MongodbData = async () => (await MongodbClient()).db("Ecommerce");

const WithTransaction = async (operation) => {
    const client = await MongodbClient();
    const session = client.startSession();
    try {
        let result;
        await session.withTransaction(async () => {
            result = await operation(client.db("Ecommerce"), session);
        });
        return result;
    } finally {
        await session.endSession();
    }
};

const CloseMongoClient = async () => {
    if (!clientPromise) {
        return;
    }

    const client = await clientPromise;
    clientPromise = null;
    await client.close();
};

const EnsureCartIndexes = async (database) => {
    const db = database || (await MongodbData());
    const collection = db.collection("Cart");
    let indexes;
    try {
        indexes = await collection.listIndexes().toArray();
    } catch (error) {
        if (error.codeName !== "NamespaceNotFound") {
            throw error;
        }
        indexes = [];
    }

    const invalidOwner = await collection
        .aggregate([
            {
                $match: {
                    $expr: {
                        $not: [
                            {
                                $in: [
                                    { $type: "$userId" },
                                    ["objectId", "string"],
                                ],
                            },
                        ],
                    },
                },
            },
            { $limit: 1 },
        ])
        .toArray();
    if (invalidOwner.length > 0) {
        throw new Error(
            "Cart documents with missing or unsupported user ids must be resolved before startup.",
        );
    }

    const stringOwners = await collection
        .find({ userId: { $type: "string" } })
        .project({ _id: 1, userId: 1 })
        .toArray();
    if (stringOwners.some((cart) => !ObjectId.isValid(cart.userId))) {
        throw new Error(
            "Cart documents with invalid string user ids must be resolved before startup.",
        );
    }

    const duplicateCart = await collection
        .aggregate([
            { $match: { userId: { $exists: true, $ne: null } } },
            {
                $group: {
                    _id: {
                        $toLower: {
                            $convert: {
                                input: "$userId",
                                to: "string",
                                onError: "invalid",
                            },
                        },
                    },
                    count: { $sum: 1 },
                },
            },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 },
        ])
        .toArray();
    if (duplicateCart.length > 0) {
        throw new Error(
            "Duplicate cart owners exist. Resolve them before creating the unique Cart.userId index.",
        );
    }

    await collection.updateMany(
        { userId: { $type: "string" } },
        [{ $set: { userId: { $toObjectId: "$userId" } } }],
    );

    const userIndexExists = indexes.some(
        (index) =>
            index.unique === true &&
            index.key?.userId === 1 &&
            Object.keys(index.key).length === 1 &&
            !index.partialFilterExpression &&
            index.sparse !== true,
    );

    if (!userIndexExists) {
        await collection.createIndex(
            { userId: 1 },
            { unique: true, name: "cart_user_id_unique" },
        );
    }

    if (!indexes.some((index) => index.key?.reservationExpiresAt === 1)) {
        await collection.createIndex(
            { reservationExpiresAt: 1 },
            { name: "cart_reservation_expiry" },
        );
    }

    await collection.updateMany(
        {
            items: { $ne: [] },
            $or: [
                { reservationExpiresAt: { $exists: false } },
                { reservationExpiresAt: null },
                { reservationId: { $exists: false } },
                { reservationId: null },
            ],
        },
        {
            $set: {
                reservationExpiresAt: new Date(
                    Date.now() + 24 * 60 * 60 * 1000,
                ),
                reservationId: new ObjectId().toString(),
            },
        },
    );
};

const EnsureReviewIndexes = async (database) => {
    const db = database || (await MongodbData());
    const collection = db.collection("Reviews");
    let indexes;
    try {
        indexes = await collection.listIndexes().toArray();
    } catch (error) {
        if (error.codeName !== "NamespaceNotFound") {
            throw error;
        }
        indexes = [];
    }

    const duplicates = await collection
        .aggregate([
            {
                $group: {
                    _id: {
                        userId: "$userId",
                        productId: "$productId",
                    },
                    count: { $sum: 1 },
                },
            },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 },
        ])
        .toArray();
    if (duplicates.length > 0) {
        throw new Error(
            "Duplicate Reviews documents exist for a customer and product. Resolve them through a manual, reviewed process before creating the unique review index.",
        );
    }

    const uniqueIndexExists = indexes.some(
        (index) =>
            index.unique === true &&
            index.key?.userId === 1 &&
            index.key?.productId === 1 &&
            Object.keys(index.key).length === 2,
    );
    if (!uniqueIndexExists) {
        await collection.createIndex(
            { userId: 1, productId: 1 },
            {
                unique: true,
                name: "review_customer_product_unique",
            },
        );
    }
};

const EnsurePaymentIndexes = async (database) => {
    const db = database || (await MongodbData());

    const paymentCollection = db.collection("PaymentOrders");
    let paymentIndexes;
    try {
        paymentIndexes = await paymentCollection.listIndexes().toArray();
    } catch (error) {
        if (error.codeName !== "NamespaceNotFound") {
            throw error;
        }
        paymentIndexes = [];
    }
    const duplicatePaymentOrders = await paymentCollection
        .aggregate([
            { $match: { razorpayOrderId: { $exists: true, $ne: null } } },
            { $group: { _id: "$razorpayOrderId", count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 },
        ])
        .toArray();
    if (duplicatePaymentOrders.length > 0) {
        throw new Error(
            "Duplicate Razorpay payment-order records exist. Resolve them through a manual reviewed process before creating payment indexes.",
        );
    }
    if (!paymentIndexes.some(
        (index) =>
            index.unique === true &&
            index.key?.razorpayOrderId === 1 &&
            Object.keys(index.key).length === 1,
    )) {
        await paymentCollection.createIndex(
            { razorpayOrderId: 1 },
            {
                unique: true,
                name: "payment_razorpay_order_unique",
            },
        );
    }

    await paymentCollection.createIndex(
        { expiresAt: 1 },
        { name: "payment_intent_expiry" },
    );

    const eventCollection = db.collection("RazorpayWebhookEvents");
    let eventIndexes;
    try {
        eventIndexes = await eventCollection.listIndexes().toArray();
    } catch (error) {
        if (error.codeName !== "NamespaceNotFound") {
            throw error;
        }
        eventIndexes = [];
    }
    const duplicateWebhookEvents = await eventCollection
        .aggregate([
            { $match: { eventId: { $exists: true, $ne: null } } },
            { $group: { _id: "$eventId", count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 },
        ])
        .toArray();
    if (duplicateWebhookEvents.length > 0) {
        throw new Error(
            "Duplicate Razorpay webhook event records exist. Resolve them through a manual reviewed process before creating webhook indexes.",
        );
    }
    if (!eventIndexes.some(
        (index) =>
            index.unique === true &&
            index.key?.eventId === 1 &&
            Object.keys(index.key).length === 1,
    )) {
        await eventCollection.createIndex(
            { eventId: 1 },
            {
                unique: true,
                name: "razorpay_webhook_event_unique",
            },
        );
    }
};

const EnsureInventoryIndexes = async (database) => {
    const db = database || (await MongodbData());
    const productCollection = db.collection("Products");
    await productCollection.createIndex(
        { qty: 1, isAvailable: 1 },
        { name: "product_inventory_availability" },
    );

    const cartCollection = db.collection("Cart");
    await cartCollection.createIndex(
        { reservationExpiresAt: 1 },
        { name: "cart_reservation_expiry" },
    );
};

module.exports = {
    MongodbData,
    MongodbClient,
    WithTransaction,
    EnsureCartIndexes,
    EnsureReviewIndexes,
    EnsurePaymentIndexes,
    EnsureInventoryIndexes,
    CloseMongoClient,
};
