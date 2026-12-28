"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    generateOTP,
    formatPhoneNumber,
    isValidE164Phone,
    getCanonicalOtpKey,
    checkOtpSendCooldown,
    mapSnsErrorToHttp,
} = require("../utils/snsOtpService");

test("formatPhoneNumber preserves international E.164 and normalizes Azerbaijan (+994) local formats", () => {
    assert.equal(formatPhoneNumber(" +994 50 123 45 67 "), "+994501234567");
    assert.equal(formatPhoneNumber("00994501234567"), "+994501234567");
    assert.equal(formatPhoneNumber("994501234567"), "+994501234567");
    assert.equal(formatPhoneNumber("0501234567"), "+994501234567");
    assert.equal(formatPhoneNumber("501234567"), "+994501234567");
    assert.equal(formatPhoneNumber("14155550123"), "+14155550123");
    assert.equal(formatPhoneNumber("919876543210"), "+919876543210");
    assert.equal(isValidE164Phone(formatPhoneNumber("0501234567")), true);
    assert.equal(isValidE164Phone(formatPhoneNumber("12")), false);
});

test("getCanonicalOtpKey produces a consistent key across AZ phone variants", () => {
    const variants = ["+994 50 123-45-67", "994501234567", "0501234567", "501234567"];
    const keys = variants.map((v) => getCanonicalOtpKey(v));
    assert.deepEqual(keys, [
        "994501234567",
        "994501234567",
        "994501234567",
        "994501234567",
    ]);
});

test("generateOTP always emits a 6-digit string", () => {
    for (let i = 0; i < 50; i++) {
        const code = generateOTP();
        assert.match(code, /^\d{6}$/);
    }
});

test("checkOtpSendCooldown enforces resend cooldown and maxResend", () => {
    const now = Date.now();
    assert.equal(checkOtpSendCooldown(null), null);

    const recent = { expiresAt: now + 300000, lastSentAt: now - 5000, sendCount: 1 };
    const throttled = checkOtpSendCooldown(recent, { cooldownMs: 30000, maxResend: 5 });
    assert.equal(throttled.status, 429);
    assert.match(throttled.message, /Please wait/);

    const cooledDown = { expiresAt: now + 300000, lastSentAt: now - 35000, sendCount: 1 };
    assert.equal(checkOtpSendCooldown(cooledDown, { cooldownMs: 30000, maxResend: 5 }), null);

    const maxedOut = { expiresAt: now + 300000, lastSentAt: now - 35000, sendCount: 5 };
    const maxErr = checkOtpSendCooldown(maxedOut, { cooldownMs: 30000, maxResend: 5 });
    assert.equal(maxErr.status, 429);
    assert.equal(maxErr.message, "SMS sending rate limit exceeded. Please try again later.");
});

test("mapSnsErrorToHttp maps AWS SNS error codes safely", () => {
    assert.equal(mapSnsErrorToHttp({ name: "AuthorizationError" }).status, 500);
    assert.equal(mapSnsErrorToHttp({ name: "InvalidParameter" }).status, 400);
    assert.equal(mapSnsErrorToHttp({ name: "OptedOut" }).status, 400);
    assert.equal(mapSnsErrorToHttp({ name: "Throttling" }).status, 429);
    assert.equal(mapSnsErrorToHttp({ message: "No quota for destination phone number in sandbox" }).status, 503);
    assert.equal(mapSnsErrorToHttp(new Error("network timeout")).status, 502);
});

test("OTP controllers never expose raw OTP values in send responses", () => {
    const controllerPaths = [
        "../controllers/Customer/Partials/signin-controller.js",
        "../controllers/Customer/Partials/delete-customer-controller.js",
        "../controllers/Employee/Partials/signin-controller.js",
        "../controllers/Employee/Partials/delete-employee-controller.js",
        "../controllers/Website/Partials/signin-controller.js",
        "../controllers/UserType/owner-controller.js",
        "../controllers/UserType/manager-controller.js",
    ];

    for (const relPath of controllerPaths) {
        const absPath = path.join(__dirname, relPath);
        const source = fs.readFileSync(absPath, "utf8");
        assert.equal(/\botp\s*,[\r\n]+\s*expiresIn\s*:/m.test(source), false, `OTP leaked in ${relPath}`);
        assert.equal(/OTP is still valid/i.test(source), false, `Silent SNS swallow remains in ${relPath}`);
    }
});
