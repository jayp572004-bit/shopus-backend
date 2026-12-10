const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const {
  getActiveCoupon,
  calculateCouponDiscount,
} = require("../utils/discountCoupons");

const normalizeCouponInput = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }

  const code =
    typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  const discountType = body.discountType;
  const discountValue = Number(body.discountValue);
  const minimumOrderAmount = Number(body.minimumOrderAmount || 0);
  const maximumDiscountAmount =
    body.maximumDiscountAmount === "" ||
    body.maximumDiscountAmount === null ||
    body.maximumDiscountAmount === undefined
      ? null
      : Number(body.maximumDiscountAmount);
  let expiresAt = null;

  if (body.expiresAt) {
    expiresAt = new Date(body.expiresAt);
  }

  if (
    !/^[A-Z0-9_-]{3,30}$/.test(code) ||
    !["percentage", "fixed"].includes(discountType) ||
    !Number.isFinite(discountValue) ||
    discountValue <= 0 ||
    (discountType === "percentage" && discountValue > 100) ||
    !Number.isFinite(minimumOrderAmount) ||
    minimumOrderAmount < 0 ||
    (maximumDiscountAmount !== null &&
      (!Number.isFinite(maximumDiscountAmount) ||
        maximumDiscountAmount <= 0)) ||
    (expiresAt &&
      (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())) ||
    (body.active !== undefined && typeof body.active !== "boolean")
  ) {
    return null;
  }

  return {
    code,
    discountType,
    discountValue,
    minimumOrderAmount,
    maximumDiscountAmount,
    expiresAt,
    active: body.active === undefined ? true : body.active,
  };
};

const CreateDiscountCoupon = async (req, res) => {
  const couponDetails = normalizeCouponInput(req.body);
  if (!couponDetails) {
    return res.status(400).send({
      success: false,
      message: "Provide valid coupon details.",
    });
  }

  try {
    const db = await MongodbData();
    const collection = db.collection("discountCoupons");
    const existingCoupon = await collection.findOne({
      code: couponDetails.code,
    });
    if (existingCoupon) {
      return res.status(409).send({
        success: false,
        message: "A coupon with this code already exists.",
      });
    }

    const coupon = {
      ...couponDetails,
      createdBy: {
        userId: String(req.user._id),
        name: req.user.username,
      },
      createdAt: new Date(),
    };
    const result = await collection.insertOne(coupon);

    return res.status(201).send({
      success: true,
      message: "Discount coupon created successfully.",
      coupon: { ...coupon, _id: result.insertedId },
    });
  } catch (error) {
    console.error("Failed to create discount coupon:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to create discount coupon.",
    });
  }
};

const UpdateDiscountCoupon = async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({
      success: false,
      message: "Invalid discount coupon ID.",
    });
  }

  const couponDetails = normalizeCouponInput(req.body);
  if (!couponDetails) {
    return res.status(400).send({
      success: false,
      message: "Provide valid coupon details.",
    });
  }

  try {
    const db = await MongodbData();
    const collection = db.collection("discountCoupons");
    const couponId = new ObjectId(id);
    const existingCoupon = await collection.findOne({
      code: couponDetails.code,
      _id: { $ne: couponId },
    });
    if (existingCoupon) {
      return res.status(409).send({
        success: false,
        message: "A coupon with this code already exists.",
      });
    }

    const result = await collection.updateOne(
      { _id: couponId },
      { $set: { ...couponDetails, updatedAt: new Date() } },
    );
    if (result.matchedCount !== 1) {
      return res.status(404).send({
        success: false,
        message: "Discount coupon not found.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Discount coupon updated successfully.",
    });
  } catch (error) {
    console.error("Failed to update discount coupon:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to update discount coupon.",
    });
  }
};

const FetchAdminDiscountCoupons = async (req, res) => {
  try {
    const db = await MongodbData();
    const coupons = await db
      .collection("discountCoupons")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      message: "Discount coupons fetched successfully.",
      coupons,
    });
  } catch (error) {
    console.error("Failed to fetch admin discount coupons:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch discount coupons.",
    });
  }
};

const DeleteDiscountCoupon = async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({
      success: false,
      message: "Invalid discount coupon ID.",
    });
  }

  try {
    const db = await MongodbData();
    const result = await db
      .collection("discountCoupons")
      .deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount !== 1) {
      return res.status(404).send({
        success: false,
        message: "Discount coupon not found.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Discount coupon removed successfully.",
    });
  } catch (error) {
    console.error("Failed to delete discount coupon:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to remove discount coupon.",
    });
  }
};

const FetchAvailableDiscountCoupons = async (req, res) => {
  try {
    const db = await MongodbData();
    const now = new Date();
    const coupons = await db
      .collection("discountCoupons")
      .find({
        active: true,
        $or: [
          { expiresAt: null },
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: now } },
        ],
      })
      .project({
        code: 1,
        discountType: 1,
        discountValue: 1,
        minimumOrderAmount: 1,
        maximumDiscountAmount: 1,
        expiresAt: 1,
      })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      message: "Available discount coupons fetched successfully.",
      coupons,
    });
  } catch (error) {
    console.error("Failed to fetch available discount coupons:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch available discount coupons.",
    });
  }
};

const ValidateDiscountCoupon = async (req, res) => {
  const code =
    typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!code) {
    return res.status(400).send({
      success: false,
      message: "Enter a coupon code.",
    });
  }

  try {
    const db = await MongodbData();
    const coupon = await getActiveCoupon(db, code);
    if (!coupon) {
      return res.status(400).send({
        success: false,
        message: "Coupon code is invalid or expired.",
      });
    }

    const userId = new ObjectId(String(req.user._id));
    const cart = await db.collection("Cart").findOne({ userId });
    const cartItems = (cart?.items || []).filter(
      (item) => item.cartStatus === 1,
    );
    if (cartItems.length === 0) {
      return res.status(400).send({
        success: false,
        message: "Your cart is empty.",
      });
    }

    let subtotal = 0;
    for (const item of cartItems) {
      if (!ObjectId.isValid(String(item.productId))) {
        return res.status(400).send({
          success: false,
          message: "A product in your cart is invalid.",
        });
      }

      const product = await db.collection("Products").findOne({
        _id: new ObjectId(String(item.productId)),
      });
      const quantity = Number(item.quantity);
      const price = Number(product?.price);
      if (
        !product ||
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        !Number.isFinite(price) ||
        price < 0
      ) {
        return res.status(400).send({
          success: false,
          message: "A product in your cart is no longer available.",
        });
      }
      subtotal += price * quantity;
    }

    const discountAmount = calculateCouponDiscount(coupon, subtotal);
    if (discountAmount === null) {
      return res.status(400).send({
        success: false,
        message: `This coupon requires a minimum order of ₹${coupon.minimumOrderAmount}.`,
      });
    }

    const shippingCharge = subtotal >= 5000 ? 0 : 40;
    return res.status(200).send({
      success: true,
      message: "Coupon applied successfully.",
      coupon: {
        code: coupon.code,
        discountType: coupon.discountType,
        discountValue: coupon.discountValue,
      },
      subtotal,
      discountAmount,
      shippingCharge,
      grandTotal: Math.max(0, subtotal + shippingCharge - discountAmount),
    });
  } catch (error) {
    console.error("Failed to validate discount coupon:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to validate discount coupon.",
    });
  }
};

module.exports = {
  CreateDiscountCoupon,
  UpdateDiscountCoupon,
  FetchAdminDiscountCoupons,
  DeleteDiscountCoupon,
  FetchAvailableDiscountCoupons,
  ValidateDiscountCoupon,
};
