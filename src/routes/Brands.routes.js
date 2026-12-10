let express = require("express");
const { BrandInsert, Brandfetch, DeleteBrand, UpdateBrand } = require("../controllers/Brands.Controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
let router = express.Router()

router.get("/fetchbrand", Brandfetch);


// admin

router.delete("/admin/delete/:brandid", Authenticate, Authorize("admin"), DeleteBrand).post("/admin/brandinsert",Authenticate, Authorize("admin"), BrandInsert);
router.get("/admin/brandfetch", Authenticate, Authorize("admin"), Brandfetch).put("/admin/updatebrand",Authenticate,Authorize("admin"),UpdateBrand);



module.exports = router;