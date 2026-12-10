let express = require("express");
let app = express();
const cors = require("cors");
const authRoutes = require("./routes/auth.Routes");
const usersRoutes = require("./routes/user.routes");
const categoriesRoutes = require("./routes/Categorys.routes");
const brandsRoutes = require("./routes/Brands.routes");
const productsRoutes = require("./routes/Products.routes");
const sellerRoutes = require("./routes/seller.Routes");
const adminRoutes = require("./routes/admin.routes");
const cartRoutes = require("./routes/addtoCart.routes");
const wishlistRoutes = require("./routes/wishlist.routes");
const orderRoutes = require("./routes/placeOrder.routes");
const supportTicketRoutes = require("./routes/supportTickets.routes");
const discountCouponRoutes = require("./routes/discountCoupons.routes");
const contactRoutes = require("./routes/contact.routes");
const reviewRoutes = require("./routes/reviews.routes");
const chatbotRoutes = require("./routes/chatbot.routes");
const { RazorpayWebhook } = require("./controllers/placeOrder.controllers");
const { MongodbClient } = require("./config/mongodb");

const rateLimitBuckets = new Map();
const createRateLimit = (limit, windowMs) => (req, res, next) => {
  if (process.env.NODE_ENV !== "production") {
    return next();
  }
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return next();
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
    return res.status(429).send({
      success: false,
      message: "Too many requests. Please try again later.",
    });
  }
  return next();
};

const configuredOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins =
  configuredOrigins.length > 0
    ? configuredOrigins
    : process.env.NODE_ENV === "production"
      ? []
      : ["http://localhost:3000", "http://localhost:3001"];
const corsOriginPolicy = (origin, callback) => {
  if (!origin) {
    callback(null, true);
    return;
  }
  if (allowedOrigins.includes(origin)) {
    callback(null, true);
    return;
  }
  callback(null, false);
};

app.disable("x-powered-by");
app.post(
  "/api/payments/razorpay/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
  RazorpayWebhook,
);
app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("X-XSS-Protection", "0");
  if (process.env.NODE_ENV === "production") {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
  next();
});
app.use(
  cors({
    origin: corsOriginPolicy,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

app.get("/", (req, res) =>
  res.status(200).send({ success: true, message: "ShopUs API is running." }),
);
app.get("/health", (req, res) =>
  res.status(200).send({ success: true, status: "ok" }),
);
app.get("/health/ready", async (req, res) => {
  try {
    const client = await MongodbClient();
    await client.db("Ecommerce").admin().ping();
    return res.status(200).send({
      success: true,
      status: "ready",
    });
  } catch (error) {
    console.error("Readiness MongoDB check failed:", error.message);
    return res.status(503).send({
      success: false,
      status: "not_ready",
    });
  }
});

app.use("/api/auth", createRateLimit(30, 15 * 60 * 1000), authRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/seller", sellerRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/category", categoriesRoutes);
app.use("/api/brand", brandsRoutes);
app.use("/api/products", productsRoutes);
app.use("/api/user/cart", cartRoutes);
app.use("/api/user/wishlist", wishlistRoutes);
app.use("/api/user/order", orderRoutes);
app.use("/api/support-tickets", supportTicketRoutes);
app.use("/api/discount-coupons", discountCouponRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/chatbot", chatbotRoutes);

module.exports = app;