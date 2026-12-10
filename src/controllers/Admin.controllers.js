const { MongodbData, WithTransaction } = require("../config/mongodb");
const { ObjectId } = require("mongodb");
const Razorpay = require("razorpay");
const {
  buildMonthlyCustomerSalesReports,
  getMonthKey,
  getMonthStart,
  formatMonthLabel,
  shiftMonth,
} = require("../utils/monthlyCustomerSalesReport");

let Fetchprofile = async (req, res) => {
  try {
    let admin = req.user;

    return res.status(200).send({
      status: true,
      message: "admin profile fetched successfully.",
      admin,
    });
  } catch (error) {
    console.log(error);
  }
};

let FetchUser = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("users");
    let usersdata = await collection
      .find({})
      .project({ password: 0 })
      .toArray();
    return res
      .status(200)
      .send({ success: true, message: "users data", usersdata });
  } catch (error) {
    console.error("Fetch users failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve users.",
    });
  }
};

let FetcSingleUserProfile = async (req, res) => {
  try {
    let { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid user id.",
      });
    }

    let db = await MongodbData();
    let collection = db.collection("users");

    let user = await collection.findOne(
      { _id: new ObjectId(id) },
      { projection: { password: 0 } },
    );
    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "User found.",
      user,
    });
  } catch (error) {
    console.error("Fetch user profile failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve the user profile.",
    });
  }
};

const normalizeLifecycleStatus = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

const capitalizeLifecycleStatus = (value) => {
  const normalized = normalizeLifecycleStatus(value);
  if (normalized === "cancelled" || normalized === "canceled") {
    return "Cancelled";
  }
  return normalized
    ? normalized.charAt(0).toUpperCase() + normalized.slice(1)
    : "Placed";
};

