const { ObjectId } = require("mongodb");
const Razorpay = require("razorpay");
const crypto = require("crypto");
const { MongodbData, WithTransaction } = require("../config/mongodb");
const { ExpireCartReservations } = require("./addtocart.controllers");
const {
  getActiveCoupon,
  calculateCouponDiscount,
} = require("../utils/discountCoupons");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

const verifyHmacSha256 = (payload, signature, secret) => {
  if (
    typeof payload !== "string" ||
    typeof signature !== "string" ||
    !/^[a-fA-F0-9]{64}$/.test(signature) ||
    typeof secret !== "string" ||
    secret.length === 0
  ) {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest();
  const received = Buffer.from(signature, "hex");
  return (
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  );
};

// ==========================================
// PLACE ORDER
// ==========================================

let PlaceOrder = async (req, res) => {
  try {
    let userId = req.user?._id;

    let {
      name,
      phone,
      address,
      city,
      state,
      pincode,
      paymentMethod,
      couponCode,
    } =
      req.body;

    // Validate address
    if (!name || !phone || !address || !city || !state || !pincode) {
      return res.status(400).send({
        success: false,
        message: "Complete delivery address is required",
      });
    }

    paymentMethod = paymentMethod || "COD";

    if (!["COD", "Online", "Razorpay"].includes(paymentMethod)) {
      return res.status(400).send({
        success: false,
        message: "Invalid payment method",
      });
    }

    if (typeof userId === "string") {
      if (!ObjectId.isValid(userId)) {
        return res.status(401).send({
          success: false,
          message: "Invalid user account",
        });
      }
      userId = new ObjectId(userId);
    }
    if (!(userId instanceof ObjectId)) {
      return res.status(401).send({
        success: false,
        message: "Invalid user account",
      });
    }

    if (
      paymentMethod !== "COD" &&
      (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET)
    ) {
      return res.status(503).send({
        success: false,
        message:
          "Online payment is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the backend .env file.",
      });
    }

    let db = await MongodbData();

    let CartCollection = db.collection("Cart");
    let ProductCollection = db.collection("Products");

    await ExpireCartReservations({ userId });
    let cart = await CartCollection.findOne({ userId });

    if (!cart || !cart.items || cart.items.length === 0) {
      return res.status(400).send({
        success: false,
        message: "Your cart is empty",
      });
    }
    if (
      !cart.reservationId ||
      !(cart.reservationExpiresAt instanceof Date) ||
      cart.reservationExpiresAt <= new Date()
    ) {
      return res.status(409).send({
        success: false,
        message: "Your cart reservation has expired. Please refresh your cart.",
      });
    }

    let cartItems = cart.items.filter((item) => item.cartStatus === 1);

    if (cartItems.length === 0) {
      return res.status(400).send({
        success: false,
        message: "No active products found in cart",
      });
    }

    // Prepare items and calculate subtotal
    let orderItems = [];
    let subtotal = 0;

    for (let item of cartItems) {
      let productId =
        item.productId instanceof ObjectId
          ? item.productId
          : new ObjectId(item.productId);

      let product = await ProductCollection.findOne({
        _id: productId,
      });

      if (!product) {
        return res.status(404).send({
          success: false,
          message: "One of the products in cart no longer exists",
        });
      }

      let quantity = Number(item.quantity);
      let price = Number(product.price);

      if (
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        !Number.isFinite(price) ||
        price < 0
      ) {
        return res.status(400).send({
          success: false,
          message: "Invalid product quantity or price",
        });
      }

      let total = price * quantity;
      subtotal += total;

      orderItems.push({
        productId: product._id,
        sellerId: String(product.sellerId || ""),
        name: product.name,
        imgurl: product.imgurl,
        price,
        quantity,
        total,
        category: product.category,
        brand: product.brand,
      });
    }

    // Calculate shipping
    let shippingCharge = subtotal >= 5000 ? 0 : 40;
    let discountAmount = 0;
    let appliedCouponCode = null;
    if (couponCode !== undefined && couponCode !== null && couponCode !== "") {
      if (typeof couponCode !== "string") {
        return res.status(400).send({
          success: false,
          message: "Invalid coupon code.",
        });
      }

      const coupon = await getActiveCoupon(db, couponCode);
      if (!coupon) {
        return res.status(400).send({
          success: false,
          message: "Coupon code is invalid or expired.",
        });
      }

      discountAmount = calculateCouponDiscount(coupon, subtotal);
      if (discountAmount === null) {
        return res.status(400).send({
          success: false,
          message: `This coupon requires a minimum order of ₹${coupon.minimumOrderAmount}.`,
        });
      }
      appliedCouponCode = coupon.code;
    }
    let grandTotal = Math.max(0, subtotal + shippingCharge - discountAmount);

    let deliveryAddress = {
      name,
      phone,
      address,
      city,
      state,
      pincode,
    };

    // ==========================================
    // COD: CREATE ORDER DIRECTLY
    // ==========================================

    if (paymentMethod === "COD") {
      const orderId = await WithTransaction(async (transactionDb, session) => {
        const transactionCart = transactionDb.collection("Cart");
        const currentCart = await transactionCart.findOne(
          { userId },
          { session },
        );
        if (
          !currentCart ||
          currentCart.reservationId !== cart.reservationId ||
          !Array.isArray(currentCart.items) ||
          currentCart.items.length === 0
        ) {
          const error = new Error("Cart changed. Please refresh and try again.");
          error.statusCode = 409;
          throw error;
        }

        const clearedCart = await transactionCart.updateOne(
          {
            _id: currentCart._id,
            reservationId: cart.reservationId,
            items: currentCart.items,
          },
          {
            $set: {
              items: [],
              reservationExpiresAt: null,
              reservationId: null,
              updated_At: new Date(),
            },
          },
          { session },
        );
        if (clearedCart.matchedCount !== 1) {
          const error = new Error("Cart changed. Please try again.");
          error.statusCode = 409;
          throw error;
        }

        const order = await transactionDb.collection("Orders").insertOne(
          {
            userId,
            items: orderItems,
            subtotal,
            couponCode: appliedCouponCode,
            discountAmount,
            shippingCharge,
            grandTotal,
            address: deliveryAddress,
            paymentMethod: "COD",
            paymentStatus: "Pending",
            orderStatus: "Placed",
            add_At: new Date().toLocaleDateString(),
            createdAt: new Date(),
          },
          { session },
        );
        if (!order.acknowledged) {
          throw new Error("Order could not be placed.");
        }
        return order.insertedId;
      });

      return res.status(200).send({
        success: true,
        message: "Order placed successfully",
        orderId,
        subtotal,
        couponCode: appliedCouponCode,
        discountAmount,
        shippingCharge,
        grandTotal,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        orderStatus: "Placed",
      });
    }

    // ==========================================
    // ONLINE: CREATE RAZORPAY PAYMENT ORDER
    // ==========================================

    let PaymentCollection = db.collection("PaymentOrders");
    const checkoutFingerprint = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          items: orderItems,
          grandTotal,
          couponCode: appliedCouponCode,
          discountAmount,
          shippingCharge,
          address: deliveryAddress,
        }),
      )
      .digest("hex");
    const existingPayment = await PaymentCollection.findOne({
      userId,
      cartReservationId: cart.reservationId,
      checkoutFingerprint,
      status: { $in: ["Created", "Processing", "Captured"] },
    });
    if (existingPayment) {
      return res.status(200).send({
        success: true,
        message: "Payment order created successfully",
        key: process.env.RAZORPAY_KEY_ID,
        order: {
          id: existingPayment.razorpayOrderId,
          amount: existingPayment.amount,
          currency: existingPayment.currency,
        },
        subtotal: existingPayment.subtotal,
        discountAmount: existingPayment.discountAmount,
        shippingCharge: existingPayment.shippingCharge,
        grandTotal: existingPayment.grandTotal,
      });
    }

    let razorpayOrder;
    try {
      razorpayOrder = await razorpay.orders.create({
        amount: Math.round(grandTotal * 100), // Amount in paise
        currency: "INR",
        receipt: "receipt_" + Date.now(),
      });
    } catch (error) {
      console.error("Razorpay order creation failed:", {
        statusCode: error.statusCode,
        code: error.error?.code,
        description: error.error?.description,
      });

      return res.status(502).send({
        success: false,
        message:
          "Razorpay could not create the payment order. Check your API keys and Razorpay account settings.",
      });
    }

    const expectedAmount = Math.round(grandTotal * 100);
    if (
      Number(razorpayOrder.amount) !== expectedAmount ||
      String(razorpayOrder.currency).toUpperCase() !== "INR"
    ) {
      return res.status(502).send({
        success: false,
        message: "Razorpay returned unexpected payment order details.",
      });
    }

    const currentCart = await CartCollection.findOne({ userId });
    if (
      !currentCart ||
      currentCart.reservationId !== cart.reservationId ||
      currentCart.reservationExpiresAt <= new Date()
    ) {
      return res.status(409).send({
        success: false,
        message: "Cart changed. Please refresh and try again.",
      });
    }

    // Save order information temporarily.
    // The final Orders document is created after verification.
    await PaymentCollection.insertOne({
      userId,
      razorpayOrderId: razorpayOrder.id,
      cartReservationId: cart.reservationId,
      checkoutFingerprint,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      items: orderItems,
      subtotal,
      couponCode: appliedCouponCode,
      discountAmount,
      shippingCharge,
      grandTotal,
      address: deliveryAddress,
      paymentMethod: "Razorpay",
      status: "Created",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });

    return res.status(200).send({
      success: true,
      message: "Payment order created successfully",
      key: process.env.RAZORPAY_KEY_ID,
      order: razorpayOrder,
      subtotal,
      discountAmount,
      shippingCharge,
      grandTotal,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Place order failed:", error.message);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

// ==========================================
// VERIFY PAYMENT AND CREATE FINAL ORDER
// ==========================================

let VerifyRazorpayPayment = async (req, res) => {
  try {
    let db = await MongodbData();

    let PaymentCollection = db.collection("PaymentOrders");
    let CartCollection = db.collection("Cart");

    let userId = req.user._id;

    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
      req.body;

    if (
      typeof razorpay_order_id !== "string" ||
      typeof razorpay_payment_id !== "string" ||
      typeof razorpay_signature !== "string"
    ) {
      return res.status(400).send({
        success: false,
        message: "Payment details are required",
      });
    }

    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).send({
        success: false,
        message: "Online payment is not configured",
      });
    }

    let paymentRecord = await PaymentCollection.findOne({
      userId,
      razorpayOrderId: razorpay_order_id,
    });

    if (!paymentRecord) {
      return res.status(404).send({
        success: false,
        message: "Payment order not found",
      });
    }
    // Prevent creating the same order again on retry
    if (paymentRecord.status === "Paid") {
      return res.status(200).send({
        success: true,
        message: "Payment already verified",
        orderId: paymentRecord.orderId,
      });
    }

    if (
      paymentRecord.expiresAt instanceof Date &&
      paymentRecord.expiresAt <= new Date()
    ) {
      await PaymentCollection.updateOne(
        { _id: paymentRecord._id, status: paymentRecord.status },
        { $set: { status: "Expired", expiredAt: new Date() } },
      );
      return res.status(409).send({
        success: false,
        message: "Payment intent has expired.",
      });
    }

    if (
      !["Created", "Processing", "Captured", "Failed"].includes(paymentRecord.status) ||
      (paymentRecord.status === "Processing" &&
        paymentRecord.paymentId !== razorpay_payment_id)
    ) {
      return res.status(409).send({
        success: false,
        message: "Payment is already being processed",
      });
    }

    // Verify Razorpay signature
    if (
      !verifyHmacSha256(
        `${razorpay_order_id}|${razorpay_payment_id}`,
        razorpay_signature,
        process.env.RAZORPAY_KEY_SECRET,
      )
    ) {
      return res.status(400).send({
        success: false,
        message: "Invalid payment signature",
      });
    }

    const reservationCart = await CartCollection.findOne({
      userId,
      reservationId: paymentRecord.cartReservationId,
      reservationExpiresAt: { $gt: new Date() },
    });
    if (!reservationCart) {
      await ExpireCartReservations({ userId });
      await PaymentCollection.updateOne(
        {
          _id: paymentRecord._id,
          status: { $in: ["Created", "Processing", "Captured"] },
        },
        { $set: { status: "Expired", expiredAt: new Date() } },
      );
      return res.status(409).send({
        success: false,
        message: "The cart reservation expired. Please create a new order.",
      });
    }

    await ExpireCartReservations({ userId });
    const claim = await WithTransaction(async (transactionDb, session) => {
      const currentPayment = await transactionDb
        .collection("PaymentOrders")
        .findOne({ _id: paymentRecord._id }, { session });
      if (currentPayment?.status === "Paid") {
        return { status: "Paid", orderId: currentPayment.orderId };
      }
      if (
        !currentPayment ||
        !["Created", "Processing", "Captured", "Failed"].includes(currentPayment.status) ||
        (currentPayment.status === "Processing" &&
          currentPayment.paymentId !== razorpay_payment_id)
      ) {
        return { status: "Conflict" };
      }

      const cart = await transactionDb.collection("Cart").findOne(
        {
          userId,
          reservationId: currentPayment.cartReservationId,
          items: { $ne: [] },
          reservationExpiresAt: { $gt: new Date() },
        },
        { session },
      );
      if (!cart) {
        if (["Created", "Captured", "Failed"].includes(currentPayment.status)) {
          await transactionDb.collection("PaymentOrders").updateOne(
            { _id: currentPayment._id, status: currentPayment.status },
            { $set: { status: "Expired", expiredAt: new Date() } },
            { session },
          );
        }
        return { status: "Expired" };
      }

      const now = new Date();
      const extendedCart = await transactionDb.collection("Cart").updateOne(
        {
          _id: cart._id,
          reservationId: currentPayment.cartReservationId,
          reservationExpiresAt: cart.reservationExpiresAt,
        },
        {
          $set: {
            reservationExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
            updated_At: now,
          },
        },
        { session },
      );
      if (extendedCart.matchedCount !== 1) {
        return { status: "Conflict" };
      }

      if (["Created", "Captured"].includes(currentPayment.status)) {
        const claimed = await transactionDb.collection("PaymentOrders").updateOne(
          { _id: currentPayment._id, status: currentPayment.status },
          {
            $set: {
              status: "Processing",
              paymentId: razorpay_payment_id,
              processingAt: now,
            },
          },
          { session },
        );
        if (claimed.modifiedCount !== 1) {
          return { status: "Conflict" };
        }
      }

      return { status: "Processing" };
    });

    if (claim.status === "Paid") {
      return res.status(200).send({
        success: true,
        message: "Payment already verified",
        orderId: claim.orderId,
      });
    }
    if (claim.status === "Expired") {
      return res.status(409).send({
        success: false,
        message: "The cart reservation expired. Please create a new order.",
      });
    }
    if (claim.status !== "Processing") {
      return res.status(409).send({
        success: false,
        message: "Payment is already being processed",
      });
    }

    // Verify actual payment status with Razorpay
    let payment = await razorpay.payments.fetch(razorpay_payment_id);

    if (
      payment.order_id !== razorpay_order_id ||
      payment.amount !== paymentRecord.amount ||
      payment.currency !== paymentRecord.currency
    ) {
      await PaymentCollection.updateOne(
        {
          _id: paymentRecord._id,
          status: "Processing",
          paymentId: razorpay_payment_id,
        },
        {
          $set: {
            status:
              paymentRecord.status === "Captured" ? "Captured" : "Created",
          },
          $unset: { paymentId: "", processingAt: "" },
        },
      );
      return res.status(400).send({
        success: false,
        message: "Payment details do not match the order",
      });
    }

    if (payment.status === "authorized") {
      payment = await razorpay.payments.capture(
        razorpay_payment_id,
        paymentRecord.amount,
        paymentRecord.currency,
      );
    }

    if (payment.status !== "captured") {
      await PaymentCollection.updateOne(
        {
          _id: paymentRecord._id,
          status: "Processing",
          paymentId: razorpay_payment_id,
        },
        {
          $set: {
            status:
              paymentRecord.status === "Captured" ? "Captured" : "Created",
          },
          $unset: { paymentId: "", processingAt: "" },
        },
      );
      return res.status(400).send({
        success: false,
        message: "Payment has not been captured",
      });
    }

    const orderId = await WithTransaction(async (transactionDb, session) => {
      const currentPayment = await PaymentCollection.findOne(
        { _id: paymentRecord._id },
        { session },
      );
      if (currentPayment?.status === "Paid") {
        return currentPayment.orderId;
      }
      if (
        currentPayment?.status !== "Processing" ||
        currentPayment.paymentId !== razorpay_payment_id
      ) {
        const error = new Error("Payment state changed. Please retry.");
        error.statusCode = 409;
        throw error;
      }

      const currentCart = await CartCollection.findOne(
        {
          userId,
          reservationId: currentPayment.cartReservationId,
          items: { $ne: [] },
          reservationExpiresAt: { $gt: new Date() },
        },
        { session },
      );
      if (!currentCart) {
        const error = new Error(
          "Cart reservation expired before order completion.",
        );
        error.statusCode = 409;
        throw error;
      }

      const clearedCart = await CartCollection.updateOne(
        {
          _id: currentCart._id,
          reservationId: currentPayment.cartReservationId,
          items: currentCart.items,
        },
        {
          $set: {
            items: [],
            reservationExpiresAt: null,
            reservationId: null,
            updated_At: new Date(),
          },
        },
        { session },
      );
      if (clearedCart.matchedCount !== 1) {
        const error = new Error("Cart changed. Please retry order verification.");
        error.statusCode = 409;
        throw error;
      }

      const order = await transactionDb.collection("Orders").insertOne(
        {
          userId,
          items: currentPayment.items,
          subtotal: currentPayment.subtotal,
          couponCode: currentPayment.couponCode || null,
          discountAmount: currentPayment.discountAmount || 0,
          shippingCharge: currentPayment.shippingCharge,
          grandTotal: currentPayment.grandTotal,
          address: currentPayment.address,
          paymentMethod: "Razorpay",
          paymentStatus: "Paid",
          paymentId: razorpay_payment_id,
          razorpayOrderId: razorpay_order_id,
          orderStatus: "Placed",
          add_At: new Date().toLocaleDateString(),
          createdAt: new Date(),
        },
        { session },
      );
      if (!order.acknowledged) {
        throw new Error("Order could not be created.");
      }

      const markedPaid = await PaymentCollection.updateOne(
        {
          _id: currentPayment._id,
          status: "Processing",
          paymentId: razorpay_payment_id,
        },
        {
          $set: {
            status: "Paid",
            orderId: order.insertedId,
            verifiedAt: new Date(),
          },
        },
        { session },
      );
      if (markedPaid.modifiedCount !== 1) {
        const error = new Error("Payment state changed. Please retry.");
        error.statusCode = 409;
        throw error;
      }

      return order.insertedId;
    });

    return res.status(200).send({
      success: true,
      message: "Payment successful and order placed",
      orderId,
      subtotal: paymentRecord.subtotal,
      discountAmount: paymentRecord.discountAmount || 0,
      shippingCharge: paymentRecord.shippingCharge,
      grandTotal: paymentRecord.grandTotal,
      paymentMethod: "Razorpay",
      paymentStatus: "Paid",
      orderStatus: "Placed",
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).send({
        success: false,
        message: error.message,
      });
    }
    console.error("Verify payment failed:", error.message);

    return res.status(500).send({
      success: false,
      message: "Payment verification failed. Please check your order status.",
    });
  }
};

