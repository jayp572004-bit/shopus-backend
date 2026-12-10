let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
    Fetchprofile,
    FetchUser,
    FetcSingleUserProfile,
    UpdateUserStatus,
    UpdateOrderStatus,
    CollectCODPayment,
    RefundRazorpayOrder,
    GetCustomerSalesReport,
    GetMonthlyCustomerSalesReport,
} = require("../controllers/Admin.controllers");
const {
    CreateAdminTicket,
    FetchAllSupportTickets,
} = require("../controllers/supportTickets.controllers");
const {
    CreateDiscountCoupon,
    UpdateDiscountCoupon,
    FetchAdminDiscountCoupons,
    DeleteDiscountCoupon,
} = require("../controllers/discountCoupons.controllers");
const { FetchContactQueries } = require("../controllers/contactQueries.controllers");
const { AdminOrders } = require("../controllers/placeOrder.controllers");
const { AdminWishlistGet } = require("../controllers/wishlist.controllers");
const {
    FetchAllReviews,
    UpdateProductReview,
    DeleteProductReview,
} = require("../controllers/reviews.controllers");
const {
    GetEmailCampaignRecipients,
    SendEmailCampaign,
} = require("../controllers/emailCampaigns.controllers");

let router = express.Router();

router.get("/profile", Authenticate,Authorize("admin"),Fetchprofile).get("/users",Authenticate,Authorize("admin"),FetchUser).get("/fetchprofile/:id",Authenticate,Authorize("admin"),FetcSingleUserProfile);
router.patch("/users/:id/status", Authenticate, Authorize("admin"), UpdateUserStatus);
router.get("/support-tickets", Authenticate, Authorize("admin"), FetchAllSupportTickets);
router.post("/support-tickets", Authenticate, Authorize("admin"), CreateAdminTicket);
router.get("/discount-coupons", Authenticate, Authorize("admin"), FetchAdminDiscountCoupons);
router.post("/discount-coupons", Authenticate, Authorize("admin"), CreateDiscountCoupon);
router.put("/discount-coupons/:id", Authenticate, Authorize("admin"), UpdateDiscountCoupon);
router.delete("/discount-coupons/:id", Authenticate, Authorize("admin"), DeleteDiscountCoupon);
router.get("/contact-queries", Authenticate, Authorize("admin"), FetchContactQueries);
router.get("/orders", Authenticate, Authorize("admin"), AdminOrders);
router.patch("/orders/:id/status", Authenticate, Authorize("admin"), UpdateOrderStatus);
router.patch("/orders/:id/collect-cod", Authenticate, Authorize("admin"), CollectCODPayment);
router.post("/orders/:id/refund", Authenticate, Authorize("admin"), RefundRazorpayOrder);
router.get("/customer-sales-report", Authenticate, Authorize("admin"), GetCustomerSalesReport);
router.get("/monthly-customer-sales-report", Authenticate, Authorize("admin"), GetMonthlyCustomerSalesReport);
router.get("/wishlist", Authenticate, Authorize("admin"), AdminWishlistGet);
router.get("/reviews", Authenticate, Authorize("admin"), FetchAllReviews);
router.patch("/reviews/:reviewId", Authenticate, Authorize("admin"), UpdateProductReview);
router.delete("/reviews/:reviewId", Authenticate, Authorize("admin"), DeleteProductReview);
router.get("/email-campaign/recipients", Authenticate, Authorize("admin"), GetEmailCampaignRecipients);
router.post("/email-campaign/send", Authenticate, Authorize("admin"), SendEmailCampaign);



module.exports = router;