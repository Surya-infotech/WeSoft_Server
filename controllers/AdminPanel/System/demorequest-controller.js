"use strict";

const DemoRequest = require("../../../models/AdminPanel/System/demorequest-model");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const add_demo_request = async (req, res) => {
    try {
        const {
            name,
            fullname,
            email,
            phone = "",
            restaurantName = "",
            branchesCount = "1",
            preferredDate = "",
            message = "",
            source = "landing_page",
        } = req.body || {};

        const cleanName = String(fullname || name || "").trim();
        const cleanEmail = String(email || "").trim().toLowerCase();

        if (!cleanName || cleanName.length < 2) {
            return res.status(400).json({ message: "Full name is required." });
        }
        if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
            return res.status(400).json({ message: "A valid work email is required." });
        }

        const DemoRequestModel = DemoRequest(req.db);
        const lastDoc = await DemoRequestModel.findOne().sort({ demoRequestId: -1 }).lean();
        const nextId = lastDoc?.demoRequestId ? Number(lastDoc.demoRequestId) + 1 : 1;

        const created = await DemoRequestModel.create({
            demoRequestId: nextId,
            fullname: cleanName.slice(0, 120),
            email: cleanEmail.slice(0, 160),
            phone: String(phone || "").trim().slice(0, 40),
            restaurantName: String(restaurantName || "").trim().slice(0, 160),
            branchesCount: String(branchesCount || "1").trim().slice(0, 40),
            preferredDate: String(preferredDate || "").trim().slice(0, 80),
            message: String(message || "").trim().slice(0, 2000),
            source: String(source || "landing_page").trim().slice(0, 80),
            status: "pending",
            createdAt: new Date().toISOString(),
        });

        return res.status(201).json({
            message: "Demo request submitted successfully",
            demoRequest: {
                demoRequestId: created.demoRequestId,
                fullname: created.fullname,
                email: created.email,
                restaurantName: created.restaurantName,
                preferredDate: created.preferredDate,
                createdAt: created.createdAt,
            },
        });
    } catch (error) {
        console.error("Error submitting demo request:", error);
        return res.status(500).json({ message: "Server error submitting demo request." });
    }
};

module.exports = {
    add_demo_request,
};
