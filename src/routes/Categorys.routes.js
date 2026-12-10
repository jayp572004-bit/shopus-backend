let express = require("express");
const { CategoryInsert, CategoryGet, Deletecategory, UpdateCategory } = require("../controllers/Categorys.Controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");

let router = express.Router()

router.get("/Categorysget", CategoryGet)


// admin routes
router.get("/admin/Categorys",Authenticate,Authorize("admin"), CategoryGet).delete("/admin/deletecategory/:categoryid", Authenticate, Authorize("admin"), Deletecategory).post("/admin/categoryinsert", Authenticate, Authorize("admin"),CategoryInsert)
.put("/admin/updatecategory",Authenticate,Authorize("admin"),UpdateCategory)





module.exports = router;