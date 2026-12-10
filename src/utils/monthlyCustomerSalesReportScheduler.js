const nodemailer = require("nodemailer");
const { MongodbData } = require("../config/mongodb");
const {
  buildMonthlyCustomerSalesReports,
  formatMonthLabel,
  getMonthKey,
  shiftMonth,
} = require("./monthlyCustomerSalesReport");

const REPORT_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET_MINUTES = 5 * 60 + 30;
const SEND_HOUR = 9;
const MAX_TIMER_DELAY = 24 * 60 * 60 * 1000;
const RETRY_DELAY = 60 * 60 * 1000;
const adminEmailFilter = {
  role: "admin",
  email: { $type: "string", $regex: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
};

const getIstDateParts = (date) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
};

const getDueMonthKey = (date = new Date()) => {
  const parts = getIstDateParts(date);
  if (parts.day === 1 && parts.hour < SEND_HOUR) {
    return null;
  }
  return shiftMonth(getMonthKey(date), -1);
};

const getMonthlySendTime = (monthKey) => {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(
    Date.UTC(year, month - 1, 1, SEND_HOUR) -
      IST_OFFSET_MINUTES * 60 * 1000,
  );
};

const getNextMonthlyRun = (date = new Date()) => {
  const currentMonth = getMonthKey(date);
  const runThisMonth = getMonthlySendTime(currentMonth);
  if (date.getTime() < runThisMonth.getTime()) {
    return runThisMonth;
  }
  return getMonthlySendTime(shiftMonth(currentMonth, 1));
};

const formatCurrency = (amount) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);

const sendMonthlySalesReport = async (monthKey) => {
  const sender = process.env.GMAIL_USER?.trim();
  const password = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!sender || !password) {
    throw new Error(
      "Monthly report email is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD.",
    );
  }

  const db = await MongodbData();
  const reportRuns = db.collection("monthlySalesReportRuns");
  if (await reportRuns.findOne({ _id: monthKey })) {
    return;
  }

  const recipients = await db
    .collection("users")
    .find(adminEmailFilter)
    .project({ _id: 0, email: 1 })
    .toArray();
  const recipientEmails = [
    ...new Set(recipients.map((recipient) => recipient.email.trim())),
  ];
  if (recipientEmails.length === 0) {
    throw new Error("No admin account email addresses are available.");
  }

  const [report] = await buildMonthlyCustomerSalesReports(
    db,
    monthKey,
    shiftMonth(monthKey, 1),
  );
  const monthLabel = formatMonthLabel(monthKey);
  const subject = `Monthly Customer Sales Report - ${monthLabel}`;
  const summaryRows = [
    ["Customers with orders", report.customerCount],
    ["Total orders", report.orderCount],
    ["Total order value", formatCurrency(report.totalOrderValue)],
    ["Paid orders", report.paidOrderCount],
    ["Paid sales", formatCurrency(report.paidRevenue)],
    ["Cancelled orders", report.cancelledOrderCount],
  ];
  const text = [
    `Customer Sales Report - ${monthLabel}`,
    ...summaryRows.map(([label, value]) => `${label}: ${value}`),
    "",
    "Generated automatically by ShopUs Admin.",
  ].join("\n");
  const html = `<h2>Customer Sales Report - ${monthLabel}</h2>
    <table style="border-collapse:collapse">
      <tbody>${summaryRows
        .map(
          ([label, value]) =>
            `<tr><th style="border:1px solid #ddd;padding:8px;text-align:left">${label}</th><td style="border:1px solid #ddd;padding:8px">${value}</td></tr>`,
        )
        .join("")}</tbody>
    </table>
    <p>Generated automatically by ShopUs Admin.</p>`;
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user: sender, pass: password },
  });

  await transporter.sendMail({
    from: `"ShopUs Monthly Reports" <${sender}>`,
    to: recipientEmails,
    subject,
    text,
    html,
  });

  await reportRuns.insertOne({
    _id: monthKey,
    monthKey,
    sentAt: new Date(),
    recipients: recipientEmails,
  });
  console.log(`Monthly sales report sent for ${monthKey}.`);
};

const startMonthlySalesReportScheduler = () => {
  let timer;

  const scheduleCheck = (delay) => {
    timer = setTimeout(checkAndSchedule, Math.min(delay, MAX_TIMER_DELAY));
    timer.unref?.();
  };

  const checkAndSchedule = async () => {
    const dueMonthKey = getDueMonthKey();
    if (dueMonthKey) {
      try {
        await sendMonthlySalesReport(dueMonthKey);
      } catch (error) {
        console.error("Monthly customer sales email failed:", error.message);
        scheduleCheck(RETRY_DELAY);
        return;
      }
    }

    const nextRun = getNextMonthlyRun();
    scheduleCheck(Math.max(0, nextRun.getTime() - Date.now()));
  };

  checkAndSchedule();
  return () => clearTimeout(timer);
};

module.exports = {
  getDueMonthKey,
  getNextMonthlyRun,
  sendMonthlySalesReport,
  startMonthlySalesReportScheduler,
};
