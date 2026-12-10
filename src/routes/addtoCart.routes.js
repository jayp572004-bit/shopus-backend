let express = require("express");

const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");

const {
  Addtocart,
  GetCart,
  DeletCart,
  UpdateCarts,
} = require("../controllers/addtocart.controllers");

let router = express.Router();

router.post("/addtocart", Authenticate, Authorize("user"), Addtocart);

router.get("/getcart", Authenticate, Authorize("user"), GetCart);

router.put("/updatecarts", Authenticate, Authorize("user"), UpdateCarts);

router.delete("/delete/:productId", Authenticate, Authorize("user"), DeletCart);

module.exports = router;