const UpdateOrderStatus = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).send({
        success: false,
        message: "Only administrators can update order status.",
      });
    }

    const { id } = req.params;
    const requestedStatus =
      req.body?.status ?? req.body?.orderStatus;
    if (
      !ObjectId.isValid(id) ||
      typeof requestedStatus !== "string"
    ) {
      return res.status(400).send({
        success: false,
        message: "A valid order id and status are required.",
      });
    }

    if (
      req.body?.paymentStatus !== undefined ||
      req.body?.paymentMethod !== undefined ||
      req.body?.userId !== undefined
    ) {
      return res.status(400).send({
        success: false,
        message: "Payment fields and ownership fields cannot be changed with order status.",
      });
    }

    const nextStatus = capitalizeLifecycleStatus(requestedStatus);
    const allowedStatusValues = new Set([
      "Processing",
      "Shipped",
      "Delivered",
      "Cancelled",
    ]);
    if (!allowedStatusValues.has(nextStatus)) {
      return res.status(400).send({
        success: false,
        message: "Invalid order status.",
      });
    }

    const db = await MongodbData();
    const collection = db.collection("Orders");
    const order = await collection.findOne({ _id: new ObjectId(id) });
    if (!order) {
      return res.status(404).send({
        success: false,
        message: "Order not found.",
      });
    }

    const currentStatus = capitalizeLifecycleStatus(order.orderStatus);
    if (normalizeLifecycleStatus(order.orderStatus) === normalizeLifecycleStatus(nextStatus)) {
      return res.status(409).send({
        success: false,
        message: "The order already has this status.",
      });
    }

    const allowedTransitions = {
      Placed: new Set(["Processing", "Cancelled"]),
      Processing: new Set(["Shipped", "Cancelled"]),
      Shipped: new Set(["Delivered", "Cancelled"]),
      Delivered: new Set(),
      Cancelled: new Set(),
    };
    if (!allowedTransitions[currentStatus]?.has(nextStatus)) {
      return res.status(409).send({
        success: false,
        message: `Invalid status transition: ${currentStatus} -> ${nextStatus}.`,
      });
    }

    const timestamp = new Date();
    const actorId = String(req.user._id);
    const historyEntry = {
      previousStatus: currentStatus,
      newStatus: nextStatus,
      updatedAt: timestamp,
      updatedBy: actorId,
      updatedByRole: "admin",
    };

    let result;
    if (nextStatus === "Cancelled") {
      if (normalizeLifecycleStatus(order.orderStatus) === "delivered") {
        return res.status(409).send({
          success: false,
          message: "Delivered orders cannot be cancelled through this workflow.",
        });
      }
      if (
        normalizeLifecycleStatus(order.paymentStatus) === "paid" &&
        ["razorpay", "online"].includes(
          normalizeLifecycleStatus(order.paymentMethod),
        )
      ) {
        return res.status(409).send({
          success: false,
          message:
            "Paid Razorpay orders cannot be cancelled until a refund workflow is completed.",
        });
      }
      if (order.stockRestored === true) {
        return res.status(409).send({
          success: false,
          message: "Order stock has already been restored.",
        });
      }

      result = await WithTransaction(async (transactionDb, session) => {
        const orderCollection = transactionDb.collection("Orders");
        const currentOrder = await orderCollection.findOne(
          { _id: new ObjectId(id), orderStatus: order.orderStatus },
          { session },
        );
        if (!currentOrder || currentOrder.stockRestored === true) {
          throw Object.assign(
            new Error("Order status changed or stock was already restored."),
            { statusCode: 409 },
          );
        }

        if (currentOrder.stockRestored !== true) for (const item of currentOrder.items || []) {
          const quantity = Number(item.quantity);
          const productId =
            item.productId instanceof ObjectId
              ? item.productId
              : ObjectId.isValid(String(item.productId))
                ? new ObjectId(String(item.productId))
                : null;
          if (!Number.isInteger(quantity) || quantity <= 0 || !productId) {
            throw Object.assign(
              new Error("Order contains invalid inventory quantities."),
              { statusCode: 409 },
            );
          }
          const restore = await transactionDb.collection("Products").updateOne(
            { _id: productId },
            { $inc: { qty: quantity } },
            { session },
          );
          if (restore.matchedCount !== 1) {
            throw Object.assign(
              new Error("A purchased product could not be restored."),
              { statusCode: 409 },
            );
          }
        }

        const statusResult = await orderCollection.updateOne(
          {
            _id: new ObjectId(id),
            orderStatus: currentOrder.orderStatus,
            stockRestored: { $ne: true },
          },
          {
            $set: {
              orderStatus: nextStatus,
              statusUpdatedAt: timestamp,
              statusUpdatedBy: actorId,
              stockRestored: true,
              stockRestoredAt: timestamp,
              stockRestoredBy: actorId,
            },
            $push: { statusHistory: historyEntry },
          },
          { session },
        );
        if (statusResult.matchedCount !== 1) {
          throw Object.assign(
            new Error("Order status changed or stock was already restored."),
            { statusCode: 409 },
          );
        }
        return statusResult;
      });
    } else {
      result = await collection.updateOne(
        {
          _id: new ObjectId(id),
          orderStatus: order.orderStatus,
        },
        {
          $set: {
            orderStatus: nextStatus,
            statusUpdatedAt: timestamp,
            statusUpdatedBy: actorId,
          },
          $push: { statusHistory: historyEntry },
        },
      );
      if (result.matchedCount !== 1) {
        return res.status(409).send({
          success: false,
          message: "Order status changed by another request. Refresh and try again.",
        });
      }
    }

    return res.status(200).send({
      success: true,
      message: "Order status updated.",
      orderId: id,
      previousStatus: currentStatus,
      orderStatus: nextStatus,
      statusUpdatedAt: timestamp,
      statusHistory: [
        ...(Array.isArray(order.statusHistory) ? order.statusHistory : []),
        historyEntry,
      ],
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Update order status failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to update order status.",
    });
  }
};

