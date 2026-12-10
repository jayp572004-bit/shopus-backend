const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  FetchAvailableDiscountCoupons,
  ValidateDiscountCoupon,
} = require("../controllers/discountCoupons.controllers");

const router = express.Router();

router.get("/", Authenticate, Authorize("user"), FetchAvailableDiscountCoupons);
router.post(
  "/validate",
  Authenticate,
  Authorize("user"),
  ValidateDiscountCoupon,
);

module.exports = router;
