const Menu = require("../../../models/Owner/Menu/menu-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const get_menu = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MenuModel = ownerDbConnection.model("Menu", Menu);

        const result = await paginateQuery(MenuModel, req.query, {
            searchFields: ["menuname", "description"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching Menues:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_menu_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MenuModel = ownerDbConnection.model("Menu", Menu);
        const menu = await MenuModel.find({ status: true });
        return res.status(200).json(menu);
    } catch (error) {
        console.log("Error fetching Menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_menu = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("menu")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { menuname } = req.body;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const MenuModel = ownerDbConnection.model("Menu", Menu);

            const existingMenu = await MenuModel.findOne({ menuname });
            if (existingMenu) return res.status(400).json({ message: "Menu Name Already Exists" });

            const maxMenuId = await MenuModel.findOne().sort({ menuid: -1 });
            const nextMenuId = maxMenuId ? parseInt(maxMenuId.menuid) + 1 : 1;
            const imageUrl = req.file.location;

            const newMenu = new MenuModel({
                menuid: nextMenuId,
                ownerid: owner.ownerid,
                menuname,
                status: true,
                imageUrl,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newMenu.save();
            res.status(201).json({ message: "Menu added successfully" });
        });
    } catch (error) {
        console.error("Error adding menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_menu = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MenuModel = ownerDbConnection.model("Menu", Menu);
        const menu = await MenuModel.findOne({ _id: req.params.menuid });
        if (!menu) return res.status(404).json({ message: "Menu not found" });
        return res.status(200).json(menu);
    } catch (error) {
        console.log("Error fetching Menu  by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatemenu_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MenuModel = ownerDbConnection.model("Menu", Menu);

        const menu = await MenuModel.findByIdAndUpdate(req.params.menuid, { status: req.body.status }, { new: true });
        if (!menu) return res.status(404).json({ message: "Menu not found" });

        return res.status(200).json(menu);
    } catch (error) {
        console.log("Error updating Menu status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatemenu = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("menu")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));
            const { menuname, status } = req.body;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const MenuModel = ownerDbConnection.model("Menu", Menu);

            const existingMenu = await MenuModel.findOne({ menuname, _id: { $ne: req.params.menuid } });
            if (existingMenu) return res.status(400).json({ message: "Menu Name Already Exists" });

            const menu = await MenuModel.findById(req.params.menuid);
            if (!menu) return res.status(404).json({ message: "Menu not found" });

            if (req.file && menu.imageUrl) {
                await deleteImageFromS3(menu.imageUrl, owner.dbName, "menu");
                menu.imageUrl = req.file.location;
            }

            menu.menuname = menuname;
            menu.status = status;
            menu.updatedAt = new Date().toISOString();

            await menu.save();

            const ItemModel = ownerDbConnection.model("Item", Item);
            await ItemModel.updateMany(
                { menuid: menu.menuid },
                { menuname: menu.menuname }
            );

            return res.status(200).json(menu);
        });
    } catch (error) {
        console.log("Error updating Menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deletemenu = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MenuModel = ownerDbConnection.model("Menu", Menu);

        const menu = await MenuModel.findOne({ _id: req.params.menuId });
        if (!menu) return res.status(404).json({ message: "Menu not found" });

        if (menu.imageUrl) await deleteImageFromS3(menu.imageUrl, owner.dbName, "menu");
        await MenuModel.deleteOne({ _id: req.params.menuId });

        return res.status(200).json({ message: "Menu deleted successfully" });
    } catch (error) {
        console.log("Error deleting Menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_menu, get_menu_statustrue, add_menu, edit_menu, updatemenu_status, updatemenu, deletemenu };