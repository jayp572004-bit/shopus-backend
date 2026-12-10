const express = require("express");
const { ChatbotMessage } = require("../controllers/chatbot.controllers");
const { OptionalAuthenticate } = require("../middlewares/Auth.middlewares");

const router = express.Router();

router.post("/message", OptionalAuthenticate, ChatbotMessage);

module.exports = router;
