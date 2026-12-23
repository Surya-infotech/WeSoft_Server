require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const app = express();
app.set("trust proxy", 1);
const connectdb = require("./src/db");
const cors = require("cors");
const path = require('path');
const cookieParserMiddleware = require("./middlewares/cookieParserMiddleware");
const {
    isProductionEnv,
    mongoSanitizeMiddleware,
    strictAuthLimiter,
    globalApiLimiter,
    globalErrorHandler,
} = require("./middlewares/securityMiddleware");
const { createLogger } = require("./utils/logger");
const serverLog = createLogger("Server");
const UserTyperouter = require("./router/usertype-router");
const systemrouteradmin = require("./router/AdminPanel/system-router");
const Systemrouter_Owner = require("./router/OwnerPanel/system-router");
const mainrouter_Owner = require("./router/OwnerPanel/main-router");
const menurouter_Owner = require("./router/OwnerPanel/menu-router");
const inventoryrouter_Owner = require("./router/OwnerPanel/inventory-router");
const financerouter_Owner = require("./router/OwnerPanel/finance-router");
const assetrouter_Owner = require("./router/OwnerPanel/asset-router");
const marketingrouter_Owner = require("./router/OwnerPanel/marketing-router");
const hrmsrouter_Owner = require("./router/OwnerPanel/hrms-router");
const partialsrouter_employee = require("./router/Employee/partials-route");
const homerouter_owner = require("./router/OwnerPanel/home-router");
const Reportrouter_owner = require("./router/OwnerPanel/report-router");
const airouter_owner = require("./router/OwnerPanel/ai-router");
const partialsrouter_customer = require("./router/Customer/partials-route");
const partialsrouter_website = require("./router/Website/partials-route");
const profilerouter_website = require("./router/Website/profile-route");
const settingrouter_website = require("./router/Website/setting-route");
const homerouter_website = require("./router/Website/home-route");
const menurouter_website = require("./router/Website/menu-route");
const orderrouter_website = require("./router/Website/order-route");
const membershiprouter_website = require("./router/Website/membership-route");
const membershiprouter_customer = require("./router/Customer/membership-router");
const rewardrouter_website = require("./router/Website/reward-route");
const rewardrouter_customer = require("./router/Customer/reward-router");
const giftcardrouter_website = require("./router/Website/giftcard-route");
const giftcardrouter_customer = require("./router/Customer/giftcard-router");
const cashbackrouter_website = require("./router/Website/cashback-route");
const cashbackrouter_customer = require("./router/Customer/cashback-router");
const mainrouter_admin = require("./router/AdminPanel/main-router");
const homerouter_customer = require("./router/Customer/home-router");
const profilerouter_customer = require("./router/Customer/profile-router");
const managetablerouter_Owner = require("./router/OwnerPanel/managetable-route");
const profile_employee_router = require("./router/Employee/profile-route");
const attendance_employee_router = require("./router/Employee/attendance-router");
const shifts_employee_router = require("./router/Employee/shifts-router");
const payroll_employee_router = require("./router/Employee/payroll-router");
const inventory_employee_router = require("./router/Employee/inventory-router");
const homerouter_employee = require("./router/Employee/home-router");
const orderrouter_customer = require("./router/Customer/order-router");
const orderrouter_employee = require("./router/Employee/order-router");
const settingrouter_customer = require("./router/Customer/setting-router");
const settingrouter_employee = require("./router/Employee/setting-router");
const homerouter_employee_headchef = require("./router/Employee/HeadChef/home-headchef-router");
const kitchenouter_employee_headchef = require("./router/Employee/HeadChef/kitchen-headchef-route");
const orderrouter_employee_headchef = require("./router/Employee/HeadChef/order-headchef-router");
const orderrouter_employee_cashier = require("./router/Employee/Cashier/order_cashier-router");
const cartrouter_employee_waiter = require("./router/Employee/Waiter/cart-router");
const homerouter_employee_chef = require("./router/Employee/Chef/home-chef-router");
const homerouter_employee_cashier = require("./router/Employee/Cashier/home-cashier-router");
const cartrouter_employee_cashier = require("./router/Employee/Cashier/cart-cashier-router");
const userrouter = require("./router/AdminPanel/user-router");
const subscriptionrouter_admin = require("./router/AdminPanel/subscription-router");
const reportrouter_admin = require("./router/AdminPanel/report-router");
const homerouter_employee_host = require("./router/Employee/Host/home-host-router");
const reservationsrouter_employee_host = require("./router/Employee/Host/reservation-host-router");
const orderrouter_employee_delivery = require("./router/Employee/Delivery/order-delivery-router");
const homerouter_employee_delivery = require("./router/Employee/Delivery/home-delivery-router");
const webhookRouter = require("./router/webhook-router");
const { startMembershipCron } = require("./utils/membershipCronService");
const { startMissingClockOutCron } = require("./utils/missingClockOutCron");
const { startReservationDepositCron } = require("./utils/reservationDepositCronService");
const { startRewardCron } = require("./utils/rewardCronService");
const { startGiftCardCron } = require("./utils/giftCardCronService");
const { startCashbackCron } = require("./utils/cashbackCronService");
const { startAiInsightCron } = require("./utils/ai/aiInsightCronService");