let RazorpayWebhook = async (req, res) => {
  try {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).send({
        success: false,
        message: "Razorpay webhook is not configured.",
      });
    }

    const signature =
      req.headers["x-razorpay-signature"] || req.headers["X-Razorpay-Signature"];
    const rawBody =
      Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === "string"
          ? Buffer.from(req.body)
          : null;
    if (!rawBody || !verifyHmacSha256(rawBody.toString("utf8"), signature, secret)) {
      return res.status(400).send({
        success: false,
        message: "Invalid Razorpay webhook signature.",
      });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).send({
        success: false,
        message: "Malformed Razorpay webhook payload.",
      });
    }

    const eventId = event?.payload?.payment?.entity?.id
      ? `${event.event}_${event.payload.payment.entity.id}`
      : event?.payload?.order?.entity?.id
        ? `${event.event}_${event.payload.order.entity.id}`
        : null;
    if (!eventId || !event?.event) {
      return res.status(400).send({
        success: false,
        message: "Invalid Razorpay webhook event.",
      });
    }

    const db = await MongodbData();
    const eventCollection = db.collection("RazorpayWebhookEvents");
    const existingEvent = await eventCollection.findOne({ eventId });
    if (existingEvent) {
      return res.status(200).send({
        success: true,
        message: "Webhook event already processed.",
        replay: true,
      });
    }

    let eventEntity =
      event.payload?.payment?.entity ||
      event.payload?.order?.entity ||
      null;
    if (!eventEntity) {
      return res.status(400).send({
        success: false,
        message: "Razorpay webhook entity is missing.",
      });
    }

    const paymentCollection = db.collection("PaymentOrders");
    const razorpayOrderId =
      eventEntity.order_id ||
      event.payload?.order?.entity?.id ||
      null;
    const paymentId =
      event.payload?.payment?.entity?.id || eventEntity.payment_id || null;
    const paymentRecord = razorpayOrderId
      ? await paymentCollection.findOne({ razorpayOrderId })
      : paymentId
        ? await paymentCollection.findOne({ paymentId })
        : null;
    if (!paymentRecord) {
      await eventCollection.insertOne({
        eventId,
        event: event.event,
        processedAt: new Date(),
        result: "unknown_payment_record",
      });
      return res.status(200).send({
        success: true,
        message: "Webhook received but no matching internal payment record.",
      });
    }

    const isRefundEvent = String(event.event).startsWith("refund.");
    if (
      !isRefundEvent &&
      eventEntity.amount !== undefined &&
      Number(eventEntity.amount) !== Number(paymentRecord.amount)
    ) {
      await eventCollection.insertOne({
        eventId,
        event: event.event,
        processedAt: new Date(),
        result: "amount_mismatch",
      });
      return res.status(400).send({
        success: false,
        message: "Webhook amount does not match the internal payment.",
      });
    }
    if (
      !isRefundEvent &&
      eventEntity.currency &&
      String(eventEntity.currency).toUpperCase() !==
        String(paymentRecord.currency).toUpperCase()
    ) {
      await eventCollection.insertOne({
        eventId,
        event: event.event,
        processedAt: new Date(),
        result: "currency_mismatch",
      });
      return res.status(400).send({
        success: false,
        message: "Webhook currency does not match the internal payment.",
      });
    }

    await WithTransaction(async (transactionDb, session) => {
      const eventInsert = await transactionDb
        .collection("RazorpayWebhookEvents")
        .insertOne(
          {
            eventId,
            event: event.event,
            processedAt: new Date(),
            result: "processed",
          },
          { session },
        );
      if (!eventInsert.acknowledged) {
        throw new Error("Webhook event could not be recorded.");
      }

      const current = await transactionDb
        .collection("PaymentOrders")
        .findOne({ _id: paymentRecord._id }, { session });
      if (!current) {
        throw new Error("Internal payment record disappeared.");
      }

      if (event.event === "payment.failed") {
        if (!["Paid", "Captured"].includes(current.status)) {
          if (
            current.paymentId &&
            paymentId &&
            String(current.paymentId) !== String(paymentId)
          ) {
            return;
          }
          if (
            current.status !== "Failed" &&
            current.cartReservationId
          ) {
            const cart = await transactionDb.collection("Cart").findOne(
              {
                userId: current.userId,
                reservationId: current.cartReservationId,
                items: { $ne: [] },
              },
              { session },
            );
            if (cart) {
              const cleared = await transactionDb.collection("Cart").updateOne(
                {
                  _id: cart._id,
                  userId: current.userId,
                  reservationId: current.cartReservationId,
                  items: cart.items,
                  failedPaymentReleased: { $ne: true },
                },
                {
                  $set: {
                    items: [],
                    reservationExpiresAt: null,
                    reservationId: null,
                    updated_At: new Date(),
                    failedPaymentReleased: true,
                    failedPaymentReleasedAt: new Date(),
                  },
                },
                { session },
              );
              if (cleared.matchedCount === 1) {
                for (const item of cart.items || []) {
                  const quantity = Number(item.quantity);
                  const productId =
                    item.productId instanceof ObjectId
                      ? item.productId
                      : ObjectId.isValid(String(item.productId))
                        ? new ObjectId(String(item.productId))
                        : null;
                  if (
                    !Number.isInteger(quantity) ||
                    quantity <= 0 ||
                    !productId
                  ) {
                    throw new Error("Failed payment contains invalid reserved items.");
                  }
                  await transactionDb.collection("Products").updateOne(
                    { _id: productId },
                    { $inc: { qty: quantity } },
                    { session },
                  );
                }
              }
            }
          }
          await transactionDb.collection("PaymentOrders").updateOne(
            { _id: current._id, status: current.status },
            {
              $set: {
                status: "Failed",
                failedPaymentId: paymentId || null,
                failedAt: new Date(),
                failureReason:
                  eventEntity.error_description ||
                  eventEntity.description ||
                  "Razorpay payment failed",
              },
            },
            { session },
          );
        }
      } else if (
        event.event === "refund.processed" ||
        event.event === "refund.failed" ||
        event.event === "refund.pending"
      ) {
        const refundStatus =
          event.event === "refund.processed"
            ? "Processed"
            : event.event === "refund.failed"
              ? "Failed"
              : "Pending";
        await transactionDb.collection("PaymentOrders").updateOne(
          { _id: current._id },
          {
            $set: {
              refundStatus,
              refundId: eventEntity.id || null,
              refundUpdatedAt: new Date(),
            },
          },
          { session },
        );
        if (current.orderId) {
          await transactionDb.collection("Orders").updateOne(
            {
              _id: current.orderId,
              "refundHistory.refundId": eventEntity.id,
            },
            {
              $set: {
                "refundHistory.$.status": refundStatus,
                "refundHistory.$.updatedAt": new Date(),
                refundStatus,
              },
            },
            { session },
          );
        }
      } else if (
        event.event === "payment.captured" ||
        event.event === "order.paid"
      ) {
        const canCaptureFromFailed =
          current.status === "Failed" &&
          Boolean(paymentId);
        if (
          ["Created", "Processing", "Captured"].includes(current.status) ||
          canCaptureFromFailed
        ) {
          await transactionDb.collection("PaymentOrders").updateOne(
            { _id: current._id, status: current.status },
            {
              $set: {
                status: "Captured",
                paymentId: paymentId || current.paymentId,
                capturedAt: new Date(),
                webhookEventId: eventId,
              },
            },
            { session },
          );
        }
      }
    }).catch(async (error) => {
      if (error?.code !== 11000) {
        throw error;
      }
    });

    return res.status(200).send({
      success: true,
      message: "Webhook processed.",
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(200).send({
        success: true,
        message: "Webhook event already processed.",
        replay: true,
      });
    }
    console.error("Razorpay webhook failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to process Razorpay webhook.",
    });
  }
};

