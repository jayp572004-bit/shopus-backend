let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const { Fetchprofileseller } = require("../controllers/seller.controllers");
let router = express.Router();

router.get("/profile", Authenticate,Authorize("seller"), Fetchprofileseller);


module.exports = router;