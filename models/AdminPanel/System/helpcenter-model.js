const mongoose = require('mongoose');

const helpcenterSchema = new mongoose.Schema({
    ticketid: {
        type: Number,
        require: true,
    },
    ownerid: {
        type: Number,
        require: true,
    },
    customerid: {
        type: Number,
        require: true,
    },
    employeeid: {
        type: Number,
        require: true,
    },
    username: {
        type: String,
        require: true,
    },
    usertype: {
        type: String,
        require: true,
        enum: ['admin', 'owner', 'employee', 'customer'],
    },
    issuename: {
        type: String,
        require: true,
    },
    description: {
        type: String,
        require: true,
    },
    messsages: [
        {
            usertype: {
                type: String,
                require: true,
                enum: ['admin', 'owner', 'employee', 'customer'],
            },
            username: {
                type: String,
                require: true,
            },
            message: {
                type: String,
                require: true,
            },
            images: [
                {
                    imageUrl: {
                        type: String,
                        require: true,
                    },
                }
            ],
            createdAt: {
                type: String,
                require: true,
            },
        }
    ],
    resolvedby: {
        type: String,
        require: true,
    },
    status: {
        type: String,
        require: true,
        enum: ['Pending', 'Open', 'Resolved'],
    },
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true,
    }
});

const HelpCenter = (db) => db.model("HelpCenter", helpcenterSchema);

module.exports = HelpCenter;