let UserOrders = async (req, res) => {
  try {
    let db = await MongodbData();
    let orderCollection = db.collection("Orders");
    let userId = req.user._id;

    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let orders = await orderCollection.find({ userId }).toArray();

    if (!orders || orders.length === 0) {
      return res.status(404).send({
        success: false,
        message: "No orders found for this user",
      });
    }
    return res.status(200).send({
      success: true,
      message: "Orders retrieved successfully",
      orders: orders,
    });
  } catch (error) {
    console.log("User Orders Error:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let UserOrderDetail = async (req, res) => {
  try {
    const db = await MongodbData();
    const orderCollection = db.collection("Orders");
    let userId = req.user._id;
    const { orderId } = req.params;

    if (!ObjectId.isValid(orderId) || !ObjectId.isValid(String(userId))) {
      return res.status(400).send({
        success: false,
        message: "Invalid order or user id.",
      });
    }
    userId = new ObjectId(String(userId));

    const order = await orderCollection.findOne({
      _id: new ObjectId(orderId),
      userId,
    });
    if (!order) {
      return res.status(404).send({
        success: false,
        message: "Order not found.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Order retrieved successfully",
      order,
    });
  } catch (error) {
    console.error("User order detail failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve the order.",
    });
  }
};

let AdminOrders = async (req, res) => {
  try {
    let db = await MongodbData();
    let orders = await db
      .collection("Orders")
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      message: "All orders retrieved successfully",
      orders,
    });
  } catch (error) {
    console.log("Admin Orders Error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve orders",
    });
  }
};

