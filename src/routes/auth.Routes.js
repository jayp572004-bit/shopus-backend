let express =require("express");
const { Signin, SignUp, ForgotPassword } = require("../controllers/auth.controllers");
const { Fetchprofile } = require("../controllers/users.controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
let router = express.Router()

router.post("/signup",SignUp)
router.post("/login",Signin)
router.get("/profile",Authenticate,Authorize("seller","user"),Fetchprofile)
router.post("/forgotpassword",ForgotPassword)

module.exports =router;