const RefundRazorpayOrder = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).send({
        success: false,
        message: "Only administrators can initiate refunds.",
      });
    }

    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "A valid order id is required.",
      });
    }
    if (
      req.body?.amount !== undefined &&
      (!Number.isFinite(Number(req.body.amount)) || Number(req.body.amount) <= 0)
    ) {
      return res.status(400).send({
        success: false,
        message: "Refund amount must be a positive number.",
      });
    }

    const db = await MongodbData();
    const orderCollection = db.collection("Orders");
    const paymentCollection = db.collection("PaymentOrders");
    const order = await orderCollection.findOne({ _id: new ObjectId(id) });
    if (!order) {
      return res.status(404).send({
        success: false,
        message: "Order not found.",
      });
    }
    if (
      ["razorpay", "online"].includes(normalizeLifecycleStatus(order.paymentMethod)) &&
      normalizeLifecycleStatus(order.paymentStatus) !== "paid"
    ) {
      return res.status(409).send({
        success: false,
        message: "Only paid Razorpay orders can be refunded.",
      });
    }
    if (!["Razorpay", "Online"].includes(order.paymentMethod)) {
      return res.status(400).send({
        success: false,
        message: "Refunds are only supported for Razorpay payments.",
      });
    }
    if (!order.paymentId) {
      return res.status(409).send({
        success: false,
        message: "The captured Razorpay payment ID is missing.",
      });
    }

    const previousRefunds = Array.isArray(order.refundHistory)
      ? order.refundHistory
      : [];
    const refundedPaise = previousRefunds.reduce(
      (total, refund) =>
        ["processed", "pending", "created"].includes(
          normalizeLifecycleStatus(refund.status),
        )
          ? total + Number(refund.amountPaise || 0)
          : total,
      0,
    );
    const paymentRecord = await paymentCollection.findOne({
      razorpayOrderId: order.razorpayOrderId,
    });
    const capturedPaise =
      paymentRecord?.amount !== undefined
        ? Number(paymentRecord.amount)
        : Math.round(Number(order.grandTotal) * 100);
    if (
      !Number.isInteger(capturedPaise) ||
      capturedPaise <= 0 ||
      refundedPaise >= capturedPaise
    ) {
      return res.status(409).send({
        success: false,
        message: "No refundable payment amount remains.",
      });
    }

    const requestedRupees =
      req.body?.amount === undefined
        ? null
        : Number(req.body.amount);
    const requestedPaise =
      requestedRupees === null
        ? capturedPaise - refundedPaise
        : Math.round(requestedRupees * 100);
    if (
      !Number.isInteger(requestedPaise) ||
      requestedPaise <= 0 ||
      requestedPaise > capturedPaise - refundedPaise
    ) {
      return res.status(400).send({
        success: false,
        message: "Refund amount exceeds the remaining captured payment.",
      });
    }

    const idempotencyKey =
      typeof req.body?.idempotencyKey === "string" &&
      req.body.idempotencyKey.trim()
        ? req.body.idempotencyKey.trim()
        : `refund_${order._id}_${requestedPaise}_${Date.now()}`;
    const existing = previousRefunds.find(
      (refund) =>
        refund.idempotencyKey === idempotencyKey &&
        ["created", "pending", "processed", "failed"].includes(
          normalizeLifecycleStatus(refund.status),
        ),
    );
    if (existing) {
      return res.status(409).send({
        success: false,
        message: "This refund request has already been submitted.",
        refund: existing,
      });
    }

    if (
      !process.env.RAZORPAY_KEY_ID ||
      !process.env.RAZORPAY_KEY_SECRET
    ) {
      return res.status(503).send({
        success: false,
        message: "Razorpay refund processing is not configured.",
      });
    }

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });
    let refund;
    try {
      refund = await razorpay.refunds.create({
        payment_id: order.paymentId,
        amount: requestedPaise,
        receipt: idempotencyKey,
        notes: {
          orderId: String(order._id),
          initiatedBy: String(req.user._id),
        },
      });
    } catch (error) {
      const timestamp = new Date();
      await orderCollection.updateOne(
        { _id: order._id },
        {
          $push: {
            refundHistory: {
              idempotencyKey,
              refundId: null,
              amountPaise: requestedPaise,
              status: "Failed",
              reason:
                error.error?.description ||
                "Razorpay refund request failed.",
              initiatedAt: timestamp,
              initiatedBy: String(req.user._id),
              initiatedByRole: "admin",
            },
          },
        },
      );
      return res.status(502).send({
        success: false,
        message: "Razorpay refund request failed.",
      });
    }

    const timestamp = new Date();
    const refundStatus = normalizeLifecycleStatus(refund.status);
    const normalizedRefundStatus =
      refundStatus === "processed"
        ? "Processed"
        : refundStatus === "failed"
          ? "Failed"
          : "Pending";
    const refundEntry = {
      idempotencyKey,
      refundId: refund.id,
      amountPaise: requestedPaise,
      status: normalizedRefundStatus,
      initiatedAt: timestamp,
      updatedAt: timestamp,
      initiatedBy: String(req.user._id),
      initiatedByRole: "admin",
    };

    await WithTransaction(async (transactionDb, session) => {
      const currentOrder = await transactionDb.collection("Orders").findOne(
        { _id: order._id },
        { session },
      );
      if (!currentOrder) {
        throw new Error("Order disappeared during refund.");
      }

      const nextRefundTotal =
        previousRefunds
          .filter((entry) =>
            ["Processed", "Pending", "Created"].includes(entry.status),
          )
          .reduce(
            (total, entry) => total + Number(entry.amountPaise || 0),
            0,
          ) + requestedPaise;
      const fullyRefunded = nextRefundTotal >= capturedPaise;
      const refundPaymentStatus =
        fullyRefunded
          ? "Refunded"
          : "Partially Refunded";

      const update = {
        $set: {
          refundStatus: normalizedRefundStatus,
          refundPaymentStatus,
          paymentStatus:
            normalizedRefundStatus === "Processed"
              ? refundPaymentStatus
              : currentOrder.paymentStatus,
          refundedAt:
            normalizedRefundStatus === "Processed" ? timestamp : null,
        },
        $push: { refundHistory: refundEntry },
      };

      if (
        normalizedRefundStatus === "Processed" &&
        fullyRefunded &&
        normalizeLifecycleStatus(currentOrder.orderStatus) !== "delivered"
      ) {
        update.$set.orderStatus = "Cancelled";
        if (currentOrder.stockRestored !== true) {
          update.$set.stockRestored = true;
          update.$set.stockRestoredAt = timestamp;
          update.$set.stockRestoredBy = String(req.user._id);
        }
        update.$set.statusUpdatedAt = timestamp;
        update.$set.statusUpdatedBy = String(req.user._id);

        for (const item of currentOrder.items || []) {
          const quantity = Number(item.quantity);
          const productId =
            item.productId instanceof ObjectId
              ? item.productId
              : ObjectId.isValid(String(item.productId))
                ? new ObjectId(String(item.productId))
                : null;
          if (!Number.isInteger(quantity) || quantity <= 0 || !productId) {
            throw new Error("Refunded order contains invalid inventory.");
          }
          const restore = await transactionDb.collection("Products").updateOne(
            { _id: productId },
            { $inc: { qty: quantity } },
            { session },
          );
          if (restore.matchedCount !== 1) {
            throw new Error("Refunded product stock could not be restored.");
          }
        }
        update.$push.statusHistory = {
          previousStatus: currentOrder.orderStatus,
          newStatus: "Cancelled",
          updatedAt: timestamp,
          updatedBy: String(req.user._id),
          updatedByRole: "admin",
          reason: "Full Razorpay refund processed",
        };
      }

      await transactionDb.collection("Orders").updateOne(
        { _id: order._id },
        update,
        { session },
      );
    });

    return res.status(200).send({
      success: true,
      message:
        normalizedRefundStatus === "Processed"
          ? "Refund processed successfully."
          : "Refund request submitted.",
      refund: refundEntry,
      orderId: id,
    });
  } catch (error) {
    console.error("Refund request failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to process refund request.",
    });
  }
};

