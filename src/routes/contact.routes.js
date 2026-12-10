const express = require("express");
const { SubmitContactQuery } = require("../controllers/contactQueries.controllers");

const router = express.Router();

router.post("/", SubmitContactQuery);

module.exports = router;
