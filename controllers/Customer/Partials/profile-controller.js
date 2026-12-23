const Customer = require("../../../models/UserType/customer-model");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");

const validateBirthday = (rawValue) => {
    const clean = String(rawValue || "").trim();
    if (!clean) return { valid: true, value: "" };
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return { valid: false, value: "" };
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
        dt.getUTCFullYear() !== year ||
        dt.getUTCMonth() + 1 !== month ||
        dt.getUTCDate() !== day
    ) {
        return { valid: false, value: "" };
    }
    const now = new Date();
    if (dt.getTime() > now.getTime() || year < now.getUTCFullYear() - 120) {
        return { valid: false, value: "" };
    }
    return { valid: true, value: clean };
};

const getCustomer = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb)
            .findOne({ _id: req.params.customerId })
            .select("-password -tokens -fcmTokens -__v");
        if (!customer) return res.status(404).json({ message: "Customer not found" });
        return res.status(200).json(customer);
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateCustomer = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        uploadToS3("customer/profile")(req, res, async (uploadErr) => {
            if (uploadErr) {
                return res.status(400).json(getPublicErrorPayload(uploadErr, "Error uploading image"));
            }

            try {
                const { firstName, lastName, email, mobileNumber, address, countryname, statename, cityname, gender, birthday } = req.body;

                if (req.file) {
                    if (customer.profileurl) {
                        await deleteImageFromS3(customer.profileurl, "customer/profile");
                        customer.profileurl = req.file.location;
                    }
                    else customer.profileurl = req.file.location;
                }

                if (email && email !== customer.email) {
                    const existingCustomer = await Customer(customerDb).findOne({ email, _id: { $ne: req.params.customerId } });
                    if (existingCustomer) return res.status(400).json({ message: "Email already registered" });
                }

                if (mobileNumber && mobileNumber !== customer.phone) {
                    const existingCustomerByPhone = await Customer(customerDb).findOne({ phone: mobileNumber, _id: { $ne: req.params.customerId } });
                    if (existingCustomerByPhone) return res.status(400).json({ message: "Phone number already registered" });
                }

                if (birthday !== undefined) {
                    const existingBirthday = String(customer.birthday || "").trim();
                    const incomingBirthday = String(birthday || "").trim();
                    if (existingBirthday) {
                        if (incomingBirthday !== existingBirthday) {
                            return res.status(400).json({ message: "Date of birth cannot be changed once saved" });
                        }
                    } else if (incomingBirthday) {
                        const check = validateBirthday(incomingBirthday);
                        if (!check.valid) {
                            return res.status(400).json({ message: "Please enter a valid date of birth (YYYY-MM-DD)" });
                        }
                        customer.birthday = check.value;
                        customer.birthdayUpdatedAt = new Date().toISOString();
                    }
                }

                customer.customerfirstname = firstName;
                customer.customerlastname = lastName;
                customer.email = email;
                customer.phone = mobileNumber;
                if (address !== undefined) customer.address = address;
                if (countryname !== undefined) customer.countryname = countryname;
                if (statename !== undefined) customer.statename = statename;
                if (cityname !== undefined) customer.cityname = cityname;
                if (gender !== undefined) customer.gender = gender;

                await customer.save();
                const safeCustomer = customer.toObject();
                delete safeCustomer.password;
                delete safeCustomer.tokens;
                delete safeCustomer.fcmTokens;
                delete safeCustomer.__v;
                return res.status(200).json({ message: "Customer updated successfully", customer: safeCustomer });
            } catch (saveErr) {
                console.log(saveErr.message);
                return res.status(500).json({ message: "Server error" });
            }
        });
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getCustomer, updateCustomer };