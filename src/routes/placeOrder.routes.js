let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
    PlaceOrder,
    UserOrders,
    UserOrderDetail,
    SellerOrders,
    VerifyRazorpayPayment,
} = require("../controllers/placeOrder.controllers");
let router = express.Router();

router.post("/placeorder", Authenticate, Authorize("user"), PlaceOrder);
router.get("/userorders", Authenticate, Authorize("user"), UserOrders);
router.get("/userorders/:orderId", Authenticate, Authorize("user"), UserOrderDetail);
router.get("/sellerorders", Authenticate, Authorize("seller"), SellerOrders);


router.post(
    "/verify-payment",
    Authenticate,
    Authorize("user"),
    VerifyRazorpayPayment
);

module.exports = router;
