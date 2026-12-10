const jwt = require("jsonwebtoken");
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

require("dotenv").config();
const JWT_SECRET = process.env.JWT_SECRETKEY;

const isJwtSecretConfigured = () =>
  typeof JWT_SECRET === "string" &&
  JWT_SECRET.length >= 32 &&
  !/^(?:change[- ]?me|secret|test-secret|jwt_secret)$/i.test(JWT_SECRET);

const verifyToken = (token) =>
  new Promise((resolve, reject) => {
    jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }, (error, payload) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(payload);
    });
  });

const loadAuthenticatedUser = async (token) => {
  if (!isJwtSecretConfigured()) {
    throw new Error("JWT_SECRETKEY is not configured.");
  }

  const payload = await verifyToken(token);
  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.exp !== "number" ||
    !ObjectId.isValid(String(payload._id))
  ) {
    return null;
  }

  const db = await MongodbData();
  const user = await db.collection("users").findOne(
    { _id: new ObjectId(String(payload._id)) },
    {
      projection: {
        _id: 1,
        username: 1,
        email: 1,
        profile: 1,
        phone: 1,
        role: 1,
        isActive: 1,
        credentialVersion: 1,
      },
    },
  );

  const tokenCredentialVersion =
    payload.credentialVersion === undefined
      ? 0
      : payload.credentialVersion;
  const accountCredentialVersion =
    typeof user?.credentialVersion === "number"
      ? user.credentialVersion
      : 0;

  if (
    !user ||
    user.isActive === false ||
    !["user", "seller", "admin"].includes(user.role) ||
    payload.role !== user.role ||
    typeof tokenCredentialVersion !== "number" ||
    tokenCredentialVersion !== accountCredentialVersion
  ) {
    return null;
  }

  return {
    _id: user._id.toString(),
    username: user.username,
    email: user.email,
    profile: user.profile,
    phone: user.phone,
    role: user.role,
  };
};

const readBearerToken = (req) => {
  const authorization = String(req.headers?.authorization || "").trim();
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  return match ? match[1] : null;
};

const Authenticate = async (req, res, next) => {
  const token = readBearerToken(req);
  if (!token) {
    return res.status(401).json({
      status: false,
      message: "Unauthorized access: a Bearer token is required.",
    });
  }

  try {
    const user = await loadAuthenticatedUser(token);
    if (!user) {
      return res.status(401).json({
        status: false,
        message: "Unauthorized access: the session is invalid or inactive.",
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError") {
      return res.status(401).json({
        status: false,
        message: "Unauthorized access: invalid or expired token.",
      });
    }

    console.error("Authentication lookup failed:", error.message);
    return res.status(503).json({
      status: false,
      message: "Authentication is temporarily unavailable.",
    });
  }
};

const OptionalAuthenticate = async (req, res, next) => {
  const authorization = req.headers.authorization;
  if (!authorization) {
    return next();
  }

  const token = readBearerToken(req);
  if (!token) {
    return res.status(401).json({
      status: false,
      message: "Unauthorized access: invalid authorization header.",
    });
  }

  try {
    const user = await loadAuthenticatedUser(token);
    if (!user) {
      return res.status(401).json({
        status: false,
        message: "Unauthorized access: the session is invalid or inactive.",
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError") {
      return res.status(401).json({
        status: false,
        message: "Unauthorized access: invalid or expired token.",
      });
    }

    console.error("Optional authentication lookup failed:", error.message);
    return res.status(503).json({
      status: false,
      message: "Authentication is temporarily unavailable.",
    });
  }
};

const Authorize = (...roles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: "Authentication is required." });
  }
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ message: "Access denied." });
  }
  return next();
};

module.exports = { Authenticate, Authorize, OptionalAuthenticate };