const CollectCODPayment = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).send({
        success: false,
        message: "Only administrators can record COD payment collection.",
      });
    }

    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "A valid order id is required.",
      });
    }
    if (
      req.body?.paymentStatus !== undefined ||
      req.body?.orderStatus !== undefined ||
      req.body?.paymentMethod !== undefined ||
      req.body?.userId !== undefined
    ) {
      return res.status(400).send({
        success: false,
        message: "COD collection must be confirmed by the collection endpoint only.",
      });
    }

    const db = await MongodbData();
    const collection = db.collection("Orders");
    const order = await collection.findOne({ _id: new ObjectId(id) });
    if (!order) {
      return res.status(404).send({
        success: false,
        message: "Order not found.",
      });
    }
    if (normalizeLifecycleStatus(order.paymentMethod) !== "cod") {
      return res.status(400).send({
        success: false,
        message: "Payment collection is only available for COD orders.",
      });
    }
    if (normalizeLifecycleStatus(order.orderStatus) !== "delivered") {
      return res.status(409).send({
        success: false,
        message: "COD payment can be collected only after delivery.",
      });
    }
    if (normalizeLifecycleStatus(order.paymentStatus) === "paid") {
      return res.status(409).send({
        success: false,
        message: "COD payment has already been recorded as collected.",
      });
    }

    const timestamp = new Date();
    const actorId = String(req.user._id);
    const paymentHistoryEntry = {
      previousStatus: String(order.paymentStatus || "Pending"),
      newStatus: "Paid",
      updatedAt: timestamp,
      updatedBy: actorId,
      updatedByRole: "admin",
      action: "COD payment collected",
    };
    const result = await collection.updateOne(
      {
        _id: new ObjectId(id),
        paymentMethod: order.paymentMethod,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
      },
      {
        $set: {
          paymentStatus: "Paid",
          codCollectedAt: timestamp,
          codCollectedBy: actorId,
        },
        $push: { paymentHistory: paymentHistoryEntry },
      },
    );
    if (result.matchedCount !== 1) {
      return res.status(409).send({
        success: false,
        message: "Payment state changed by another request. Refresh and try again.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "COD payment collection recorded.",
      orderId: id,
      paymentStatus: "Paid",
      codCollectedAt: timestamp,
    });
  } catch (error) {
    console.error("Collect COD payment failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to record COD payment collection.",
    });
  }
};

const UpdateUserStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    if (!ObjectId.isValid(id) || typeof isActive !== "boolean") {
      return res.status(400).send({
        success: false,
        message: "A valid user id and boolean status are required.",
      });
    }

    if (
      ObjectId.isValid(String(req.user._id)) &&
      new ObjectId(String(req.user._id)).equals(new ObjectId(id))
    ) {
      return res.status(400).send({
        success: false,
        message: "You cannot disable your own account.",
      });
    }

    const db = await MongodbData();
    const collection = db.collection("users");
    const targetUser = await collection.findOne(
      { _id: new ObjectId(id) },
      { projection: { role: 1 } },
    );

    if (!targetUser) {
      return res.status(404).send({
        success: false,
        message: "User not found.",
      });
    }
    if (targetUser.role === "admin") {
      return res.status(403).send({
        success: false,
        message: "Admin accounts cannot be disabled from user management.",
      });
    }

    const result = await collection.updateOne(
      { _id: new ObjectId(id), role: { $ne: "admin" } },
      { $set: { isActive, updatedAt: new Date() } },
    );
    if (result.matchedCount !== 1) {
      return res.status(409).send({
        success: false,
        message: "User status changed; refresh and try again.",
      });
    }

    return res.status(200).send({
      success: true,
      message: isActive ? "User activated." : "User blocked.",
      userId: id,
      isActive,
    });
  } catch (error) {
    console.error("Update user status failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to update user status.",
    });
  }
};

