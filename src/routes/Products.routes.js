let express = require("express");
const { Productinsert, FetchProducts, SerchProducts, ProductDelet, UpdateProduct, CategoryByproduct, BrandByproduct, SingleProduct, FetchSellerProduct } = require("../controllers/Products.Controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
let router = express.Router()

// seller

router.post("/productsinsert", Authenticate, Authorize("seller"), Productinsert).get("/search", SerchProducts).get("/seller/productfetch",Authenticate,Authorize("seller"), FetchSellerProduct)

router.delete("/seller/deleteproduct/:productid", Authenticate, Authorize("seller"), ProductDelet).put("/updateproduct", Authenticate, Authorize("seller"), UpdateProduct)

router.post("/admin/productsinsert", Authenticate, Authorize("admin"), Productinsert).get("/productfetch",Authenticate, Authorize("admin"), FetchProducts).get("/admin/productfetch",Authenticate, Authorize("admin"), FetchProducts).delete("/admin/deleteproduct/:productid", Authenticate, Authorize("admin"), ProductDelet).put("/admin/updateproduct", Authenticate, Authorize("admin"),UpdateProduct)

router.get("/seller/fetchsellerproduct",Authenticate,Authorize("seller"),FetchSellerProduct)



// user + seller + guest

router.get("/user/productfetch",Authenticate,Authorize("user"),FetchProducts).get("/categorybyproduct/:categoryid", CategoryByproduct).get("/brandbyproduct/:brandid", BrandByproduct)

// guest
router.get("/guest/productfetch",FetchProducts).get("/productdetails/:id",SingleProduct)




router.get("/singleproduct/:id",Authenticate,Authorize("seller","user"),SingleProduct)
module.exports = router;