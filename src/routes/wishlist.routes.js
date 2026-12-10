let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const { AddWishlist, WishhlistGet, RemoveWhishlist, ClearWhishlist } = require("../controllers/wishlist.controllers");
let router = express.Router();

router.post("/addwishlist", Authenticate,Authorize("user"),AddWishlist );
router.get("/wishlistget", Authenticate,Authorize("user"),WishhlistGet );
router.delete("/wishlistDelete/:productId", Authenticate,Authorize("user"),RemoveWhishlist );
router.delete("/clearwishlist", Authenticate,Authorize("user"),ClearWhishlist );






module.exports = router;