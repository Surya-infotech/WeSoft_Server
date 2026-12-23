const TransactionSchema = require("../../../models/Owner/Finance/income-expense-transaction-model");
const FiscalYearSchema = require("../../../models/Owner/System/Setting/fiscalyear-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_transactions = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.models.IncomeExpenseTransaction || ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);

        const baseFilter = {};
        if (selectedBranch && !isNaN(Number(selectedBranch))) {
            baseFilter.branchid = Number(selectedBranch);
        }
        if (selectedFiscalYear && !isNaN(Number(selectedFiscalYear))) {
            baseFilter.fiscalyearid = Number(selectedFiscalYear);
        }

        const result = await paginateQuery(TransactionModel, req.query, {
            baseFilter,
            searchFields: ["categoryname", "paymentmethod", "paidtoorreceivedfrom", "referenceno", "notes", "type", "transactiondate"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching finance transactions:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_transaction = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { branchid, branchname, type, categoryid, categoryname, amount, paymentmethod, transactiondate, paidtoorreceivedfrom, referenceno, notes, createdby } = req.body;

        if (!type || !["expense", "income"].includes(type)) {
            return res.status(400).json({ message: "Valid transaction type (expense or income) is required" });
        }
        if (!branchid || isNaN(branchid)) {
            return res.status(400).json({ message: "Branch selection is required" });
        }
        if (!categoryid || isNaN(categoryid)) {
            return res.status(400).json({ message: "Category selection is required" });
        }
        if (amount === undefined || isNaN(amount) || Number(amount) <= 0) {
            return res.status(400).json({ message: "A valid positive amount is required" });
        }
        if (!transactiondate) {
            return res.status(400).json({ message: "Transaction date is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);
        const FiscalyearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYearSchema, "fiscalyears");

        const maxTransactionId = await TransactionModel.findOne({ ownerid: owner.ownerid }).sort({ transactionid: -1 });
        const transactionId = maxTransactionId ? parseInt(maxTransactionId.transactionid) + 1 : 1;

        const now = new Date().toISOString();

        const activeFiscalYear = await FiscalyearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i }
        });

        if (!activeFiscalYear) {
            return res.status(400).json({ message: "Fiscal Year is Not found" });
        }

        let currency = req.body.currency;
        let currencysymbol = req.body.currencysymbol;
        let currencyposition = req.body.currencyposition;
        let decimal = req.body.decimal;
        let thousandseparator = req.body.thousandseparator;
        let decimalseparator = req.body.decimalseparator;

        if (!currency || !currencysymbol) {
            const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", BranchSchema);
            const branchDoc = await BranchModel.findOne({ branchid: Number(branchid) });
            if (branchDoc) {
                currency = currency || branchDoc.currency || "";
                currencysymbol = currencysymbol || branchDoc.currencysymbol || "";
                currencyposition = currencyposition || branchDoc.currencyposition || "before";
                decimal = decimal !== undefined ? decimal : (branchDoc.decimal !== undefined ? branchDoc.decimal : 2);
                thousandseparator = thousandseparator || branchDoc.thousandseparator || ",";
                decimalseparator = decimalseparator || branchDoc.decimalseparator || ".";
            }
        }

        const newTransaction = new TransactionModel({
            ownerid: owner.ownerid,
            transactionid: transactionId,
            branchid: Number(branchid),
            branchname: branchname || "",
            currency: currency || "",
            currencysymbol: currencysymbol || "",
            currencyposition: currencyposition || "before",
            decimal: decimal !== undefined ? Number(decimal) : 2,
            thousandseparator: thousandseparator || ",",
            decimalseparator: decimalseparator || ".",
            fiscalyearid: activeFiscalYear.fiscalyearid,
            type,
            categoryid: Number(categoryid),
            categoryname: categoryname || "",
            amount: Number(amount),
            paymentmethod: paymentmethod || "Cash",
            transactiondate,
            paidtoorreceivedfrom: paidtoorreceivedfrom ? paidtoorreceivedfrom.trim() : "",
            referenceno: referenceno ? referenceno.trim() : "",
            notes: notes ? notes.trim() : "",
            createdby: createdby || "",
            createdAt: now,
            updatedAt: now
        });

        await newTransaction.save();
        const successMessage = type === "expense" ? "Expense added successfully" : "Income added successfully";
        return res.status(201).json({ message: successMessage, transaction: newTransaction });
    } catch (error) {
        console.error("Error adding finance transaction:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_transaction = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);

        const transaction = await TransactionModel.findOne({ ownerid: owner.ownerid, _id: req.params.transactionId });

        if (!transaction) return res.status(404).json({ message: "Transaction not found" });
        return res.status(200).json(transaction);
    } catch (error) {
        console.error("Error fetching finance transaction:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_transaction = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { branchid, branchname, type, categoryid, categoryname, amount, paymentmethod, transactiondate, paidtoorreceivedfrom, referenceno, notes } = req.body;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);

        const transaction = await TransactionModel.findOne({ ownerid: owner.ownerid, _id: req.params.transactionId });

        if (!transaction) return res.status(404).json({ message: "Transaction not found" });

        if (branchid !== undefined && Number(branchid) !== transaction.branchid) {
            transaction.branchid = Number(branchid);
            transaction.branchname = branchname || transaction.branchname;
            const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", BranchSchema);
            const branchDoc = await BranchModel.findOne({ branchid: Number(branchid) });
            if (branchDoc) {
                transaction.currency = req.body.currency || branchDoc.currency || "";
                transaction.currencysymbol = req.body.currencysymbol || branchDoc.currencysymbol || "";
                transaction.currencyposition = req.body.currencyposition || branchDoc.currencyposition || "before";
                transaction.decimal = req.body.decimal !== undefined ? req.body.decimal : (branchDoc.decimal !== undefined ? branchDoc.decimal : 2);
                transaction.thousandseparator = req.body.thousandseparator || branchDoc.thousandseparator || ",";
                transaction.decimalseparator = req.body.decimalseparator || branchDoc.decimalseparator || ".";
            }
        } else {
            if (branchname !== undefined) transaction.branchname = branchname;
            if (req.body.currency !== undefined) transaction.currency = req.body.currency;
            if (req.body.currencysymbol !== undefined) transaction.currencysymbol = req.body.currencysymbol;
            if (req.body.currencyposition !== undefined) transaction.currencyposition = req.body.currencyposition;
            if (req.body.decimal !== undefined) transaction.decimal = Number(req.body.decimal);
            if (req.body.thousandseparator !== undefined) transaction.thousandseparator = req.body.thousandseparator;
            if (req.body.decimalseparator !== undefined) transaction.decimalseparator = req.body.decimalseparator;
        }

        if (type && ["expense", "income"].includes(type)) transaction.type = type;
        if (categoryid !== undefined) transaction.categoryid = Number(categoryid);
        if (categoryname !== undefined) transaction.categoryname = categoryname;
        if (amount !== undefined && !isNaN(amount)) transaction.amount = Number(amount);
        if (paymentmethod !== undefined) transaction.paymentmethod = paymentmethod;
        if (transactiondate !== undefined) transaction.transactiondate = transactiondate;
        if (paidtoorreceivedfrom !== undefined) transaction.paidtoorreceivedfrom = paidtoorreceivedfrom.trim();
        if (referenceno !== undefined) transaction.referenceno = referenceno.trim();
        if (notes !== undefined) transaction.notes = notes.trim();
        transaction.updatedAt = new Date().toISOString();
        await transaction.save();
        return res.status(200).json({ transaction });
    } catch (error) {
        console.error("Error updating finance transaction:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_transaction = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);

        await TransactionModel.deleteOne({ ownerid: owner.ownerid, _id: req.params.transactionId });
        return res.status(200).json({ message: "Transaction deleted successfully" });
    } catch (error) {
        console.error("Error deleting finance transaction:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_transactions,
    add_transaction,
    edit_transaction,
    update_transaction,
    delete_transaction
};