let SellerOrders = async (req, res) => {
  try {
    let db = await MongodbData();
    let productCollection = db.collection("Products");
    let orderCollection = db.collection("Orders");
    let sellerId = String(req.user._id);
    let sellerIdFilters = [{ sellerId }];

    if (ObjectId.isValid(sellerId)) {
      sellerIdFilters.push({ sellerId: new ObjectId(sellerId) });
    }

    let products = await productCollection
      .find({ $or: sellerIdFilters })
      .project({ _id: 1 })
      .toArray();
    let sellerProductIds = new Set(
      products.map((product) => product._id.toString())
    );
    let orderFilters = [{ "items.sellerId": sellerId }];

    if (products.length > 0) {
      orderFilters.push({
        "items.productId": { $in: products.map((product) => product._id) },
      });
    }

    let orders = await orderCollection
      .find({ $or: orderFilters })
      .sort({ createdAt: -1 })
      .toArray();

    let sellerOrders = orders
      .map((order) => {
        let items = (order.items || []).filter(
          (item) =>
            String(item.sellerId || "") === sellerId ||
            sellerProductIds.has(String(item.productId))
        );

        return {
          ...order,
          items,
          sellerSubtotal: items.reduce(
            (total, item) =>
              total +
              Number(
                item.total ??
                  Number(item.price || 0) * Number(item.quantity || 0)
              ),
            0
          ),
        };
      })
      .filter((order) => order.items.length > 0);

    return res.status(200).send({
      success: true,
      message: "Seller orders retrieved successfully",
      orders: sellerOrders,
    });
  } catch (error) {
    console.log("Seller Orders Error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve seller orders",
    });
  }
};

module.exports = {
  PlaceOrder,
  VerifyRazorpayPayment,
  RazorpayWebhook,
  verifyHmacSha256,
  UserOrders,
  UserOrderDetail,
  AdminOrders,
  SellerOrders,
};