const parseCsvEnv = (value) =>
    String(value || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

const prodAllowedOrigins = new Set([
    "https://website.savoryops.com",
    "https://adminpanel.savoryops.com",
    ...parseCsvEnv(process.env.ALLOWED_ORIGINS),
    ...(process.env.DOMAIN_NAME ? [`https://${process.env.DOMAIN_NAME}`] : []),
    ...(process.env.WEBSITE_DOMAIN_NAME ? [`https://${process.env.WEBSITE_DOMAIN_NAME}`] : []),
    ...(process.env.FRONTEND_CLOUDFRONT_URL ? [`https://${process.env.FRONTEND_CLOUDFRONT_URL}`] : []),
    ...(process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL ? [`https://${process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL}`] : []),
]);

const devAllowedOrigins = new Set([
    "http://savoryops.local",
    "http://sub1.savoryops.local",
    "http://sub2.savoryops.local",
    "http://restaurant.savoryops.website:3200",
    "http://surya-dosa.savoryops.website:3200",
    "http://restaurant.192.168.31.86.nip.io:3200",
    "http://localhost:3200",
    "http://localhost:3100",
    "http://localhost:8081",
    "http://localhost:8082",
    "http://localhost:8083",
    "http://localhost:5173"
]);

const prodAllowedDomains = [
    "savoryops.net",
    "savoryops.com",
    "savoryops.website",
    ...parseCsvEnv(process.env.ALLOWED_DOMAINS),
    ...parseCsvEnv(process.env.DOMAIN_NAME),
    ...parseCsvEnv(process.env.WEBSITE_DOMAIN_NAME),
    ...parseCsvEnv(process.env.FRONTEND_CLOUDFRONT_URL),
    ...parseCsvEnv(process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL),
];

const devAllowedDomains = ["savoryops.local"];

const isAllowedDomain = (originUrl, domains) => {
    try {
        const { hostname } = new URL(originUrl);
        return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
    } catch {
        return false;
    }
};

const isLocalDevOrigin = (originUrl) => {
    try {
        const { hostname } = new URL(originUrl);
        return hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".nip.io");
    } catch {
        return false;
    }
};

const isSameHostOrigin = (req, originUrl) => {
    try {
        const requestHost = String(req.get("host") || "").toLowerCase();
        if (!requestHost) return false;
        return new URL(originUrl).host.toLowerCase() === requestHost;
    } catch {
        return false;
    }
};

const baseCorsOptions = {
    methods: "GET,POST,PUT,DELETE,PATCH,HEAD",
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "x-user", "x-subdomain", "x-client-ip", "access-control-request-private-network"],
    preflightContinue: false,
    optionsSuccessStatus: 204
};

const corsOptionsDelegate = (req, callback) => {
    const origin = req.headers.origin;
    const isProd = isProductionEnv();

    if (
        !origin ||
        isSameHostOrigin(req, origin) ||
        prodAllowedOrigins.has(origin) ||
        isAllowedDomain(origin, prodAllowedDomains) ||
        (!isProd && (
            devAllowedOrigins.has(origin) ||
            isAllowedDomain(origin, devAllowedDomains) ||
            isLocalDevOrigin(origin)
        ))
    ) {
        callback(null, { ...baseCorsOptions, origin: true });
    } else {
        callback(new Error("Not allowed by CORS"));
    }
};

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

app.use((req, res, next) => {
    if (req.headers['access-control-request-private-network']) {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    next();
});

app.use(cors(corsOptionsDelegate));
app.use(cookieParserMiddleware);
// Mount raw-body webhook handler before express.json() so Stripe/Razorpay signatures verify cleanly
app.use("/Webhook", webhookRouter);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));
app.use(mongoSanitizeMiddleware);
app.use(strictAuthLimiter);
app.use(globalApiLimiter);

app.use('/public', express.static(path.join(__dirname, 'public')));

app.get("/Status", (req, res) => {
    res.status(200).send("SavoryOps backend is running!");
});

app.use("/General", UserTyperouter);

