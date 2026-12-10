const REPORT_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET_MINUTES = 5 * 60 + 30;

const getMonthKey = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}`;
};

const shiftMonth = (monthKey, amount) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    throw new Error("Month must use the YYYY-MM format.");
  }

  const [year, month] = monthKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${shifted.getUTCFullYear()}-${String(
    shifted.getUTCMonth() + 1,
  ).padStart(2, "0")}`;
};

const getMonthStart = (monthKey) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    throw new Error("Month must use the YYYY-MM format.");
  }

  const [year, month] = monthKey.split("-").map(Number);
  return new Date(
    Date.UTC(year, month - 1, 1) - IST_OFFSET_MINUTES * 60 * 1000,
  );
};

const formatMonthLabel = (monthKey) => {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
};

const buildMonthlyCustomerSalesReports = async (
  db,
  startMonth,
  endMonthExclusive,
) => {
  const startDate = getMonthStart(startMonth);
  const endDate = getMonthStart(endMonthExclusive);
  const orderTotal = {
    $convert: {
      input: "$grandTotal",
      to: "double",
      onError: 0,
      onNull: 0,
    },
  };
  const normalizedOrderStatus = {
    $toLower: { $ifNull: ["$orderStatus", ""] },
  };
  const normalizedPaymentStatus = {
    $toLower: { $ifNull: ["$paymentStatus", ""] },
  };
  const isCancelled = {
    $in: [normalizedOrderStatus, ["cancelled", "canceled"]],
  };
  const isPaidSale = {
    $and: [
      { $eq: [normalizedPaymentStatus, "paid"] },
      { $not: [isCancelled] },
    ],
  };

  const monthlyRows = await db
    .collection("Orders")
    .aggregate([
      {
        $set: {
          reportDate: {
            $convert: {
              input: { $ifNull: ["$createdAt", "$add_At"] },
              to: "date",
              onError: null,
              onNull: null,
            },
          },
        },
      },
      {
        $match: {
          userId: { $exists: true, $ne: null },
          reportDate: { $gte: startDate, $lt: endDate },
        },
      },
      {
        $set: {
          reportMonth: {
            $dateToString: {
              format: "%Y-%m",
              date: "$reportDate",
              timezone: REPORT_TIME_ZONE,
            },
          },
          reportOrderTotal: orderTotal,
          isCancelled,
          isPaidSale,
        },
      },
      {
        $group: {
          _id: {
            month: "$reportMonth",
            customerId: { $toString: "$userId" },
          },
          orderCount: { $sum: 1 },
          totalOrderValue: { $sum: "$reportOrderTotal" },
          paidOrderCount: {
            $sum: { $cond: ["$isPaidSale", 1, 0] },
          },
          paidRevenue: {
            $sum: { $cond: ["$isPaidSale", "$reportOrderTotal", 0] },
          },
          cancelledOrderCount: {
            $sum: { $cond: ["$isCancelled", 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: "$_id.month",
          customerCount: { $sum: 1 },
          orderCount: { $sum: "$orderCount" },
          totalOrderValue: { $sum: "$totalOrderValue" },
          paidOrderCount: { $sum: "$paidOrderCount" },
          paidRevenue: { $sum: "$paidRevenue" },
          cancelledOrderCount: { $sum: "$cancelledOrderCount" },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  const reportByMonth = new Map(
    monthlyRows.map((row) => [
      row._id,
      {
        customerCount: Number(row.customerCount) || 0,
        orderCount: Number(row.orderCount) || 0,
        totalOrderValue: Number(row.totalOrderValue) || 0,
        paidOrderCount: Number(row.paidOrderCount) || 0,
        paidRevenue: Number(row.paidRevenue) || 0,
        cancelledOrderCount: Number(row.cancelledOrderCount) || 0,
      },
    ]),
  );

  const reports = [];
  for (
    let monthKey = startMonth;
    monthKey !== endMonthExclusive;
    monthKey = shiftMonth(monthKey, 1)
  ) {
    reports.push({
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      ...(reportByMonth.get(monthKey) || {
        customerCount: 0,
        orderCount: 0,
        totalOrderValue: 0,
        paidOrderCount: 0,
        paidRevenue: 0,
        cancelledOrderCount: 0,
      }),
    });
  }

  return reports;
};

module.exports = {
  buildMonthlyCustomerSalesReports,
  formatMonthLabel,
  getMonthKey,
  getMonthStart,
  shiftMonth,
};
