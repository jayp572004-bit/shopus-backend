
require("dotenv").config();
const path = require("node:path");

require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });
const app = require("./app");
const { validateStartupConfig } = require("./config/startupConfig");
const {
    startMonthlySalesReportScheduler,
} = require("./utils/monthlyCustomerSalesReportScheduler");
const {
    startCartReservationExpiryScheduler,
    stopCartReservationExpiryScheduler,
} = require("./utils/cartReservationExpiryScheduler");
const {
    EnsureCartIndexes,
    EnsureReviewIndexes,
    EnsurePaymentIndexes,
    EnsureInventoryIndexes,
    WithTransaction,
    CloseMongoClient,
} = require("./config/mongodb");

const port = Number(process.env.PORT) || 8000;
let stopMonthlySalesReportScheduler = () => {};
let stopCartReservationScheduler = () => {};

const startServer = async () => {
    try {
        validateStartupConfig();
        await EnsureCartIndexes();
        await EnsureReviewIndexes();
        await EnsurePaymentIndexes();
        await EnsureInventoryIndexes();
        await WithTransaction((db, session) =>
            db.collection("Cart").findOne({}, { projection: { _id: 1 }, session }),
        );

        let server;
        const handleListenError = async (error) => {
            console.error("ShopUs API failed to listen:", error.message);
            try {
                await CloseMongoClient();
            } catch (closeError) {
                console.error("MongoDB shutdown failed:", closeError.message);
            }
            process.exitCode = 1;
        };
        server = app.listen(port, () => {
            server.removeListener("error", handleListenError);
            console.log(`ShopUs API listening on port ${port}.`);
            stopMonthlySalesReportScheduler =
                startMonthlySalesReportScheduler();
            startCartReservationExpiryScheduler();
            stopCartReservationScheduler =
                stopCartReservationExpiryScheduler;
        });
        server.once("error", handleListenError);

        const shutdown = () => {
            server.close(async () => {
                try {
                    stopCartReservationScheduler();
                    stopMonthlySalesReportScheduler();
                    await CloseMongoClient();
                    process.exitCode = 0;
                } catch (error) {
                    console.error("MongoDB shutdown failed:", error.message);
                    process.exitCode = 1;
                }
            });
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
    } catch (error) {
        console.error("ShopUs API startup failed:", error.message);
        try {
            await CloseMongoClient();
        } catch (closeError) {
            console.error("MongoDB shutdown failed:", closeError.message);
        }
        process.exitCode = 1;
    }
};

startServer();