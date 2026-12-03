const Unit = require("../../../models/Owner/Inventory/unit-model");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Recipe = require("../../../models/Owner/Inventory/recipe-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_units = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");

        const result = await paginateQuery(UnitModel, req.query, {
            baseFilter: { ownerid: owner.ownerid },
            searchFields: ["unitname", "shortname", "description"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching units:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_units_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");
        const units = await UnitModel.find({ ownerid: owner.ownerid, status: true }).sort({ unitname: 1 });
        return res.status(200).json(units);
    } catch (error) {
        console.error("Error fetching active units:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_unit = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { unitname, unitsymbol } = req.body;
        if (!unitname || !unitsymbol) {
            return res.status(400).json({ message: "Unit name and symbol are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");

        const existingUnit = await UnitModel.findOne({
            ownerid: owner.ownerid,
            $or: [
                { unitname: { $regex: new RegExp(`^${unitname.trim()}$`, "i") } },
                { unitsymbol: { $regex: new RegExp(`^${unitsymbol.trim()}$`, "i") } }
            ]
        });
        if (existingUnit) {
            return res.status(400).json({ message: "Unit name or symbol already exists" });
        }

        const maxUnitId = await UnitModel.findOne().sort({ unitid: -1 });
        const unitId = maxUnitId ? parseInt(maxUnitId.unitid) + 1 : 1;
        const now = new Date().toISOString();

        const newUnit = new UnitModel({
            ownerid: owner.ownerid,
            unitid: unitId,
            unitname: unitname.trim(),
            unitsymbol: unitsymbol.trim(),
            status: true,
            createdAt: now,
            updatedAt: now
        });

        await newUnit.save();
        return res.status(201).json({ message: "Unit added successfully", unit: newUnit });
    } catch (error) {
        console.error("Error adding unit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_unit = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");
        const unit = await UnitModel.findOne({ ownerid: owner.ownerid, _id: req.params.unitId });
        if (!unit) return res.status(404).json({ message: "Unit not found" });

        return res.status(200).json(unit);
    } catch (error) {
        console.error("Error fetching unit details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_unit = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { unitname, unitsymbol, status } = req.body;
        if (!unitname || !unitsymbol) {
            return res.status(400).json({ message: "Unit name and symbol are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");

        const unit = await UnitModel.findOne({ ownerid: owner.ownerid, _id: req.params.unitId });
        if (!unit) return res.status(404).json({ message: "Unit not found" });

        const duplicate = await UnitModel.findOne({
            ownerid: owner.ownerid,
            _id: { $ne: unit._id },
            $or: [
                { unitname: { $regex: new RegExp(`^${unitname.trim()}$`, "i") } },
                { unitsymbol: { $regex: new RegExp(`^${unitsymbol.trim()}$`, "i") } }
            ]
        });
        if (duplicate) return res.status(400).json({ message: "Unit name or symbol already exists" });

        const oldUnitSymbol = unit.unitsymbol;
        const oldUnitName = unit.unitname;
        const newUnitSymbol = unitsymbol.trim();
        const newUnitName = unitname.trim();

        unit.unitname = newUnitName;
        unit.unitsymbol = newUnitSymbol;
        if (status !== undefined) {
            unit.status = Boolean(status);
        }
        unit.updatedAt = new Date().toISOString();

        await unit.save();

        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const affectedIngredients = await IngredientModel.find({
            ownerid: owner.ownerid,
            $or: [
                { unitid: unit.unitid },
                { baseunit: oldUnitSymbol },
                { baseunit: oldUnitName }
            ]
        });
        const affectedIngredientIds = affectedIngredients.map(i => Number(i.ingredientid)).filter(Boolean);

        // Update unit details in all ingredients belonging to this unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { unitid: unit.unitid },
                    { baseunit: oldUnitSymbol },
                    { baseunit: oldUnitName }
                ]
            },
            {
                $set: {
                    baseunit: newUnitSymbol,
                    unitid: unit.unitid,
                    updatedAt: new Date().toISOString()
                }
            }
        );

        // Update conversion baseunit in all ingredients referencing this unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { "conversions.baseunit": oldUnitSymbol },
                    { "conversions.baseunit": oldUnitName }
                ]
            },
            {
                $set: {
                    "conversions.$[elem].baseunit": newUnitSymbol,
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [
                    { $or: [{ "elem.baseunit": oldUnitSymbol }, { "elem.baseunit": oldUnitName }] }
                ]
            }
        );

        // Update conversion unit symbol and name in all ingredients referencing this unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { "conversions.unitsymbol": oldUnitSymbol },
                    { "conversions.unitname": oldUnitName }
                ]
            },
            {
                $set: {
                    "conversions.$[elem].unitsymbol": newUnitSymbol,
                    "conversions.$[elem].unitname": newUnitName,
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [
                    { $or: [{ "elem.unitsymbol": oldUnitSymbol }, { "elem.unitname": oldUnitName }] }
                ]
            }
        );

        // Update recipes referencing these ingredients or this unit
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const recipeFilterConditions = [
            { "ingredients.baseunit": oldUnitSymbol },
            { "ingredients.baseunit": oldUnitName }
        ];
        const arrayFilterConditions = [
            { "elem.baseunit": oldUnitSymbol },
            { "elem.baseunit": oldUnitName }
        ];

        if (affectedIngredientIds.length > 0) {
            recipeFilterConditions.unshift(
                { "ingredients.ingredientid": { $in: affectedIngredientIds } }
            );
            arrayFilterConditions.unshift(
                { "elem.ingredientid": { $in: affectedIngredientIds } }
            );
        }

        await RecipeModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: recipeFilterConditions
            },
            {
                $set: {
                    "ingredients.$[elem].baseunit": newUnitSymbol,
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [{ $or: arrayFilterConditions }]
            }
        );

        const addonRecipeFilterConditions = [
            { "addonrecipes.ingredients.baseunit": oldUnitSymbol },
            { "addonrecipes.ingredients.baseunit": oldUnitName }
        ];
        const addonArrayFilterConditions = [
            { "elem.baseunit": oldUnitSymbol },
            { "elem.baseunit": oldUnitName }
        ];

        if (affectedIngredientIds.length > 0) {
            addonRecipeFilterConditions.unshift(
                { "addonrecipes.ingredients.ingredientid": { $in: affectedIngredientIds } }
            );
            addonArrayFilterConditions.unshift(
                { "elem.ingredientid": { $in: affectedIngredientIds } }
            );
        }

        await RecipeModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: addonRecipeFilterConditions
            },
            {
                $set: {
                    "addonrecipes.$[ar].ingredients.$[elem].baseunit": newUnitSymbol,
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [
                    { "ar.ingredients": { $exists: true } },
                    { $or: addonArrayFilterConditions }
                ]
            }
        );

        return res.status(200).json({ message: "Unit updated successfully", unit });
    } catch (error) {
        console.error("Error updating unit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_unit_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");
        const unit = await UnitModel.findOne({ ownerid: owner.ownerid, _id: req.params.unitId });
        if (!unit) return res.status(404).json({ message: "Unit not found" });

        unit.status = req.body.status !== undefined ? req.body.status : !unit.status;
        unit.updatedAt = new Date().toISOString();
        await unit.save();

        return res.status(200).json(unit);
    } catch (error) {
        console.error("Error updating unit status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_unit = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const UnitModel = ownerDbConnection.model("Unit", Unit, "inventoryunits");
        const unit = await UnitModel.findOne({ ownerid: owner.ownerid, _id: req.params.unitId });
        if (!unit) return res.status(404).json({ message: "Unit not found" });

        const unitIdNum = unit.unitid;
        const unitSymbol = unit.unitsymbol;
        const unitName = unit.unitname;

        await UnitModel.deleteOne({ _id: unit._id });

        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const affectedIngredients = await IngredientModel.find({
            ownerid: owner.ownerid,
            $or: [
                { unitid: unitIdNum },
                { baseunit: unitSymbol },
                { baseunit: unitName }
            ]
        });
        const affectedIngredientIds = affectedIngredients.map(i => Number(i.ingredientid)).filter(Boolean);

        // Remove unit details from all ingredients belonging to this unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { unitid: unitIdNum },
                    { baseunit: unitSymbol },
                    { baseunit: unitName }
                ]
            },
            {
                $set: {
                    unitid: null,
                    baseunit: "",
                    updatedAt: new Date().toISOString()
                }
            }
        );

        // Remove this unit from conversions in any ingredients that have it as a conversion unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { "conversions.unitsymbol": unitSymbol },
                    { "conversions.unitname": unitName }
                ]
            },
            {
                $pull: {
                    conversions: {
                        $or: [
                            { unitsymbol: unitSymbol },
                            { unitname: unitName }
                        ]
                    }
                },
                $set: {
                    updatedAt: new Date().toISOString()
                }
            }
        );

        // Clear baseunit in conversions where the baseunit was this deleted unit
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { "conversions.baseunit": unitSymbol },
                    { "conversions.baseunit": unitName }
                ]
            },
            {
                $set: {
                    "conversions.$[elem].baseunit": "",
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [
                    { $or: [{ "elem.baseunit": unitSymbol }, { "elem.baseunit": unitName }] }
                ]
            }
        );

        // Update recipes referencing these ingredients or this unit
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const recipeFilterConditions = [
            { "ingredients.baseunit": unitSymbol },
            { "ingredients.baseunit": unitName }
        ];
        const arrayFilterConditions = [
            { "elem.baseunit": unitSymbol },
            { "elem.baseunit": unitName }
        ];

        if (affectedIngredientIds.length > 0) {
            recipeFilterConditions.unshift(
                { "ingredients.ingredientid": { $in: affectedIngredientIds } }
            );
            arrayFilterConditions.unshift(
                { "elem.ingredientid": { $in: affectedIngredientIds } }
            );
        }

        await RecipeModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: recipeFilterConditions
            },
            {
                $set: {
                    "ingredients.$[elem].baseunit": "",
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [{ $or: arrayFilterConditions }]
            }
        );

        const addonRecipeFilterConditions = [
            { "addonrecipes.ingredients.baseunit": unitSymbol },
            { "addonrecipes.ingredients.baseunit": unitName }
        ];
        const addonArrayFilterConditions = [
            { "elem.baseunit": unitSymbol },
            { "elem.baseunit": unitName }
        ];

        if (affectedIngredientIds.length > 0) {
            addonRecipeFilterConditions.unshift(
                { "addonrecipes.ingredients.ingredientid": { $in: affectedIngredientIds } }
            );
            addonArrayFilterConditions.unshift(
                { "elem.ingredientid": { $in: affectedIngredientIds } }
            );
        }

        await RecipeModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: addonRecipeFilterConditions
            },
            {
                $set: {
                    "addonrecipes.$[ar].ingredients.$[elem].baseunit": "",
                    updatedAt: new Date().toISOString()
                }
            },
            {
                arrayFilters: [
                    { "ar.ingredients": { $exists: true } },
                    { $or: addonArrayFilterConditions }
                ]
            }
        );

        return res.status(200).json({ message: "Unit deleted successfully" });
    } catch (error) {
        console.error("Error deleting unit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_units,
    get_units_statustrue,
    add_unit,
    edit_unit,
    update_unit,
    update_unit_status,
    delete_unit
};