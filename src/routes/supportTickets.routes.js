const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  CreateUserTicket,
  FetchUserTickets,
} = require("../controllers/supportTickets.controllers");

const router = express.Router();

router
  .route("/")
  .post(Authenticate, Authorize("user"), CreateUserTicket);
router.get("/mine", Authenticate, Authorize("user"), FetchUserTickets);

module.exports = router;
