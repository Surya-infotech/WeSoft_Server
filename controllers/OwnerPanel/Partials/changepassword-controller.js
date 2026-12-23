const bcrypt = require("bcryptjs");
const Owner = require("../../../models/UserType/owner-model");

const verifyOldPassword = async (req, res) => {
    try {
        const { oldPassword } = req.body;
        if (!oldPassword) return res.status(400).json({ message: "Old password is required" });

        const owner = await Owner(req.db).findById(req.user._id);
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const isPasswordMatch = await bcrypt.compare(oldPassword, owner.password);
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

        const owner = await Owner(req.db).findById(req.user._id);
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const currentToken = req.token || (req.header("Authorization") ? req.header("Authorization").replace("Bearer", "").trim() : null);

        owner.password = await bcrypt.hash(newPassword, 10);
        owner.updatedAt = new Date().toISOString();

        // Invalidate all other tokens, keeping only the current active session token
        if (typeof owner.removeOtherTokens === "function") {
            owner.removeOtherTokens(currentToken);
        } else if (Array.isArray(owner.tokens)) {
            if (currentToken) {
                owner.tokens = owner.tokens.filter((item) => item.token === currentToken);
            } else {
                owner.tokens = [];
            }
        }

        await owner.save();

        return res.status(200).json({ message: "Password updated successfully" });
    } catch (error) {
        console.log("Error changing password:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { verifyOldPassword, changePassword };