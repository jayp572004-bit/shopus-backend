const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  FetchProductReviews,
  CreateProductReview,
  UpdateProductReview,
  DeleteProductReview,
} = require("../controllers/reviews.controllers");

const router = express.Router();

router.get("/product/:productId", FetchProductReviews);
router.post("/product/:productId", Authenticate, Authorize("user"), CreateProductReview);
router.patch("/:reviewId", Authenticate, Authorize("user"), UpdateProductReview);
router.delete("/:reviewId", Authenticate, Authorize("user"), DeleteProductReview);

module.exports = router;
