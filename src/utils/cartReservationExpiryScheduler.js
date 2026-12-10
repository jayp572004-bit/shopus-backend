const { MongodbData } = require("../config/mongodb");
const { ExpireCartReservations } = require("../controllers/addtocart.controllers");

const EXPIRY_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const MAX_CARTS_PER_RUN = 100;

let timer;
let isRunning = false;

const expireReservedCarts = async () => {
  if (isRunning) {
    return;
  }

  isRunning = true;
  try {
    const db = await MongodbData();
    const expiredCarts = await db
      .collection("Cart")
      .find({
        reservationExpiresAt: { $lte: new Date() },
        items: { $ne: [] },
      })
      .project({ _id: 1 })
      .sort({ reservationExpiresAt: 1 })
      .limit(MAX_CARTS_PER_RUN)
      .toArray();

    for (const cart of expiredCarts) {
      try {
        await ExpireCartReservations({ cartId: cart._id });
      } catch (error) {
        console.error("Cart reservation expiry failed:", error.message);
      }
    }
  } catch (error) {
    console.error("Cart reservation scan failed:", error.message);
  } finally {
    isRunning = false;
  }
};

const startCartReservationExpiryScheduler = () => {
  if (timer) {
    return timer;
  }

  timer = setInterval(expireReservedCarts, EXPIRY_CHECK_INTERVAL_MS);
  timer.unref();
  expireReservedCarts();
  return timer;
};

const stopCartReservationExpiryScheduler = () => {
  if (!timer) {
    return;
  }
  clearInterval(timer);
  timer = null;
  isRunning = false;
};

module.exports = {
  startCartReservationExpiryScheduler,
  stopCartReservationExpiryScheduler,
  expireReservedCarts,
};
