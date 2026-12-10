const getActiveCoupon = async (db, code) => {
  if (typeof code !== "string" || !code.trim()) {
    return null;
  }

  const coupon = await db.collection("discountCoupons").findOne({
    code: code.trim().toUpperCase(),
    active: true,
  });

  if (
    !coupon ||
    (coupon.expiresAt && new Date(coupon.expiresAt).getTime() <= Date.now())
  ) {
    return null;
  }

  return coupon;
};

const calculateCouponDiscount = (coupon, subtotal) => {
  if (subtotal < coupon.minimumOrderAmount) {
    return null;
  }

  let discount =
    coupon.discountType === "percentage"
      ? (subtotal * coupon.discountValue) / 100
      : coupon.discountValue;

  if (coupon.maximumDiscountAmount) {
    discount = Math.min(discount, coupon.maximumDiscountAmount);
  }

  return Math.round(Math.min(discount, subtotal) * 100) / 100;
};

module.exports = { getActiveCoupon, calculateCouponDiscount };
