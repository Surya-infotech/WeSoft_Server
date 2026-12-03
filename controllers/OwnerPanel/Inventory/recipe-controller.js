const Recipe = require("../../../models/Owner/Inventory/recipe-model");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_recipes = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        const result = await paginateQuery(RecipeModel, req.query, {
            baseFilter: { ownerid: owner.ownerid },
            searchFields: ["itemname", "categoryname", "itemcode"],
            defaultSort: { createdAt: -1 }
        });

        const records = result.data || [];
        const ingredientsList = await IngredientModel.find({ ownerid: owner.ownerid }).lean();

        const ingMap = new Map();
        for (const ing of ingredientsList) {
            const id = Number(ing.ingredientid);
            const name = ing.ingredientname || ing.itemname || "";
            const baseunit = ing.baseunit || "";
            if (id) ingMap.set(id, { name, baseunit });
        }

        const recipes = records.map(doc => {
            const r = doc && doc.toObject ? doc.toObject() : { ...doc };
            if (Array.isArray(r.ingredients)) {
                r.ingredients = r.ingredients.map(ing => {
                    const id = Number(ing.ingredientid);
                    const info = ingMap.get(id);
                    const name = ing.ingredientname || (info ? info.name : "");
                    return {
                        ...ing,
                        ingredientid: id,
                        ingredientname: name,
                        baseunit: (info && info.baseunit) ? info.baseunit : (ing.baseunit || "")
                    };
                });
            }
            if (Array.isArray(r.addonrecipes)) {
                r.addonrecipes = r.addonrecipes.map(ar => ({
                    ...ar,
                    ingredients: (ar.ingredients || []).map(ai => {
                        const id = Number(ai.ingredientid);
                        const info = ingMap.get(id);
                        const name = ai.ingredientname || (info ? info.name : "");
                        return {
                            ...ai,
                            ingredientid: id,
                            ingredientname: name,
                            baseunit: (info && info.baseunit) ? info.baseunit : (ai.baseunit || "")
                        };
                    })
                }));
            }
            return r;
        });

        if (!result.isPaginated) {
            return res.status(200).json(recipes);
        }
        result.data = recipes;
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching recipes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_recipe = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { itemid, itemname, ingredients, addonrecipes, status } = req.body;
        if (!itemid || !Array.isArray(ingredients) || ingredients.length === 0) {
            return res.status(400).json({ message: "Item and at least one ingredient are required" });
        }

        const ingIds = ingredients.map(ing => Number(ing.ingredientid)).filter(Boolean);
        if (new Set(ingIds).size !== ingIds.length) {
            return res.status(400).json({ message: "Duplicate ingredients are not allowed" });
        }

        if (Array.isArray(addonrecipes)) {
            for (const ar of addonrecipes) {
                const addonIngIds = (ar.ingredients || []).map(ai => Number(ai.ingredientid)).filter(Boolean);
                if (new Set(addonIngIds).size !== addonIngIds.length) {
                    return res.status(400).json({ message: "Duplicate ingredients are not allowed in add-on recipes" });
                }
            }
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const now = new Date().toISOString();

        const existing = await RecipeModel.findOne({ ownerid: owner.ownerid, itemid: Number(itemid) });
        if (existing) {
            return res.status(400).json({ message: "Recipe for this menu item already exists" });
        }

        let finalItemname = itemname;
        if (!finalItemname) {
            const ItemModel = ownerDbConnection.model("Item", Item);
            const foundItem = await ItemModel.findOne({ ownerid: owner.ownerid, itemid: Number(itemid) });
            if (foundItem) finalItemname = foundItem.itemname;
        }

        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const ingredientsList = await IngredientModel.find({ ownerid: owner.ownerid });
        const ingMap = new Map();
        for (const ing of ingredientsList) {
            const id = Number(ing.ingredientid);
            const name = ing.ingredientname || "";
            const baseunit = ing.baseunit || "";
            if (id) ingMap.set(id, { name, baseunit });
        }

        const maxRecipeId = await RecipeModel.findOne().sort({ recipeid: -1 });
        const recipeid = maxRecipeId ? parseInt(maxRecipeId.recipeid) + 1 : 1;

        const recipe = new RecipeModel({
            ownerid: owner.ownerid,
            recipeid,
            itemid: Number(itemid),
            itemname: finalItemname || "",
            ingredients: ingredients.map(ing => {
                const id = Number(ing.ingredientid);
                const info = ingMap.get(id);
                const name = ing.ingredientname || (info ? info.name : "");
                return {
                    ingredientid: id,
                    ingredientname: name,
                    quantity: Number(ing.quantity) || 0,
                    baseunit: (ing.baseunit && ing.baseunit.trim()) ? ing.baseunit.trim() : (info && info.baseunit ? info.baseunit : "")
                };
            }),
            addonrecipes: Array.isArray(addonrecipes) ? addonrecipes.map(ar => ({
                addonid: Number(ar.addonid),
                addonname: ar.addonname,
                ingredients: (ar.ingredients || []).map(ai => {
                    const id = Number(ai.ingredientid);
                    const info = ingMap.get(id);
                    const name = ai.ingredientname || (info ? info.name : "");
                    return {
                        ingredientid: id,
                        ingredientname: name,
                        quantity: Number(ai.quantity) || 0,
                        baseunit: (ai.baseunit && ai.baseunit.trim()) ? ai.baseunit.trim() : (info && info.baseunit ? info.baseunit : "")
                    };
                })
            })) : [],
            status: status !== undefined ? Boolean(status) : true,
            createdAt: now,
            updatedAt: now
        });

        await recipe.save();
        return res.status(201).json({ message: "Recipe added successfully", recipe });
    } catch (error) {
        console.error("Error adding recipe:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_recipe = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");

        let recipeDoc = await RecipeModel.findOne({ ownerid: owner.ownerid, _id: req.params.recipeId });
        if (!recipeDoc) return res.status(404).json({ message: "Recipe not found" });

        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const ingredientsList = await IngredientModel.find({ ownerid: owner.ownerid });
        const ingMap = new Map();
        for (const ing of ingredientsList) {
            const id = Number(ing.ingredientid);
            const name = ing.ingredientname || "";
            const baseunit = ing.baseunit || "";
            if (id) ingMap.set(id, { name, baseunit });
        }

        const recipe = recipeDoc.toObject();
        if (Array.isArray(recipe.ingredients)) {
            recipe.ingredients = recipe.ingredients.map(ing => {
                const id = Number(ing.ingredientid);
                const info = ingMap.get(id);
                const name = ing.ingredientname || (info ? info.name : "");
                return {
                    ...ing,
                    ingredientid: id,
                    ingredientname: name,
                    baseunit: (info && info.baseunit) ? info.baseunit : (ing.baseunit || "")
                };
            });
        }
        if (Array.isArray(recipe.addonrecipes)) {
            recipe.addonrecipes = recipe.addonrecipes.map(ar => ({
                ...ar,
                ingredients: (ar.ingredients || []).map(ai => {
                    const id = Number(ai.ingredientid);
                    const info = ingMap.get(id);
                    const name = ai.ingredientname || (info ? info.name : "");
                    return {
                        ...ai,
                        ingredientid: id,
                        ingredientname: name,
                        baseunit: (info && info.baseunit) ? info.baseunit : (ai.baseunit || "")
                    };
                })
            }));
        }

        return res.status(200).json(recipe);
    } catch (error) {
        console.error("Error fetching recipe:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_recipe = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { itemid, itemname, ingredients, addonrecipes, status } = req.body;
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");

        let recipe = await RecipeModel.findOne({ ownerid: owner.ownerid, _id: req.params.recipeId });
        if (!recipe) return res.status(404).json({ message: "Recipe not found" });

        if (itemid && Number(itemid) !== Number(recipe.itemid)) {
            const existing = await RecipeModel.findOne({
                ownerid: owner.ownerid,
                itemid: Number(itemid),
                recipeid: { $ne: recipe.recipeid }
            });
            if (existing) {
                return res.status(400).json({ message: "Recipe for this menu item already exists" });
            }
            recipe.itemid = Number(itemid);
        }

        if (itemname) {
            recipe.itemname = itemname;
        } else if (itemid && Number(itemid) !== Number(recipe.itemid)) {
            const ItemModel = ownerDbConnection.model("Item", Item);
            const foundItem = await ItemModel.findOne({ ownerid: owner.ownerid, itemid: Number(itemid) });
            if (foundItem) recipe.itemname = foundItem.itemname;
        }
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const ingredientsList = await IngredientModel.find({ ownerid: owner.ownerid });
        const ingMap = new Map();
        for (const ing of ingredientsList) {
            const id = Number(ing.ingredientid);
            const name = ing.ingredientname || "";
            const baseunit = ing.baseunit || "";
            if (id) ingMap.set(id, { name, baseunit });
        }

        if (Array.isArray(ingredients)) {
            const ingIds = ingredients.map(ing => Number(ing.ingredientid)).filter(Boolean);
            if (new Set(ingIds).size !== ingIds.length) {
                return res.status(400).json({ message: "Duplicate ingredients are not allowed" });
            }

            recipe.ingredients = ingredients.map(ing => {
                const id = Number(ing.ingredientid);
                const info = ingMap.get(id);
                const name = ing.ingredientname || (info ? info.name : "");
                return {
                    ingredientid: id,
                    ingredientname: name,
                    quantity: Number(ing.quantity) || 0,
                    baseunit: (ing.baseunit && ing.baseunit.trim()) ? ing.baseunit.trim() : (info && info.baseunit ? info.baseunit : "")
                };
            });
        }
        if (Array.isArray(addonrecipes)) {
            for (const ar of addonrecipes) {
                const addonIngIds = (ar.ingredients || []).map(ai => Number(ai.ingredientid)).filter(Boolean);
                if (new Set(addonIngIds).size !== addonIngIds.length) {
                    return res.status(400).json({ message: "Duplicate ingredients are not allowed in add-on recipes" });
                }
            }
            recipe.addonrecipes = addonrecipes.map(ar => ({
                addonid: Number(ar.addonid),
                addonname: ar.addonname,
                ingredients: (ar.ingredients || []).map(ai => {
                    const id = Number(ai.ingredientid);
                    const info = ingMap.get(id);
                    const name = ai.ingredientname || (info ? info.name : "");
                    return {
                        ingredientid: id,
                        ingredientname: name,
                        quantity: Number(ai.quantity) || 0,
                        baseunit: (ai.baseunit && ai.baseunit.trim()) ? ai.baseunit.trim() : (info && info.baseunit ? info.baseunit : "")
                    };
                })
            }));
        }
        if (status !== undefined) {
            recipe.status = Boolean(status);
        }
        recipe.updatedAt = new Date().toISOString();

        await recipe.save();
        return res.status(200).json({ message: "Recipe updated successfully", recipe });
    } catch (error) {
        console.error("Error updating recipe:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_recipe_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");

        let recipe = await RecipeModel.findOne({ ownerid: owner.ownerid, _id: req.params.recipeId });
        if (!recipe) return res.status(404).json({ message: "Recipe not found" });

        recipe.status = req.body.status !== undefined ? Boolean(req.body.status) : !recipe.status;
        recipe.updatedAt = new Date().toISOString();
        await recipe.save();

        return res.status(200).json({ message: "Recipe status updated", recipe });
    } catch (error) {
        console.error("Error updating recipe status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_recipe = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");

        await RecipeModel.deleteOne({ ownerid: owner.ownerid, _id: req.params.recipeId });
        return res.status(200).json({ message: "Recipe deleted successfully" });
    } catch (error) {
        console.error("Error deleting recipe:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_recipes,
    add_recipe,
    edit_recipe,
    update_recipe,
    update_recipe_status,
    delete_recipe
};