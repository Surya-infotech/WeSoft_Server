const {
    getAllOrderStatusDetails,
    getOrderDetail,
} = require("./order/orderQueryController");
const {
    cancel_order,
    cancel_kot,
    cancel_kot_item,
} = require("./order/orderCancellationController");
const { updatePaymentStatus } = require("./order/orderPaymentController");
const {
    get_delivery_driver_employees,
    assign_driver_to_order,
    complete_order,
    mark_order_on_the_way,
} = require("./order/orderDeliveryController");

module.exports = {
    complete_order,
    mark_order_on_the_way,
    getAllOrderStatusDetails,
    getOrderDetail,
    updatePaymentStatus,
    cancel_order,
    cancel_kot,
    cancel_kot_item,
    get_delivery_driver_employees,
    assign_driver_to_order,
};