//Admin
app.use("/Users", userrouter);
app.use("/System", systemrouteradmin);
app.use("/Main", mainrouter_admin);
app.use("/Subscription", subscriptionrouter_admin);
app.use("/Report", reportrouter_admin);

//Owner
app.use("/Owner/Home", homerouter_owner);
app.use("/Owner/Main", mainrouter_Owner);
app.use("/Owner/Menu", menurouter_Owner);
app.use("/Owner/ManageTable", managetablerouter_Owner);
app.use("/Owner/Report", Reportrouter_owner);
app.use("/Owner/System", Systemrouter_Owner);
app.use("/Owner/Inventory", inventoryrouter_Owner);
app.use("/Owner/Finance", financerouter_Owner);
app.use("/Owner/Asset", assetrouter_Owner);
app.use("/Owner/Marketing", marketingrouter_Owner);
app.use("/Owner/HRMS", hrmsrouter_Owner);
app.use("/Owner/AI", airouter_owner);


//Employee APP
app.use("/Employee/Home", homerouter_employee);
app.use("/Employee/General", partialsrouter_employee);
app.use("/Employee/Order", orderrouter_employee);
app.use("/Employee/Cart", cartrouter_employee_waiter);
app.use("/Employee/Profile", profile_employee_router);
app.use("/Employee/Setting", settingrouter_employee);
app.use("/Employee/Attendance", attendance_employee_router);
app.use("/Employee/Shifts", shifts_employee_router);
app.use("/Employee/Payroll", payroll_employee_router);
app.use("/Employee/Inventory", inventory_employee_router);

//Head Chef
app.use("/Employee/Home/HeadChef", homerouter_employee_headchef);
app.use("/Employee/Kitchen/HeadChef", kitchenouter_employee_headchef);

//Chef
app.use("/Employee/Home/Chef", homerouter_employee_chef);
app.use("/Employee/Kitchen/Chef", orderrouter_employee_headchef);

//Cashier
app.use("/Employee/Home/Cashier", homerouter_employee_cashier);
app.use("/Employee/Cart/Cashier", cartrouter_employee_cashier);
app.use("/Employee/Order/Cashier", orderrouter_employee_cashier);

//Host
app.use("/Employee/Home/Host", homerouter_employee_host);
app.use("/Employee/Reservation", reservationsrouter_employee_host);

//Delivery Driver
app.use("/Employee/Home/Delivery", homerouter_employee_delivery);
app.use("/Employee/Order/Delivery", orderrouter_employee_delivery);

//Customer APP
app.use("/Customer/General", partialsrouter_customer);
app.use("/Customer/Home", homerouter_customer);
app.use("/Customer/Order", orderrouter_customer);
app.use("/Customer/Profile", profilerouter_customer);
app.use("/Customer/Setting", settingrouter_customer);
app.use("/Customer/Membership", membershiprouter_customer);
app.use("/Customer/Rewards", rewardrouter_customer);
app.use("/Customer/GiftCards", giftcardrouter_customer);
app.use("/Customer/Cashback", cashbackrouter_customer);

//Customer Website
app.use("/Website/General", partialsrouter_website);
app.use("/Website/Home", homerouter_website);
app.use("/Website/Menu", menurouter_website);
app.use("/Website/Profile", profilerouter_website);
app.use("/Website/Setting", settingrouter_website);
app.use("/Website/Order", orderrouter_website);
app.use("/Website/Membership", membershiprouter_website);
app.use("/Website/Rewards", rewardrouter_website);
app.use("/Website/GiftCards", giftcardrouter_website);
app.use("/Website/Cashback", cashbackrouter_website);

app.use(globalErrorHandler);

process.on("unhandledRejection", (reason) => {
    serverLog.error("Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (err) => {
    serverLog.error("Uncaught Exception:", err);
});

const PORT = process.env.PORT;
if (!PORT) {
    serverLog.error("❌ PORT environment variable is not set.");
    process.exit(1);
}

connectdb().then(({ mainDB, employeeDB }) => {
    app.locals.mainDB = mainDB;
    app.locals.employeeDB = employeeDB;

    const server = app.listen(PORT, () => {
        serverLog.info(`🚀 Server running on port ${PORT}`);
    });
    startMembershipCron(mainDB);
    startMissingClockOutCron(mainDB);
    startReservationDepositCron(mainDB);
    startRewardCron(mainDB);
    startGiftCardCron(mainDB);
    startCashbackCron(mainDB);
    startAiInsightCron(mainDB);
    // Keep idle sockets open longer than default 5s so mobile OkHttp connection pools avoid stale resets
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
}).catch((err) => {
    serverLog.error("❌ Failed to start server:", err);
});