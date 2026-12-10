let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const { Fetchprofile, ChangePassword } = require("../controllers/users.controllers");
let router = express.Router();

router.get("/profile", Authenticate,Authorize("user"), Fetchprofile);
router.post("/changepassword", Authenticate, Authorize("user"), ChangePassword);


module.exports = router;