const GetCustomerSalesReport = async (req, res) => {
  try {
    const db = await MongodbData();
    const requestedMonth = req?.query?.month;
    let monthStart = null;
    let monthEnd = null;
    let monthLabel = null;
    if (requestedMonth) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)) {
        return res.status(400).send({
          success: false,
          message: "Month must use the YYYY-MM format.",
        });
      }
      monthStart = getMonthStart(requestedMonth);
      monthEnd = getMonthStart(shiftMonth(requestedMonth, 1));
      monthLabel = formatMonthLabel(requestedMonth);
    }
    const orderTotal = {
      $convert: {
        input: "$grandTotal",
        to: "double",
        onError: 0,
        onNull: 0,
      },
    };
    const normalizedOrderStatus = {
      $toLower: { $ifNull: ["$orderStatus", ""] },
    };
    const normalizedPaymentStatus = {
      $toLower: { $ifNull: ["$paymentStatus", ""] },
    };
    const isCancelled = {
      $in: [normalizedOrderStatus, ["cancelled", "canceled"]],
    };
    const isPaidSale = {
      $and: [
        { $eq: [normalizedPaymentStatus, "paid"] },
        { $not: [isCancelled] },
      ],
    };

    const customers = await db
      .collection("Orders")
      .aggregate([
        {
          $match: {
            userId: { $exists: true, $ne: null },
            ...(monthStart
              ? {
                  $expr: {
                    $and: [
                      {
                        $gte: [
                          {
                            $convert: {
                              input: { $ifNull: ["$createdAt", "$add_At"] },
                              to: "date",
                              onError: null,
                              onNull: null,
                            },
                          },
                          monthStart,
                        ],
                      },
                      {
                        $lt: [
                          {
                            $convert: {
                              input: { $ifNull: ["$createdAt", "$add_At"] },
                              to: "date",
                              onError: null,
                              onNull: null,
                            },
                          },
                          monthEnd,
                        ],
                      },
                    ],
                  },
                }
              : {}),
          },
        },
        {
          $group: {
            _id: { $toString: "$userId" },
            deliveryName: { $first: "$address.name" },
            orderCount: { $sum: 1 },
            totalOrderValue: { $sum: orderTotal },
            paidOrderCount: {
              $sum: { $cond: [isPaidSale, 1, 0] },
            },
            paidRevenue: {
              $sum: { $cond: [isPaidSale, orderTotal, 0] },
            },
            cancelledOrderCount: {
              $sum: { $cond: [isCancelled, 1, 0] },
            },
            lastOrderDate: {
              $max: { $ifNull: ["$createdAt", "$add_At"] },
            },
          },
        },
        {
          $lookup: {
            from: "users",
            let: { customerId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: [{ $toString: "$_id" }, "$$customerId"],
                  },
                },
              },
              { $project: { _id: 0, username: 1 } },
            ],
            as: "customer",
          },
        },
        {
          $project: {
            _id: 0,
            customerId: "$_id",
            customerName: {
              $ifNull: [
                { $arrayElemAt: ["$customer.username", 0] },
                { $ifNull: ["$deliveryName", "Customer"] },
              ],
            },
            orderCount: 1,
            totalOrderValue: 1,
            paidOrderCount: 1,
            paidRevenue: 1,
            cancelledOrderCount: 1,
            lastOrderDate: 1,
          },
        },
        {
          $sort: {
            paidRevenue: -1,
            totalOrderValue: -1,
            customerName: 1,
          },
        },
      ])
      .toArray();

    const customerRows = customers.map((customer) => ({
      customerName: String(customer.customerName || "Customer"),
      orderCount: Number(customer.orderCount) || 0,
      totalOrderValue: Number(customer.totalOrderValue) || 0,
      paidOrderCount: Number(customer.paidOrderCount) || 0,
      paidRevenue: Number(customer.paidRevenue) || 0,
      cancelledOrderCount: Number(customer.cancelledOrderCount) || 0,
      lastOrderDate: customer.lastOrderDate || null,
      customerId: String(customer.customerId || ""),
      items: [],
      orders: [],
    }));
    const detailRows = await db
        .collection("Orders")
        .aggregate([
          {
            $set: {
              reportDate: {
                $switch: {
                  branches: [
                    {
                      case: {
                        $ne: [
                          {
                            $convert: {
                              input: "$createdAt",
                              to: "date",
                              onError: null,
                              onNull: null,
                            },
                          },
                          null,
                        ],
                      },
                      then: {
                        $convert: {
                          input: "$createdAt",
                          to: "date",
                          onError: null,
                          onNull: null,
                        },
                      },
                    },
                  ],
                  default: {
                    $ifNull: [
                      {
                        $dateFromString: {
                          dateString: "$add_At",
                          format: "%d/%m/%Y",
                          onError: null,
                        },
                      },
                      {
                        $dateFromString: {
                          dateString: "$add_At",
                          format: "%m/%d/%Y",
                          onError: null,
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          {
            $match: {
              userId: { $exists: true, $ne: null },
              ...(monthStart
                ? {
                    $expr: {
                      $and: [
                        { $ne: ["$reportDate", null] },
                        { $gte: ["$reportDate", monthStart] },
                        { $lt: ["$reportDate", monthEnd] },
                      ],
                    },
                  }
                : {}),
            },
          },
          { $unwind: "$items" },
          {
            $set: {
              normalizedItemName: { $ifNull: ["$items.name", "Unknown item"] },
              itemQuantity: {
                $convert: {
                  input: "$items.quantity",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
              itemAmount: {
                $convert: {
                  input: "$items.total",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
              itemPrice: {
                $convert: {
                  input: "$items.price",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
              detailPaidSale: {
                $and: [
                  {
                    $eq: [
                      { $toLower: { $ifNull: ["$paymentStatus", ""] } },
                      "paid",
                    ],
                  },
                  {
                    $not: [
                      {
                        $in: [
                          { $toLower: { $ifNull: ["$orderStatus", ""] } },
                          ["cancelled", "canceled"],
                        ],
                      },
                    ],
                  },
                ],
              },
              detailCancelled: {
                $in: [
                  { $toLower: { $ifNull: ["$orderStatus", ""] } },
                  ["cancelled", "canceled"],
                ],
              },
            },
          },
          {
            $group: {
              _id: {
                customerId: { $toString: "$userId" },
                itemName: "$normalizedItemName",
              },
              quantity: { $sum: "$itemQuantity" },
              amount: { $sum: "$itemAmount" },
              unitPrice: { $first: "$itemPrice" },
              paidAmount: {
                $sum: { $cond: ["$detailPaidSale", "$itemAmount", 0] },
              },
              cancelledQuantity: {
                $sum: { $cond: ["$detailCancelled", "$itemQuantity", 0] },
              },
            },
          },
          { $sort: { "_id.itemName": 1 } },
        ])
        .toArray();

      detailRows.forEach((row) => {
        if (!row?._id?.customerId) return;
        const customerId = String(row._id.customerId);
        const customerRow = customerRows.find(
          (candidate) => candidate.customerId === customerId,
        );
        if (customerRow) {
          customerRow.items.push({
            itemName: String(row._id.itemName || "Unknown item"),
            quantity: Number(row.quantity) || 0,
            unitPrice: Number(row.unitPrice) || 0,
            amount: Number(row.amount) || 0,
            paidAmount: Number(row.paidAmount) || 0,
            cancelledQuantity: Number(row.cancelledQuantity) || 0,
          });
        }
      });

    const orderRows = await db
      .collection("Orders")
      .aggregate([
        {
          $set: {
            reportDate: {
              $convert: {
                input: { $ifNull: ["$createdAt", "$add_At"] },
                to: "date",
                onError: null,
                onNull: null,
              },
            },
          },
        },
        {
          $match: {
            userId: { $exists: true, $ne: null },
            ...(monthStart
              ? {
                  $expr: {
                    $and: [
                      { $ne: ["$reportDate", null] },
                      { $gte: ["$reportDate", monthStart] },
                      { $lt: ["$reportDate", monthEnd] },
                    ],
                  },
                }
              : {}),
          },
        },
        { $sort: { reportDate: -1 } },
        {
          $project: {
            _id: 1,
            customerId: { $toString: "$userId" },
            orderDate: { $ifNull: ["$createdAt", "$add_At"] },
            items: 1,
            subtotal: 1,
            discountAmount: 1,
            shippingCharge: 1,
            grandTotal: 1,
            paymentMethod: 1,
            paymentStatus: 1,
            paymentId: 1,
            orderStatus: 1,
            address: 1,
          },
        },
      ])
      .toArray();

    orderRows.forEach((order) => {
      const customerRow = customerRows.find(
        (candidate) => candidate.customerId === String(order.customerId),
      );
      if (!customerRow) return;
      customerRow.orders.push({
        orderId: String(order._id || ""),
        orderDate: order.orderDate || null,
        items: Array.isArray(order.items) ? order.items : [],
        subtotal: Number(order.subtotal) || 0,
        discountAmount: Number(order.discountAmount) || 0,
        shippingCharge: Number(order.shippingCharge) || 0,
        grandTotal: Number(order.grandTotal) || 0,
        paymentMethod: String(order.paymentMethod || "—"),
        paymentStatus: String(order.paymentStatus || "—"),
        paymentId: String(order.paymentId || "—"),
        orderStatus: String(order.orderStatus || "—"),
        address: order.address || {},
      });
    });
    const summary = customerRows.reduce(
      (totals, customer) => ({
        customerCount: totals.customerCount + 1,
        orderCount: totals.orderCount + customer.orderCount,
        totalOrderValue: totals.totalOrderValue + customer.totalOrderValue,
        paidOrderCount: totals.paidOrderCount + customer.paidOrderCount,
        paidRevenue: totals.paidRevenue + customer.paidRevenue,
        cancelledOrderCount:
          totals.cancelledOrderCount + customer.cancelledOrderCount,
      }),
      {
        customerCount: 0,
        orderCount: 0,
        totalOrderValue: 0,
        paidOrderCount: 0,
        paidRevenue: 0,
        cancelledOrderCount: 0,
      },
    );

    return res.status(200).send({
      success: true,
      generatedAt: new Date().toISOString(),
      ...(monthStart ? { monthKey: requestedMonth, monthLabel } : {}),
      summary,
      customers: customerRows,
    });
  } catch (error) {
    console.error("Customer sales report failed:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to generate the customer sales report.",
    });
  }
};

const GetMonthlyCustomerSalesReport = async (_req, res) => {
  try {
    const db = await MongodbData();
    const currentMonth = getMonthKey();
    const startMonth = shiftMonth(currentMonth, -12);
    const reports = await buildMonthlyCustomerSalesReports(
      db,
      startMonth,
      currentMonth,
    );

    return res.status(200).send({
      success: true,
      generatedAt: new Date().toISOString(),
      reports,
      emailConfigured: Boolean(
        process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD,
      ),
    });
  } catch (error) {
    console.error("Monthly customer sales report failed:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to generate monthly customer sales reports.",
    });
  }
};

module.exports = {
  Fetchprofile,
  FetchUser,
  FetcSingleUserProfile,
  UpdateUserStatus,
  UpdateOrderStatus,
  CollectCODPayment,
  RefundRazorpayOrder,
  GetCustomerSalesReport,
  GetMonthlyCustomerSalesReport,
};
