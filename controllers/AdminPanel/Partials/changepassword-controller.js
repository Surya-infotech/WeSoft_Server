const bcrypt = require("bcryptjs");
const Admin = require("../../../models/UserType/admin-model");

const verifyOldPassword = async (req, res) => {
    try {
        const { oldPassword } = req.body;
        if (!oldPassword) return res.status(400).json({ message: "Old password is required" });

        const admin = await Admin(req.db).findOne();

        if (!admin) return res.status(404).json({ message: "Admin not found" });

        const isPasswordMatch = await bcrypt.compare(oldPassword, admin.password);
        if (!isPasswordMatch) return res.status(401).json({ message: "Incorrect old password" });

        return res.status(200).json({ message: "Old password verified successfully" });
    } catch (error) {
        console.log("Error verifying old password:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const changePassword = async (req, res) => {
    try {
        const { newPassword } = req.body;
        if (!newPassword) return res.status(400).json({ message: "New password is required" });

        const admin = await Admin(req.db).findOne();

        if (!admin) return res.status(404).json({ message: "Admin not found" });

        const currentToken = req.token || (req.header("Authorization") ? req.header("Authorization").replace("Bearer", "").trim() : null);

        admin.password = await bcrypt.hash(newPassword, 10);
        admin.updatedAt = new Date().toISOString();

        // Invalidate all other tokens, keeping only the current active session token
        if (typeof admin.removeOtherTokens === "function") {
            admin.removeOtherTokens(currentToken);
        } else if (Array.isArray(admin.tokens)) {
            if (currentToken) {
                admin.tokens = admin.tokens.filter((item) => item.token === currentToken);
            } else {
                admin.tokens = [];
            }
        }

        await admin.save();

        return res.status(200).json({ message: "Password updated successfully" });
    } catch (error) {
        console.log("Error changing password:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { verifyOldPassword, changePassword };