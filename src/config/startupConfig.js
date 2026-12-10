const isPlaceholder = (value) =>
  !value ||
  /(?:replace|placeholder|change[- ]?me|example|test-secret)/i.test(value);

const validateStartupConfig = () => {
  const missing = [];
  const unsafe = [];

  if (isPlaceholder(process.env.URL)) {
    missing.push("URL");
  }
  if (
    typeof process.env.JWT_SECRETKEY !== "string" ||
    process.env.JWT_SECRETKEY.length < 32 ||
    isPlaceholder(process.env.JWT_SECRETKEY)
  ) {
    missing.push("JWT_SECRETKEY");
  }

  if (process.env.NODE_ENV === "production") {
    if (
      typeof process.env.CORS_ORIGINS !== "string" ||
      process.env.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean).length === 0
    ) {
      missing.push("CORS_ORIGINS");
    }
    if (!process.env.RAZORPAY_KEY_ID) missing.push("RAZORPAY_KEY_ID");
    if (!process.env.RAZORPAY_KEY_SECRET) missing.push("RAZORPAY_KEY_SECRET");
    if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
      missing.push("RAZORPAY_WEBHOOK_SECRET");
    }
  }

  const razorpayEnabled =
    Boolean(process.env.RAZORPAY_KEY_ID) ||
    Boolean(process.env.RAZORPAY_KEY_SECRET) ||
    Boolean(process.env.RAZORPAY_WEBHOOK_SECRET);
  if (razorpayEnabled) {
    if (!process.env.RAZORPAY_KEY_ID) missing.push("RAZORPAY_KEY_ID");
    if (!process.env.RAZORPAY_KEY_SECRET) missing.push("RAZORPAY_KEY_SECRET");
  }

  if (missing.length > 0) {
    const error = new Error(
      `Missing or unsafe required startup configuration: ${missing.join(", ")}`,
    );
    error.configNames = missing;
    throw error;
  }

  return {
    missing,
    unsafe,
  };
};

module.exports = { validateStartupConfig };
