require("dotenv").config();
const express = require("express");
const app = express();
const connectdb = require("./src/db");
const cors = require("cors");
const path = require('path');
const cookieParserMiddleware = require("./middlewares/cookieParserMiddleware");
const UserTyperouter = require("./router/usertype-router");
const systemrouteradmin = require("./router/AdminPanel/system-router");
const Systemrouter_Owner = require("./router/OwnerPanel/system-router");
const mainrouter_Owner = require("./router/OwnerPanel/main-router");
const menurouter_Owner = require("./router/OwnerPanel/menu-router");
const inventoryrouter_Owner = require("./router/OwnerPanel/inventory-router");
const financerouter_Owner = require("./router/OwnerPanel/finance-router");
const assetrouter_Owner = require("./router/OwnerPanel/asset-router");
const marketingrouter_Owner = require("./router/OwnerPanel/marketing-router");
const partialsrouter_employee = require("./router/Employee/partials-route");
const homerouter_owner = require("./router/OwnerPanel/home-router");
const Reportrouter_owner = require("./router/OwnerPanel/report-router");
const partialsrouter_customer = require("./router/Customer/partials-route");
const partialsrouter_website = require("./router/Website/partials-route");
const profilerouter_website = require("./router/Website/profile-route");
const settingrouter_website = require("./router/Website/setting-route");
const homerouter_website = require("./router/Website/home-route");
const menurouter_website = require("./router/Website/menu-route");
const orderrouter_website = require("./router/Website/order-route");
const membershiprouter_website = require("./router/Website/membership-route");
const membershiprouter_customer = require("./router/Customer/membership-router");
const mainrouter_admin = require("./router/AdminPanel/main-router");
const homerouter_customer = require("./router/Customer/home-router");
const profilerouter_customer = require("./router/Customer/profile-router");
const managetablerouter_Owner = require("./router/OwnerPanel/managetable-route");
const profile_employee_router = require("./router/Employee/profile-route");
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

const allowedOrigins = [
    "http://savoryops.local",
    "https://website.savoryops.com",
    "https://adminpanel.savoryops.com",
    "http://sub1.savoryops.local",
    "http://sub2.savoryops.local",
    "http://restaurant.savoryops.website:3000",
    "http://surya-dosa.savoryops.website:3000",
    "http://restaurant.192.168.31.86.nip.io:3000",
    "http://localhost:3000",
    "http://localhost:3100",
    "http://localhost:8081",
    "http://localhost:8082",
    "http://localhost:8083",
    "http://localhost:5173"
];

const allowedDomains = ["savoryops.net", "savoryops.com", "savoryops.local", "savoryops.website"];

const isAllowedDomain = (originUrl) => {
    try {
        const { hostname } = new URL(originUrl);
        return allowedDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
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
    if (!origin || isSameHostOrigin(req, origin) || allowedOrigins.includes(origin) || origin.includes(".nip.io") || isAllowedDomain(origin)) {
        callback(null, { ...baseCorsOptions, origin: true });
    } else {
        callback(new Error("Not allowed by CORS"));
    }
};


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
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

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


//Employee APP
app.use("/Employee/Home", homerouter_employee);
app.use("/Employee/General", partialsrouter_employee);
app.use("/Employee/Order", orderrouter_employee);
app.use("/Employee/Cart", cartrouter_employee_waiter);
app.use("/Employee/Profile", profile_employee_router);
app.use("/Employee/Setting", settingrouter_employee);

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

//Customer Website
app.use("/Website/General", partialsrouter_website);
app.use("/Website/Home", homerouter_website);
app.use("/Website/Menu", menurouter_website);
app.use("/Website/Profile", profilerouter_website);
app.use("/Website/Setting", settingrouter_website);
app.use("/Website/Order", orderrouter_website);
app.use("/Website/Membership", membershiprouter_website);

const PORT = process.env.PORT;
if (!PORT) {
    console.error("❌ PORT environment variable is not set.");
    process.exit(1);
}

connectdb().then(({ mainDB, employeeDB }) => {
    app.locals.mainDB = mainDB;
    app.locals.employeeDB = employeeDB;

    const server = app.listen(PORT, () => {
        console.log(`🚀 Server running on port ${PORT}`);
    });
    startMembershipCron(mainDB);
    // Keep idle sockets open longer than default 5s so mobile OkHttp connection pools avoid stale resets
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
}).catch((err) => {
    console.log("❌ Failed to start server:", err);
});