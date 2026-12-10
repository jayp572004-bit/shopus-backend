const nodemailer = require("nodemailer");
const { MongodbData } = require("../config/mongodb");

const customerEmailFilter = {
  role: "user",
  email: {
    $type: "string",
    $regex: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
};

const getDeliveryFailureMessage = (error) => {
  if (error.code === "EAUTH" || [534, 535].includes(error.responseCode)) {
    return "Gmail rejected the SMTP credentials. Check GMAIL_USER and use a Google App Password in GMAIL_APP_PASSWORD, not your regular account password.";
  }

  if (["ECONNECTION", "ESOCKET", "ETIMEDOUT"].includes(error.code)) {
    return "Could not connect to Gmail. Check the server's internet connection and try again.";
  }

  return "Email delivery failed. Check the backend SMTP error and Gmail sending limits.";
};

const GetEmailCampaignRecipients = async (req, res) => {
  try {
    const db = await MongodbData();
    const recipientCount = await db
      .collection("users")
      .countDocuments(customerEmailFilter);

    return res.status(200).send({
      success: true,
      recipientCount,
      senderConfigured: Boolean(
        process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD,
      ),
    });
  } catch (error) {
    console.error("Failed to count email campaign recipients:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to load email campaign recipients.",
    });
  }
};

const SendEmailCampaign = async (req, res) => {
  const subject =
    typeof req.body?.subject === "string" ? req.body.subject.trim() : "";
  const message =
    typeof req.body?.message === "string" ? req.body.message.trim() : "";

  if (!subject || subject.length > 160 || !message || message.length > 10000) {
    return res.status(400).send({
      success: false,
      message: "Enter a subject (up to 160 characters) and message (up to 10,000 characters).",
    });
  }

  const sender = process.env.GMAIL_USER?.trim();
  const password = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!sender || !password) {
    return res.status(503).send({
      success: false,
      message: "Email delivery is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD on the server.",
    });
  }

  try {
    const db = await MongodbData();
    const recipients = await db
      .collection("users")
      .find(customerEmailFilter)
      .project({ email: 1 })
      .toArray();

    if (recipients.length === 0) {
      return res.status(400).send({
        success: false,
        message: "No registered customers with valid email addresses were found.",
      });
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user: sender, pass: password },
    });

    let sentCount = 0;
    for (const recipient of recipients) {
      try {
        await transporter.sendMail({
          from: `"ShopUs Admin" <${sender}>`,
          to: recipient.email,
          subject,
          text: message,
        });
        sentCount += 1;
      } catch (error) {
        console.error("Email campaign delivery failed:", {
          code: error.code,
          responseCode: error.responseCode,
        });
        return res.status(502).send({
          success: false,
          message: getDeliveryFailureMessage(error),
          sentCount,
          recipientCount: recipients.length,
        });
      }
    }

    return res.status(200).send({
      success: true,
      message: "Email sent to all registered customers.",
      sentCount,
      recipientCount: recipients.length,
    });
  } catch (error) {
    console.error("Failed to send email campaign:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to send the email campaign.",
    });
  }
};

module.exports = { GetEmailCampaignRecipients, SendEmailCampaign };
